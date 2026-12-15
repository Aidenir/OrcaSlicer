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
