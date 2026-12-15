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
  await phone.getByRole('spinbutton', { name: 'Uniform scale value' }).fill('80');
  await tap('Rotate');
  await phone.getByRole('spinbutton', { name: 'Rotation Z value' }).fill('45');
  await tap('Done');
  await expect(phone.getByText('Ø 75.2 × 116.8 mm')).toBeVisible();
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
  await expect(phone.locator('[data-count]')).toHaveText('200 / 974');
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
    await expect(page.locator('section.active footer button.primary')).toBeInViewport();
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

test('Canvas keeps common slider stops separate from exact values', async ({ page }) => {
  await page.goto('/phone.html?canvas#process');
  const root = page.locator('section.active');
  const field = (name: string) => root.getByLabel(name, { exact: true });
  const slider = field('Sparse infill density slider');
  const value = field('Sparse infill density');
  await slider.fill('40');
  await slider.press('ArrowRight');
  await expect(value).toHaveValue('100');
  await expect(slider).toHaveAttribute('aria-valuetext', '100%');
  await slider.press('ArrowLeft');
  await expect(value).toHaveValue('40');
  await root.getByRole('button', { name: 'Solid infill 100%' }).tap();
  await expect(value).toHaveValue('100');
  await value.fill('65');
  await field('Layer height').fill('0.45');
  await root.getByRole('button', { name: 'Expert' }).tap();
  await expect(value).toHaveValue('65');
  await expect(field('Layer height slider')).toHaveAttribute('max', '0.4');
  await expect(field('Layer height')).toHaveValue('0.45');
  await expect(field('Wall loops slider')).toHaveAttribute('max', '8');
  await field('Search settings').fill('xy_hole_compensation');
  const compensation = root.locator('[data-key=xy_hole_compensation]');
  await compensation.getByRole('slider').fill('-0.15');
  await expect(compensation.getByRole('spinbutton')).toHaveValue('-0.15');
});

test('Model tools use a per-plate draft and the kept cut controls review height', async ({ page }) => {
  await page.goto('/phone.html?canvas');
  const root = page.locator('section.active');
  const tap = (name: string) => root.getByRole('button', { name, exact: true }).tap();
  const number = (name: string) => root.getByRole('spinbutton', { name: name + ' value' });
  await tap('Move');
  await number('Move X').fill('12.5');
  await tap('Rotate');
  await number('Rotation X').fill('25');
  await tap('Scale');
  await root.getByRole('checkbox').uncheck();
  await number('Scale Z').fill('120');
  await tap('Done');
  await tap('Move');
  await expect(number('Move X')).toHaveValue('12.5');
  await tap('Rotate');
  await expect(number('Rotation X')).toHaveValue('25');
  await tap('Lay flat');
  await tap('Base');
  await tap('Cut');
  await expect(number('Cut height')).toHaveValue('87.6');
  await number('Cut height').fill('40');
  await tap('Lower');
  await tap('Apply cut');
  await tap('Cut');
  await expect(number('Cut height')).toHaveValue('40');
  await tap('Reset model');
  await tap('Cancel');
  await tap('Slice plate');
  await expect(root.locator('[data-count]')).toHaveText('200 / 200');
  await tap('Back');
  await tap('Plate 01 / 03');
  await root.getByRole('button', { name: /Ripple bowl/ }).tap();
  await tap('Move');
  await expect(number('Move X')).toHaveValue('0');
});

test('All tool examples fit narrow phones', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto('/phone.html?tools');
  for (let i = 0; i < 6; i++) {
    await page.getByLabel('Explore Canvas screens').selectOption(String(i));
    const phone = page.locator('section').nth(i);
    await expect(phone.locator('footer .primary')).toBeInViewport();
    expect(
      await phone
        .locator('*')
        .evaluateAll((nodes) =>
          nodes.filter((n) => n.getBoundingClientRect().right > 321).map((n) => n.className),
        ),
    ).toEqual([]);
  }
});

test('Canvas responds to direct manipulation and a picked face', async ({ page }) => {
  await page.goto('/phone.html?canvas');
  const root = page.locator('section.active');
  const tap = (name: string) => root.getByRole('button', { name, exact: true }).tap();
  const drag = async (dx: number, dy: number, target = root.locator('.stage canvas')) => {
    await expect(target).toBeVisible();
    const box = (await target.boundingBox())!;
    const x = box.x + box.width / 2,
      y = box.y + box.height / 2;
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + dx, y + dy, { steps: 4 });
    await page.mouse.up();
  };
  const number = (name: string) => root.getByRole('spinbutton', { name: name + ' value' });
  await tap('Rotate');
  await drag(40, -20);
  await expect(number('Rotation Z')).toHaveValue('30');
  await expect(number('Rotation X')).toHaveValue('15');
  await tap('Scale');
  await drag(0, 40);
  await expect(number('Uniform scale')).toHaveValue('80');
  await tap('Cancel');
  await tap('Lay flat');
  await root.locator('.stage canvas').tap();
  await tap('Rotate');
  await expect(number('Rotation X')).not.toHaveValue('0');
  await tap('Cancel');
  await tap('Cut');
  await drag(0, 30);
  expect(Number(await number('Cut height').inputValue())).toBeLessThan(73);
  await tap('Apply cut');
  await tap('Move');
  // The split halves no longer force the camera to center on their bounds.
  await drag(25, 0, root.getByRole('button', { name: 'Move X handle' }));
  await expect(number('Move X')).not.toHaveValue('0');
  await tap('Done');
  await tap('Cut');
  expect(Number(await number('Cut height').inputValue())).toBeLessThan(73);
});

test('Canvas touch gizmos constrain edits to the chosen axis', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto('/phone.html?canvas');
  const root = page.locator('section.active');
  const tap = (name: string) => root.getByRole('button', { name, exact: true }).tap();
  const number = (name: string) => root.getByRole('spinbutton', { name: name + ' value' });
  const touch = await page.context().newCDPSession(page);
  const swipe = async (name: string, dx: number, dy: number) => {
    const el = name ? root.getByRole('button', { name: name + ' handle' }) : root.locator('.stage canvas');
    await expect(el).toBeVisible();
    const box = (await el.boundingBox())!;
    if (name) {
      expect(box.width).toBeGreaterThanOrEqual(44);
      expect(box.height).toBeGreaterThanOrEqual(44);
    }
    const x = box.x + (name ? box.width / 2 : 8),
      y = box.y + (name ? box.height / 2 : 10);
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
    // Deliver the swipe over several display frames, including a stationary
    // frame before lifting. Chromium can suppress taps after synthetic flings.
    for (const t of [0.25, 0.6, 0.9, 1, 1]) {
      await page.evaluate(() => new Promise<void>((resolve) => requestAnimationFrame(() => resolve())));
      await touch.send('Input.dispatchTouchEvent', {
        type: 'touchMove',
        touchPoints: [{ x: x + t * dx, y: y + t * dy }],
      });
    }
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  };
  await tap('Move');
  await expect(root.getByRole('slider')).toHaveCount(0);
  await tap('Move X handle');
  await expect(number('Move X')).toBeFocused();
  await number('Move X').blur();
  await swipe('Move X', -30, -15);
  await expect(number('Move X')).not.toHaveValue('0');
  await expect(number('Move Y')).toHaveValue('0');
  const x = await number('Move X').inputValue();
  await swipe('', 50, 0);
  await expect(number('Move X')).toHaveValue(x);
  await expect(number('Move Y')).toHaveValue('0');
  await tap('Cancel');
  await expect(root.getByRole('button', { name: 'Slice plate' })).toBeVisible();
  await tap('Rotate');
  await swipe('Rotate Y', -35, 25);
  await expect(number('Rotation Y')).not.toHaveValue('0');
  expect(Math.abs(Number(await number('Rotation Y').inputValue())) % 15).toBe(0);
  await expect(number('Rotation X')).toHaveValue('0');
  await expect(number('Rotation Z')).toHaveValue('0');
  await tap('Cancel');
  await expect(root.getByRole('button', { name: 'Slice plate' })).toBeVisible();
  await tap('Scale');
  await swipe('Scale Z', 0, 30);
  await expect(number('Uniform scale')).not.toHaveValue('100');
  await tap('Reset model');
  await root.getByRole('checkbox').uncheck();
  await swipe('Scale Z', 0, 35);
  await expect(number('Scale Z')).not.toHaveValue('100');
  await expect(number('Scale X')).toHaveValue('100');
  await expect(number('Scale Y')).toHaveValue('100');
  await tap('Cancel');
  await expect(root.getByRole('button', { name: 'Slice plate' })).toBeVisible();
  await tap('Cut');
  await expect(number('Cut height')).toHaveValue('73');
  await swipe('Cut height', 0, -30);
  expect(Number(await number('Cut height').inputValue())).toBeGreaterThan(73);
  await tap('Cancel');
  await expect(root.getByRole('button', { name: 'Slice plate' })).toBeVisible();
});

test('Canvas rotation locks use absolute stops and preserve exact entry', async ({ page }) => {
  await page.goto('/phone.html?canvas');
  const root = page.locator('section.active');
  const tap = (name: string) => root.getByRole('button', { name, exact: true }).tap();
  const angle = (axis: string) => root.getByRole('spinbutton', { name: 'Rotation ' + axis + ' value' });
  const handle = root.getByRole('button', { name: 'Rotate Z handle' });
  await tap('Rotate');
  await expect(root.getByRole('button', { name: '15°' })).toHaveAttribute('aria-pressed', 'true');
  await angle('X').fill('12.25');
  for (const step of [5, 15, 30, 45, 90]) {
    await tap(step + '°');
    await angle('Z').fill('1.5');
    await handle.press('ArrowRight');
    await expect(angle('Z')).toHaveValue(String(step));
  }
  await angle('Z').fill('180');
  await handle.press('ArrowRight');
  await expect(angle('Z')).toHaveValue('-90');
  await tap('45°');
  await angle('Z').fill('0');
  const box = (await root.locator('.stage canvas').boundingBox())!;
  const x = box.x + box.width / 2,
    y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 34, y);
  await expect(angle('Z')).toHaveValue('45');
  await page.mouse.move(x + 29, y);
  await expect(angle('Z')).toHaveValue('45');
  await page.mouse.move(x + 22, y);
  await expect(angle('Z')).toHaveValue('0');
  await page.mouse.up();
  await expect(angle('X')).toHaveValue('12.25');
  await tap('Free');
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x - 27, y);
  await page.mouse.up();
  await expect(angle('Z')).toHaveValue('-20.25');
  await tap('30°');
  await tap('Done');
  await tap('Rotate');
  await expect(angle('Z')).toHaveValue('-20.25');
  await expect(root.getByRole('button', { name: '30°' })).toHaveAttribute('aria-pressed', 'true');
});

test('Canvas pans and pinches independently of the model and keeps framing across tools', async ({
  page,
}) => {
  await page.goto('/phone.html?canvas');
  const root = page.locator('section.active');
  const tap = (name: string) => root.getByRole('button', { name, exact: true }).tap();
  const canvas = root.locator('.stage canvas');
  const touch = await page.context().newCDPSession(page);
  const sample = async () =>
    canvas.evaluate((el: HTMLCanvasElement) => {
      const { width, height } = el;
      const data = el.getContext('2d')!.getImageData(0, 0, width, height).data;
      let sumX = 0,
        sumY = 0,
        count = 0;
      for (let i = 0; i < data.length; i += 4) {
        if (data[i]! > 140 && data[i]! > data[i + 1]! * 1.6) {
          sumX += (i / 4) % width;
          sumY += Math.floor(i / 4 / width);
          count++;
        }
      }
      return { x: sumX / count / width, y: sumY / count / height, count };
    });
  await tap('Move');
  await expect.poll(async () => (await sample()).count).toBeGreaterThan(1000);
  const box = (await canvas.boundingBox())!;
  const before = await sample();
  const pair = (x: number, y: number, distance: number) =>
    [-1, 1].map((sign, i) => ({
      x: box.x + box.width / 2 + x + sign * distance,
      y: box.y + box.height / 2 + y,
      id: i + 1,
    }));
  await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: pair(0, 0, 45) });
  await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: pair(-45, 25, 55) });
  await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await expect.poll(async () => (await sample()).x).toBeLessThan(before.x - 0.08);
  const after = await sample();
  expect(after.count).toBeGreaterThan(before.count * 1.25);
  expect(after.y).toBeGreaterThan(before.y + 0.03);
  for (const axis of ['X', 'Y']) await expect(root.getByLabel('Move ' + axis + ' value')).toHaveValue('0');
  await tap('Scale');
  await expect.poll(async () => (await sample()).x).toBeLessThan(0.44);
  await tap('Pan camera');
  const stage = (await canvas.boundingBox())!;
  const x = stage.x + stage.width * 0.4,
    y = stage.y + stage.height * 0.5;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 85, y - 45, { steps: 4 });
  await page.mouse.up();
  await expect.poll(async () => (await sample()).x).toBeGreaterThan(0.54);
  await expect(root.getByLabel('Uniform scale value')).toHaveValue('100');
  await tap('Move');
  await expect.poll(async () => (await sample()).x).toBeGreaterThan(0.54);
  await tap('Reset view');
  await expect.poll(async () => Math.abs((await sample()).x - before.x)).toBeLessThan(0.02);
  await expect.poll(async () => Math.abs((await sample()).count / before.count - 1)).toBeLessThan(0.05);
});
