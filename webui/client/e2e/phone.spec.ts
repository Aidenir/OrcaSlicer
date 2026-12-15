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

test('Canvas keeps model and slicing choices through print review', async ({ page }) => {
  await page.goto('/phone.html?canvas');
  const phone = page.locator('section.active');
  const tap = (name: string | RegExp) =>
    phone.getByRole('button', { name, exact: typeof name === 'string' }).tap();
  await tap('Twist vase');
  await phone.getByLabel('Uniform scale').fill('80');
  await phone.getByLabel('Rotation Z').fill('45');
  await tap('Done');
  await expect(phone.getByText('Ø 75 × 117 mm')).toBeVisible();
  await tap(/Standard/);
  await tap('Simple');
  await tap('Fine');
  await tap('25%');
  await tap('More walls');
  await phone.getByLabel('Generate supports').check();
  await tap('Done');
  await tap(/Apricot PLA/);
  await tap(/Jade/);
  await tap('Done');
  await tap('Slice plate');
  await tap('Speed');
  await phone.getByLabel('Visible layers').fill('200');
  await expect(phone.locator('[data-count]')).toHaveText('200 / 975');
  await tap('Review print');
  await expect(phone.getByText('Jade PLA')).toBeVisible();
  await expect(phone.getByText(/0.12 mm/)).toBeVisible();
  await phone.getByLabel('Filament source').selectOption({ label: 'AMS 3' });
  await tap('Simulate print');
  await expect(phone.getByText(/AMS 3/)).toBeVisible();
  await expect(phone.getByText('No print was started.')).toBeVisible();
});
test('Canvas gallery fits narrow screens', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto('/phone.html?canvas');
  for (const [i, name] of ['prepare', 'object', 'process', 'material', 'review', 'confirm'].entries()) {
    await page.getByLabel('Explore Canvas screens').selectOption(String(i));
    await expect(page.locator('section.active .phone')).toHaveAttribute('data-screen', name);
    await expect(page.locator('section.active footer button')).toBeInViewport();
    expect(
      await page
        .locator('section.active *')
        .evaluateAll((nodes) =>
          nodes.filter((n) => n.getBoundingClientRect().right > 321).map((n) => n.className),
        ),
    ).toEqual([]);
  }
});

test('Precise Canvas values survive switching modes and feed the layer count', async ({ page }) => {
  await page.goto('/phone.html?canvas#process');
  const root = page.locator('section.active');
  const tap = (name: string) => root.getByRole('button', { name, exact: true }).tap();
  const field = (name: string) => root.getByLabel(name, { exact: true });
  await field('Layer height slider').fill('0.17');
  await expect(field('Layer height')).toHaveValue('0.17');
  await field('Layer height').fill('0.125');
  await expect(field('Layer height slider')).toHaveValue('0.125');
  await field('Sparse infill density').fill('101');
  await tap('Done');
  await expect(field('Sparse infill density')).toBeVisible();
  await field('Sparse infill density').fill('17.5');
  await field('Wall loops').fill('9');
  await tap('Simple');
  await expect(root.getByText('0.125 mm')).toBeVisible();
  await expect(root.getByText('17.5%')).toBeVisible();
  await tap('Advanced');
  await field('Search settings').fill('wipe_inward_distance');
  await expect(root.getByText(/No matching/)).toBeVisible();
  await tap('Expert');
  await expect(root.locator('[data-key="wipe_inward_distance"]')).toBeVisible();
  await field('Process category').selectOption('Quick');
  await tap('Expand settings');
  await expect(field('Wall loops')).toHaveValue('9');
  await tap('Reset Wall loops');
  await expect(field('Wall loops')).toHaveValue('2');
  await tap('Done');
  await tap('Slice plate');
  await expect(root.locator('[data-count]')).toHaveText('456 / 456');
  await tap('Review print');
  await expect(root.getByText('17.5% / 2')).toBeVisible();
});

test('All process categories fit a narrow phone and expose valid defaults', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto('/phone.html?modes#expert');
  const root = page.locator('section.active');
  const category = root.getByLabel('Process category');
  const keys = new Set<string>();
  for (const name of (await category.locator('option').allTextContents()).slice(1)) {
    await category.selectOption(name);
    const list = root.locator('.fields');
    expect(await list.evaluate((n) => n.scrollWidth - n.clientWidth), name).toBeLessThanOrEqual(1);
    expect(
      await list.locator(':invalid').evaluateAll((nodes) => nodes.map((n) => n.getAttribute('aria-label'))),
      name,
    ).toEqual([]);
    for (const key of await list
      .locator('[data-key]')
      .evaluateAll((nodes) => nodes.map((n) => n.getAttribute('data-key')!)))
      keys.add(key);
  }
  expect(keys.size).toBe(397);
});
