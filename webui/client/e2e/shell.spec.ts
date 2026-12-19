import { expect, test, type Page } from './session';

const HEALTH = {
  status: 'ok',
  app: 'OrcaSlicer',
  version: '2.6.0-dev',
  build_id: 'test',
  commit: '1a2b3c4d5e',
  api: 'v1',
  config_options: 1200,
};

async function serverUp(page: Page) {
  await page.route('**/api/v1/health', (route) => route.fulfill({ json: HEALTH }));
}

test.describe('shell', () => {
  test.use({ locale: 'en-US', colorScheme: 'light' });

  test('opens on Prepare and shows the server', async ({ page }) => {
    await serverUp(page);
    await page.goto('/');
    await expect(page.getByRole('link', { name: 'Prepare' })).toHaveAttribute('aria-current', 'page');
    await expect(page.getByRole('status')).toHaveText('Online');
    await expect(page.getByText('OrcaSlicer 2.6.0-dev (1a2b3c4d5e)')).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'light');
  });

  test('switches tabs through the address bar', async ({ page }) => {
    await serverUp(page);
    await page.goto('/');
    await page.getByRole('link', { name: 'Preview' }).click();
    await expect(page).toHaveURL(/\/preview$/);
    await expect(page.getByRole('link', { name: 'Preview' })).toHaveAttribute('aria-current', 'page');
    await expect(page.getByRole('main', { name: 'Preview' })).toBeVisible();

    await page.goBack();
    await expect(page.getByRole('link', { name: 'Prepare' })).toHaveAttribute('aria-current', 'page');

    await page.goto('/device');
    await expect(page.getByRole('link', { name: 'Device' })).toHaveAttribute('aria-current', 'page');
  });

  test('switches language and remembers it', async ({ page }) => {
    await serverUp(page);
    await page.goto('/');
    // The logo opens the app's menu, which holds the languages.
    const logo = page.getByRole('button', { name: 'OrcaSlicer' });
    await logo.click();
    await page.getByRole('menuitem', { name: 'Language' }).click();
    const languages = page.getByRole('menu', { name: 'Language' });
    await expect(languages.getByRole('menuitemcheckbox', { name: 'English' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    await languages.getByRole('menuitemcheckbox', { name: 'Deutsch' }).click();
    await expect(page.getByRole('link', { name: 'Vorbereiten' })).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('lang', 'de');

    await page.reload();
    await expect(page.getByRole('link', { name: 'Vorbereiten' })).toBeVisible();
    await logo.click();
    await page.getByRole('menuitem', { name: 'Sprache' }).click();
    await page
      .getByRole('menu', { name: 'Sprache' })
      .getByRole('menuitemcheckbox', { name: '日本語' })
      .click();
    await expect(page.locator('html')).toHaveAttribute('lang', 'ja');
    await expect(page.getByRole('link', { name: 'Prepare' })).toHaveCount(0);
  });

  test('keeps the palette independent of dark mode and labels the Home icon', async ({ page }) => {
    await serverUp(page);
    await page.goto('/');
    const home = page.getByRole('link', { name: 'Home' });
    await expect(home).toHaveText('');
    await expect(home.locator('img')).toBeVisible();
    await page.getByRole('button', { name: 'Preferences' }).click();
    const dialog = page.getByRole('dialog', { name: 'Preferences' });
    await expect(dialog.getByRole('radio', { name: 'Orca' })).toBeChecked();
    const tab = page.locator('.topbar-tab[aria-current]');
    for (const [name, color] of [
      ['Bamboo', 'rgb(26, 165, 82)'],
      ['Elegoo', 'rgb(0, 89, 187)'],
    ] as const) {
      await dialog.getByRole('radio', { name }).check();
      await expect(tab).toHaveCSS('background-color', color);
    }
    await dialog.getByRole('switch').click();
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await expect(tab).toHaveCSS('background-color', 'rgb(0, 89, 187)');
  });

  test('switches to the dark theme and remembers it', async ({ page }) => {
    await serverUp(page);
    await page.goto('/');
    const toggle = page.getByRole('switch', { name: 'Enable dark Mode' });
    await expect(toggle).toHaveAttribute('aria-checked', 'false');
    await toggle.click();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await expect(page.locator('body')).toHaveCSS('background-color', 'rgb(45, 45, 49)');

    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
  });

  test("draws the desktop's icons and colours in both themes", async ({ page }) => {
    await serverUp(page);
    await page.goto('/');
    const tab = page.getByRole('link', { name: 'Prepare' });
    await expect(tab).toHaveCSS('background-color', 'rgb(0, 150, 136)');
    await expect(page.getByRole('banner')).toHaveCSS('background-color', 'rgb(59, 68, 70)');
    const icon = tab.locator('img');
    await expect(icon).toHaveJSProperty('complete', true);
    expect(await icon.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBeGreaterThan(0);

    await page.getByRole('switch', { name: 'Enable dark Mode' }).click();
    await expect(page.getByRole('banner')).toHaveCSS('background-color', 'rgb(45, 45, 47)');
    await expect(page.locator('footer')).toHaveCSS('background-color', 'rgb(55, 54, 61)');
  });

  test('shows when the server is offline', async ({ page }) => {
    await page.route('**/api/v1/health', (route) =>
      route.fulfill({ status: 502, json: { error: 'bad_gateway', message: 'down' } }),
    );
    await page.goto('/');
    await expect(page.getByRole('status')).toHaveText('Offline');
  });
});

test.describe('first visit', () => {
  test.use({ locale: 'fr-FR', colorScheme: 'dark' });

  test("follows the browser's language and colour scheme", async ({ page }) => {
    await serverUp(page);
    await page.goto('/');
    await expect(page.getByRole('link', { name: 'Préparer' })).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await expect(page.getByRole('switch')).toHaveAttribute('aria-checked', 'true');
  });
});

test('first use, sign-out, sign-in and password settings on desktop and phone', async ({ page }) => {
  let state = 'setup';
  const actions: string[] = [];
  await page.route('**/api/v1/auth', (route) => {
    if (route.request().method() === 'POST') {
      const body = route.request().postDataJSON();
      actions.push(body.action);
      if (body.password === 'incorrect')
        return route.fulfill({
          status: 401,
          json: { error: 'wrong_password', message: 'Incorrect password.' },
        });
      state = body.action === 'logout' ? 'login' : body.action === 'disable' ? 'disabled' : 'authenticated';
    }
    return route.fulfill({ json: { state } });
  });
  await page.goto('/home');
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const settings = async () => {
    await button('OrcaSlicer').click();
    await page.getByRole('menuitem', { name: 'Password' }).click();
  };
  await expect(button('OrcaSlicer')).toHaveCount(0);
  await page.getByLabel('New password').fill('first password');
  await page.getByLabel('Confirm password').fill('mismatch');
  await button('Set password').click();
  await expect(page.getByRole('alert')).toHaveText('Passwords do not match.');
  await page.getByLabel('Confirm password').fill('first password');
  await button('Set password').click();
  await settings();
  await page.getByLabel('Current password').fill('first password');
  await page.getByLabel('New password').fill('second password');
  await page.getByLabel('Confirm password').fill('second password');
  await button('Change password').click();
  await settings();
  await button('Sign out').click();
  await expect(button('Sign in')).toBeVisible();
  await page.getByLabel('Password', { exact: true }).fill('incorrect');
  await button('Sign in').click();
  await expect(page.getByRole('alert')).toHaveText('Incorrect password.');
  await page.getByLabel('Password', { exact: true }).fill('second password');
  await button('Sign in').click();
  await page.setViewportSize({ width: 390, height: 844 });
  await button('OrcaSlicer').click();
  await button('Password').click();
  await button('Disable password').click();
  await page.getByLabel('Current password').fill('second password');
  await button('Disable password').click();
  await expect(page.locator('.access-dialog')).toHaveCount(0);
  await button('OrcaSlicer').click();
  await button('Password').click();
  await expect(button('Set password')).toBeVisible();
  expect(actions).toEqual(['setup', 'change', 'logout', 'login', 'login', 'disable']);
});

test('all bundled languages load with labelled keyboard-accessible first-run controls', async ({
  context,
}) => {
  test.setTimeout(120000);
  await context.route('**/api/v1/auth', (r) => r.fulfill({ json: { state: 'setup' } }));
  const index = await context.request.get('/locales/index.json');
  const { languages } = (await index.json()) as { languages: { code: string }[] };
  expect(languages.length).toBeGreaterThan(1);
  await context.addInitScript(() => {
    localStorage.setItem('orca.language', new URL(location.href).searchParams.get('locale')!);
  });
  for (const [i, { code }] of languages.entries()) {
    const page = await context.newPage();
    await page.setViewportSize({ width: 320, height: 640 });
    await page.emulateMedia({ colorScheme: i % 2 ? 'light' : 'dark' });
    // The initial HTML already says en, even before its catalog has loaded.
    const response = page.waitForResponse('**/locales/' + code + '.json', { timeout: 15000 });
    await page.goto('/?locale=' + code);
    expect(await (await response).finished()).toBeNull();
    await expect(page.locator('html')).toHaveAttribute('lang', code.replaceAll('_', '-'));
    const inputs = page.locator('input[type=password]');
    await expect(inputs).toHaveCount(2);
    const title = page.getByRole('heading', { level: 1 });
    if (code !== 'en') await expect(title).not.toHaveText('Set password');
    await expect(page.locator('button[type=submit]')).toHaveAccessibleName(await title.innerText());
    expect(
      await page.locator('.access-form').evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
      code,
    ).toBe(true);
    for (const input of await inputs.all()) await expect(input).toHaveAccessibleName(/\S/);
    await inputs.first().focus();
    await page.keyboard.press('Tab');
    await expect(inputs.last()).toBeFocused();
    await page.keyboard.press('Tab');
    await expect(page.locator('button[type=submit]')).toBeFocused();
    await page.close();
  }
});
