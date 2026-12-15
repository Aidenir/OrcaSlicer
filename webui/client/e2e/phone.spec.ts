import { expect, test } from '@playwright/test';

test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

for (const layout of ['Canvas', 'Guided', 'Batch']) {
  test(layout + ' can review a simulated print without calling a printer or server API', async ({ page }) => {
    const calls: string[] = [];
    await page.route('**/api/**', (route) => {
      calls.push(route.request().url());
      return route.abort();
    });
    await page.goto('/phone.html#' + layout.toLowerCase());
    const button = (name: string | RegExp) =>
      page.getByRole('button', { name, exact: typeof name === 'string' });
    await button('Ripple set').tap();
    await button(/Desk set.3mf/).tap();
    if (layout === 'Guided') {
      await button('Next plate').tap();
      await button('Choose settings').tap();
    }
    if (layout === 'Batch') {
      await button('Select all').tap();
      await button('Clear all').tap();
      await expect(button('Slice 0 plates')).toBeDisabled();
      await button(/Reed vase/).tap();
      await button(/Pencil cup/).tap();
    }
    await button(/Apricot PLA/).tap();
    await button('Jade PLA').tap();
    await button(layout === 'Batch' ? 'Slice 2 plates' : 'Slice plate').tap();
    const slider = page.getByRole('slider');
    await slider.fill('35');
    await expect(page.locator('section.active [data-count]')).toContainText('35 /');
    if (layout === 'Batch') {
      await button(/Plate 01/).tap();
      await button(/Pencil cup/).tap();
      await expect(page.getByRole('heading', { name: 'Pencil cup' })).toBeVisible();
    }
    await button('Review print').tap();
    await page.getByLabel('Filament source').selectOption({ label: 'AMS 2' });
    await page.getByLabel('Timelapse').check();
    await button(layout === 'Batch' ? 'Simulate queue' : 'Simulate print').tap();
    await expect(page.getByText('No print was started.')).toBeVisible();
    await expect(page.getByText(/AMS 2 · Bed leveling · Timelapse/)).toBeVisible();
    await button('Back to project').tap();
    await expect(button('Desk set')).toBeVisible();
    expect(calls).toEqual([]);
  });
}
