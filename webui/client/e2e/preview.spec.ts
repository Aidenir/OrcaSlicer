import { expect, test } from '@playwright/test';

import { colouredShare, fakePreviewServer, toolpathCanvas } from './fakePreview';

test.use({ locale: 'en-US' });

test('draws the toolpaths of the sliced plate over the bed', async ({ page }) => {
  const server = await fakePreviewServer(page);
  await page.goto('/preview');
  const canvas = await toolpathCanvas(page);
  await expect(canvas).toHaveAttribute('data-vertices', '31367');
  expect(server.state.toolpathRequests).toBe(1);
  // A plate with a current slice is not sliced again.
  expect(server.state.sliceRequests).toBe(0);
  // The toolpaths' colours cover a good part of the plate; the bed alone has little colour.
  expect(await colouredShare(page)).toBeGreaterThan(0.004);
  // The Preview tab keeps the Prepare tab's sidebar.
  await expect(page.getByRole('complementary', { name: 'Printer' })).toBeVisible();
});

test('slices a plate that has objects but no slice, as the desktop does on showing Preview', async ({
  page,
}) => {
  const server = await fakePreviewServer(page, { sliced: false });
  await page.goto('/preview');
  await toolpathCanvas(page);
  await expect.poll(() => server.state.sliceRequests).toBe(1);
  const bare = await colouredShare(page);

  // The plate's thumbnail shows the desktop's states: the progress while slicing...
  const thumb = page.getByRole('button', { name: 'Plate 1', exact: true });
  await server.progress(40);
  await expect(thumb).toContainText('40%');
  // ...then the slice's toolpaths, once it is done.
  await server.finish();
  await expect(page.locator('.toolpath-view')).toHaveAttribute('data-vertices', '31367');
  await expect(thumb).not.toContainText('%');
  expect(await colouredShare(page)).toBeGreaterThan(bare + 0.004);
  expect(server.state.sliceRequests).toBe(1);
});

test('shows Slice on a plate without a slice, and slices it when its thumbnail is clicked', async ({
  page,
}) => {
  const server = await fakePreviewServer(page, { sliced: false });
  // A slice that failed is not retried on its own.
  await page.route('**/api/v1/jobs', (route) =>
    route.fulfill({
      json: {
        jobs: [
          {
            id: '6',
            kind: 'slice',
            info: { project: '1', plate: 0 },
            state: 'failed',
            percent: 10,
            message: '',
            error: 'Nothing to be sliced',
            warnings: [],
            created: 0,
          },
        ],
      },
    }),
  );
  await page.goto('/preview');
  await toolpathCanvas(page);
  const thumb = page.getByRole('button', { name: 'Plate 1', exact: true });
  await expect(thumb).toContainText('Review');
  expect(server.state.sliceRequests).toBe(0);
  await thumb.click();
  await expect.poll(() => server.state.sliceRequests).toBe(1);
});

test('an empty plate is not sliced and shows only the bed', async ({ page }) => {
  const server = await fakePreviewServer(page, { objects: false, sliced: false });
  await page.goto('/preview');
  const canvas = await toolpathCanvas(page);
  await expect(canvas).toHaveAttribute('data-vertices', '0');
  await expect(page.getByRole('button', { name: 'Plate 1', exact: true })).not.toContainText('Slice');
  expect(server.state.sliceRequests).toBe(0);
});

test('keeps the camera of the Prepare tab', async ({ page }) => {
  await fakePreviewServer(page, { objects: false, sliced: false });
  await page.goto('/prepare');
  const plate = page.locator('.plate-view');
  await expect(plate).toBeVisible();
  // Orbit the camera in Prepare.
  const box = (await plate.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 150, box.y + box.height / 2 + 60, { steps: 8 });
  await page.mouse.up();
  const snap = () =>
    page.evaluate(() =>
      (document.querySelector('.plate-view') as HTMLElement & { snapshot(): string }).snapshot(),
    );
  const prepare = await snap();

  await page.getByRole('link', { name: 'Preview' }).click();
  await toolpathCanvas(page);
  // Both draw the same bed from the same camera: the frames hardly differ.
  const diff = await page.evaluate(
    async ([a, b]) => {
      const pixels = async (src: string) => {
        const image = new Image();
        image.src = src;
        await image.decode();
        const c = new OffscreenCanvas(image.width, image.height);
        const ctx = c.getContext('2d')!;
        ctx.drawImage(image, 0, 0);
        return ctx.getImageData(0, 0, image.width, image.height).data;
      };
      const [p, q] = [await pixels(a!), await pixels(b!)];
      if (p.length !== q.length) return 1;
      let differ = 0;
      for (let i = 0; i < p.length; i += 4)
        if (Math.abs(p[i]! - q[i]!) + Math.abs(p[i + 1]! - q[i + 1]!) + Math.abs(p[i + 2]! - q[i + 2]!) > 30)
          differ += 1;
      return differ / (p.length / 4);
    },
    [prepare, await snap()],
  );
  expect(diff).toBeLessThan(0.02);
});

test('the legend lists the line types with their time and filament, and hides one when clicked', async ({
  page,
}) => {
  await fakePreviewServer(page);
  await page.goto('/preview');
  await toolpathCanvas(page);
  const legend = page.locator('.preview-legend');
  // One filament: Line Type, as the desktop's default.
  await expect(legend.getByRole('combobox', { name: 'View' })).toHaveValue('1');
  await expect(legend.getByRole('columnheader', { name: 'Line Type' })).toBeVisible();
  const infill = legend.getByRole('row').filter({ hasText: 'Sparse infill' });
  await expect(infill).toContainText('1.21m');
  await expect(infill).toContainText('3.61g');
  // The travel row has the server's distance and moves.
  const travel = legend.getByRole('row').filter({ hasText: 'Travel' });
  await expect(travel).toContainText('3.47m');
  await expect(travel).toContainText('1.2K');
  await expect(legend).toContainText('Total time:26m3s');
  await expect(legend).toContainText('Prepare time:<1s');
  await expect(legend).toContainText('Total Filament:3.61 m  10.77g');

  const snapshot = () =>
    page.locator('.toolpath-view').evaluate((el) => (el as never as { snapshot(): string }).snapshot());
  const before = await snapshot();
  const eye = infill.getByRole('button', { name: 'Sparse infill' });
  await expect(eye).toHaveAttribute('aria-pressed', 'true');
  await infill.click();
  await expect(eye).toHaveAttribute('aria-pressed', 'false');
  await expect.poll(snapshot).not.toBe(before);
  await infill.click();
  await expect(eye).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(snapshot).toBe(before);
});

test('the view type switch shows the colours of each view type', async ({ page }) => {
  await fakePreviewServer(page);
  await page.goto('/preview');
  await toolpathCanvas(page);
  const legend = page.locator('.preview-legend');
  const select = legend.getByRole('combobox', { name: 'View' });
  const options = await select.locator('option').allTextContents();
  expect(options).toEqual([
    'Summary',
    'Line Type',
    'Filament',
    'Speed',
    'Actual Speed',
    'Acceleration',
    'Jerk',
    'Layer Height',
    'Line Width',
    'Flow',
    'Actual Flow',
    'Layer Time',
    'Layer Time (log)',
    'Fan Speed',
    'Temperature',
    'Pressure Advance',
  ]);

  const lineType = await page
    .locator('.toolpath-view')
    .evaluate((el) => (el as never as { snapshot(): string }).snapshot());
  await select.selectOption({ label: 'Layer Height' });
  await expect(legend).toContainText('Layer height (mm)');
  // From the highest value down, as the desktop lists a range.
  const values = (await legend.getByRole('row').allTextContents()).map(Number);
  expect(values.length).toBeGreaterThan(1);
  expect(values[0]).toBeGreaterThan(values.at(-1)!);
  expect(values.at(-1)).toBe(0.2);
  await expect
    .poll(() =>
      page.locator('.toolpath-view').evaluate((el) => (el as never as { snapshot(): string }).snapshot()),
    )
    .not.toBe(lineType);

  await select.selectOption({ label: 'Speed' });
  await expect(legend).toContainText('Speed (mm/s)');
  await expect(legend.getByRole('columnheader', { name: 'Options' })).toBeVisible();
  await expect(legend.getByRole('button', { name: 'Travel' })).toBeVisible();

  await select.selectOption({ label: 'Filament' });
  await expect(legend.getByRole('columnheader', { name: 'Model' })).toBeVisible();
  await expect(legend.getByRole('row').filter({ hasText: /^1/ })).toContainText('3.61 m    10.77g');
  await expect(legend).toContainText('Filament change times:0');
  await expect(legend).toContainText('Cost:0.27');

  await select.selectOption({ label: 'Summary' });
  await expect(legend).toContainText('Total:3.61 m / 10.77g');
  await expect(legend).toContainText('Total time:26m3s');

  // The fold button hides all but the bar.
  await legend.getByRole('button', { name: 'Collapse' }).click();
  await expect(legend).not.toContainText('Total time');
  await expect(select).toBeVisible();
});
