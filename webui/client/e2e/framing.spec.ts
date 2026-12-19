import { expect, test, type Frame, type Page } from '@playwright/test';
import http, { type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

// Needs two running orca-servers that serve a client built for /sub/ (ORCA_BASE=/sub/): one with
// --allow-same-origin-framing, one without. See client/README.md. Skipped when they are not given.
const framing = process.env.ORCA_FRAMING_URL;
const closed = process.env.ORCA_NOFRAMING_URL;
test.skip(!framing || !closed, 'ORCA_FRAMING_URL and ORCA_NOFRAMING_URL are not set');

const servers: Server[] = [];
test.afterAll(() => servers.forEach((s) => s.close()));

async function listen(handler: http.RequestListener) {
  const server = http.createServer(handler);
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return (server.address() as AddressInfo).port;
}

/** A page of the parent's own origin that frames `src`, and /sub/ passed on to the orca-server like a reverse proxy would. */
async function parent(orca: string, src: (self: string) => string) {
  const url = new URL(orca);
  let self = '';
  const port = await listen((req, res) => {
    if (req.url === '/parent') {
      res.setHeader('Content-Type', 'text/html');
      res.end(`<!doctype html><iframe src="${src(self)}" width="800" height="600"></iframe>`);
    } else if (req.url?.startsWith('/sub/')) {
      const upstream = http.request(
        {
          host: url.hostname,
          port: url.port,
          path: req.url.slice('/sub'.length),
          method: req.method,
          headers: req.headers,
        },
        (reply) => {
          res.writeHead(reply.statusCode ?? 502, reply.headers);
          reply.pipe(res);
        },
      );
      upstream.on('error', () => res.writeHead(502).end());
      req.pipe(upstream);
    } else {
      res.writeHead(404).end();
    }
  });
  self = `http://127.0.0.1:${port}`;
  return self;
}

async function framedUrl(page: Page, parentUrl: string) {
  await page.goto(`${parentUrl}/parent`);
  await page.waitForLoadState('load');
  const frame = page.frames().find((f) => f !== page.mainFrame());
  expect(frame).toBeDefined();
  return frame!;
}

/** A frame the browser refused shows an error page, which Playwright reports with an empty or chrome-error URL. */
async function expectBlocked(frame: Frame) {
  await expect.poll(() => frame.url(), { timeout: 15_000 }).toMatch(/^(chrome-error:.*)?$/);
  await expect(frame.locator('#root')).toHaveCount(0);
}

const loads = async (page: Page, parentUrl: string, shown: string) => {
  const frame = await framedUrl(page, parentUrl);
  expect(frame.url()).toBe(shown);
  // The client's own files came through /sub/, so its root has content.
  await expect(frame.locator('#root > *').first()).toBeAttached({ timeout: 15_000 });
};

const blocked = async (page: Page, parentUrl: string) => expectBlocked(await framedUrl(page, parentUrl));

test('a page of the same origin cannot frame the UI by default', async ({ page }) => {
  const self = await parent(closed!, (s) => `${s}/sub/`);
  await blocked(page, self);
});

test('a page of the same origin shows the UI when framing is allowed', async ({ page }) => {
  const self = await parent(framing!, (s) => `${s}/sub/`);
  await loads(page, self, `${self}/sub/`);
});

test('a page on another port cannot frame the UI, with or without the option', async ({ page }) => {
  for (const orca of [closed!, framing!]) {
    const target = await parent(orca, (s) => `${s}/sub/`);
    const other = await listen((_req, res) => {
      res.setHeader('Content-Type', 'text/html');
      res.end(`<!doctype html><iframe src="${target}/sub/" width="800" height="600"></iframe>`);
    });
    await blocked(page, `http://127.0.0.1:${other}`);
  }
});
