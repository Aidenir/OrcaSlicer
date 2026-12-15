import { expect, test, type Page } from '@playwright/test';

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
    await expect(page.getByRole('banner')).toHaveCSS('background-color', 'rgb(45, 45, 48)');
    await expect(page.locator('footer')).toHaveCSS('background-color', 'rgb(54, 54, 60)');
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
