import { chromium } from 'playwright';
import { pathToFileURL } from 'node:url';

const account = 'https://account.elegoo.com';

async function signIn(context) {
  // The account page expects the desktop slicer IPC contract. Isolate it
  // from Orca's page and discard its browser storage after the handoff.
  try {
    const page = await context.newPage();
    const result = Promise.withResolvers();
    page.on('close', () => result.resolve(null));
    await page.exposeBinding('reportToSlicer', ({ frame }, method, data) => {
      if (frame !== page.mainFrame() || new URL(frame.url()).origin !== account) return;
      if (method === 'report.userInfo') {
        const token = data?.accessToken || data?.token;
        result.resolve(
          typeof token === 'string' && token
            ? { accessToken: token, refreshToken: data.refreshToken || '' }
            : null,
        );
      } else if (method === 'report.skipLogin') result.resolve(null);
      return {};
    });
    await page.addInitScript((origin) => {
      if (location.origin !== origin || window !== window.top) return;
      Object.defineProperty(navigator, 'userAgent', { value: navigator.userAgent + ' ElegooSlicer' });
      window.nativeIpc = {
        request: window.reportToSlicer,
        sendEvent: window.reportToSlicer,
        onRequest() {},
        on() {},
        off() {},
      };
    }, account);
    await page.goto(
      account +
        '/account/slicer-login?region=global&theme=light&deviceId=' +
        crypto.randomUUID().replaceAll('-', ''),
      { waitUntil: 'commit' },
    );
    return await result.promise;
  } finally {
    await context.close();
  }
}

// Only sign-in needs desktop IPC. Send the handoff directly to the chosen
// Orca origin. Even the launcher tab receives only the resulting job ID.
export async function enableLogin(
  page,
  root,
  request = fetch,
  createContext = () => page.context().browser().newContext(),
) {
  const endpoint = new URL('api/v1/elegoo/cloud', root);
  if (
    endpoint.protocol !== 'https:' &&
    !(endpoint.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(endpoint.hostname))
  )
    throw new Error('Use HTTPS or a local Orca server.');
  let busy = false;
  await page.exposeBinding('orcaElegooLogin', async ({ frame }) => {
    const allowed = () => frame === page.mainFrame() && new URL(frame.url()).origin === endpoint.origin;
    if (!allowed() || busy) return { error: 'unavailable' };
    busy = true;
    try {
      const session = await signIn(await createContext());
      if (!session || !allowed()) return { error: 'cancelled' };
      const cookies = await page.context().cookies(endpoint.href);
      const sessionCookie = cookies.find((cookie) => cookie.name === 'orca_session');
      const headers = { 'Content-Type': 'application/json' };
      if (sessionCookie) headers.Cookie = 'orca_session=' + sessionCookie.value;
      const response = await request(endpoint, {
        method: 'POST',
        headers,
        redirect: 'error',
        signal: AbortSignal.timeout(15000),
        body: JSON.stringify({ action: 'login', ...session }),
      });
      if (response.status !== 202) return { error: 'unavailable' };
      const { job } = await response.json();
      return typeof job === 'string' ? { job } : { error: 'unavailable' };
    } catch {
      return { error: 'unavailable' };
    } finally {
      busy = false;
    }
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const url = new URL(process.argv[2] ?? 'http://127.0.0.1:8080');
  if (url.username || url.password || url.search || url.hash)
    throw new Error('Supply only the Orca server base URL.');
  url.pathname = url.pathname.replace(/\/device\/?$/, '/');
  if (!url.pathname.endsWith('/')) url.pathname += '/';
  const browser = await chromium.launch({ headless: false });
  try {
    const page = await browser.newPage({ viewport: null });
    await enableLogin(page, url);
    await page.goto(new URL('device', url).href, { waitUntil: 'commit' });
    if (!page.isClosed()) await page.waitForEvent('close', { timeout: 0 });
  } finally {
    await browser.close();
  }
}
