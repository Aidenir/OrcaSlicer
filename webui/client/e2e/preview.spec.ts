import { zipSync, strToU8 } from 'fflate';
import { expect, test } from './session';

import {
  PRESETS,
  CUBE_TOOLPATHS,
  colouredShare,
  fakePreviewServer,
  gcodeLine,
  toolpathCanvas,
} from './fakePreview';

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
  const view = page.getByRole('combobox', { name: 'View' });
  await expect(view).toHaveValue('0');
  await view.selectOption({ label: 'Filament' });
  Object.assign(server.state.result, { slice_id: 'next' });
  await server.finish();
  await expect(view).toHaveValue('0');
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
  await page.getByRole('button', { name: 'Collapse sidebar' }).click();
  await expect(page.getByRole('alert')).toHaveText('Nothing to be sliced');
  await expect(page.getByRole('alert')).toBeInViewport();
  await page.getByRole('button', { name: 'Dismiss', exact: true }).click();
  await expect(page.getByRole('alert')).toHaveCount(0);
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
  const view = legend.getByRole('combobox', { name: 'View' });
  await expect(view).toHaveValue('0');
  await view.selectOption({ label: 'Line Type' });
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
  await expect(select).toBeVisible();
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

const snapshot = (page: import('@playwright/test').Page) =>
  page.locator('.toolpath-view').evaluate((el) => (el as never as { snapshot(): string }).snapshot());

test('the layer slider shows a range of layers, by keys, wheel and drag', async ({ page }) => {
  await fakePreviewServer(page);
  await page.goto('/preview');
  await toolpathCanvas(page);
  const slider = page.locator('.layer-slider');
  await expect(slider.getByRole('slider')).toHaveCount(2);
  const [lower, higher] = await slider.getByRole('slider').all();
  // All 100 layers, the higher handle selected.
  await expect(slider).toHaveAttribute('data-lower', '0');
  await expect(slider).toHaveAttribute('data-higher', '99');
  await expect(higher!).toHaveAttribute('aria-valuetext', '100, 20.00');
  await expect(lower!).toHaveAttribute('aria-valuetext', '1, 0.20');
  const all = await snapshot(page);

  // Down moves the higher handle a layer, Shift+Down five.
  await page.keyboard.press('ArrowDown');
  await expect(slider).toHaveAttribute('data-higher', '98');
  await page.keyboard.press('Shift+ArrowDown');
  await expect(slider).toHaveAttribute('data-higher', '93');
  await expect(slider.locator('.layer-label-above')).toHaveText('94\n18.80');
  await expect.poll(() => snapshot(page)).not.toBe(all);

  // The wheel over the slider moves the selected handle.
  await slider.hover();
  await page.mouse.wheel(0, -100);
  await expect(slider).toHaveAttribute('data-higher', '94');

  // Dragging the lower handle half way up shows the upper half of the layers.
  const box = (await slider.boundingBox())!;
  const handle = (await lower!.boundingBox())!;
  await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
  await page.mouse.down();
  await page.mouse.move(handle.x + handle.width / 2, box.y + box.height / 2, { steps: 5 });
  await page.mouse.up();
  const from = Number(await slider.getAttribute('data-lower'));
  expect(from).toBeGreaterThan(40);
  expect(from).toBeLessThan(60);
  // Up now moves the lower handle, the one last used.
  await page.keyboard.press('ArrowUp');
  await expect(slider).toHaveAttribute('data-lower', String(from + 1));
});

test('one layer mode shows a single layer', async ({ page }) => {
  await fakePreviewServer(page);
  await page.goto('/preview');
  await toolpathCanvas(page);
  const slider = page.locator('.layer-slider');
  const button = page.getByRole('button', { name: 'One layer mode' });
  await expect(button).toHaveAttribute('aria-pressed', 'false');
  await button.click();
  await expect(button).toHaveAttribute('aria-pressed', 'true');
  await expect(slider).toHaveAttribute('data-lower', '49');
  await expect(slider).toHaveAttribute('data-higher', '49');
  await expect(slider.getByRole('slider')).toHaveCount(1);
  await page.keyboard.press('ArrowUp');
  await expect(slider).toHaveAttribute('data-lower', '50');
  await expect(slider).toHaveAttribute('data-higher', '50');
  await button.click();
  await expect(slider).toHaveAttribute('data-lower', '0');
  await expect(slider).toHaveAttribute('data-higher', '99');
});

test("the moves slider draws the top layer's moves up to its handle", async ({ page }) => {
  await fakePreviewServer(page);
  await page.goto('/preview');
  await toolpathCanvas(page);
  const move = page.locator('.move-slider').getByRole('slider', { name: 'Move' });
  const last = Number(await move.getAttribute('aria-valuemax'));
  expect(last).toBeGreaterThan(10);
  await expect(move).toHaveAttribute('aria-valuenow', String(last));
  const full = await snapshot(page);

  // Left steps back a move, Home goes to the layer's first.
  await page.keyboard.press('ArrowLeft');
  await expect(move).toHaveAttribute('aria-valuenow', String(last - 1));
  await page.keyboard.press('Home');
  await expect(move).toHaveAttribute('aria-valuenow', '0');
  await expect.poll(() => snapshot(page)).not.toBe(full);
  // Left at the first move goes on to the end of the layer below.
  await page.keyboard.press('ArrowLeft');
  await expect(page.locator('.layer-slider')).toHaveAttribute('data-higher', '98');
  const below = Number(await move.getAttribute('aria-valuemax'));
  await expect(move).toHaveAttribute('aria-valuenow', String(below));

  // A click on the groove puts the handle there.
  const groove = (await page.locator('.move-groove').boundingBox())!;
  await page.mouse.click(groove.x + groove.width / 2, groove.y + groove.height / 2);
  const half = Number(await move.getAttribute('aria-valuenow'));
  expect(Math.abs(half - below / 2)).toBeLessThanOrEqual(2);
  await page.keyboard.press('End');
  await expect(move).toHaveAttribute('aria-valuenow', String(below));
});

test('the G-code window follows the moves, and the tool marker shows once they leave the end', async ({
  page,
}) => {
  await fakePreviewServer(page);
  await page.goto('/preview');
  await toolpathCanvas(page);
  const move = page.locator('.move-slider').getByRole('slider', { name: 'Move' });
  const last = Number(await move.getAttribute('aria-valuemax'));
  const full = await snapshot(page);

  // The G-code window is hidden until C shows it.
  const gcode = page.getByRole('region', { name: 'G-code' });
  await expect(gcode).toHaveCount(0);
  await page.keyboard.press('c');
  // At the last move: the G-code around the last move's line, without the tool position window.
  const current = gcode.locator('[aria-current="true"]');
  await expect(current).toHaveCount(1);
  const lineAt = async () => Number(await current.locator('.gcode-number').textContent());
  const end = await lineAt();
  expect(end).toBeGreaterThan(1);
  await expect(current).toContainText(gcodeLine(end).split(' ')[0]!);
  // The current line is in the middle of the lines shown.
  const numbers = (await gcode.locator('.gcode-number').allTextContents()).map(Number);
  expect(numbers.length).toBeGreaterThan(5);
  expect(Math.abs(numbers.indexOf(end) - numbers.length / 2)).toBeLessThanOrEqual(1);
  // A long comment is cut at 55 characters.
  const comment = gcode.locator('.gcode-comment').filter({ hasText: 'a comment longer' }).first();
  await expect(comment).toHaveText(/^.{52}\.\.\.$/);
  const tool = page.getByRole('group', { name: 'Tool' });
  await expect(tool).toHaveCount(0);

  // Moving back shows the tool position and moves the window to an earlier line.
  await page.keyboard.press('Home');
  await expect(move).toHaveAttribute('aria-valuenow', '0');
  await expect(tool).toBeVisible();
  await expect(tool).toContainText(/X \d+\.\d{3}\s*Y \d+\.\d{3}\s*Z \d+\.\d{3}/);
  await expect(tool).toContainText(/Speed: \d+/);
  await expect.poll(lineAt).toBeLessThan(end);

  // Back at the end, the marker stays, as the desktop's, so the frame differs from the first.
  await page.keyboard.press('End');
  await expect(move).toHaveAttribute('aria-valuenow', String(last));
  await expect(tool).toBeVisible();
  await expect.poll(lineAt).toBe(end);
  await expect.poll(() => snapshot(page)).not.toBe(full);

  // Unfolded, the window lists the move's properties.
  await tool.getByRole('button', { name: 'Collapse' }).click();
  const higher = Number(await page.locator('.layer-slider').getAttribute('data-higher'));
  const property = (name: string) => tool.getByRole('rowheader', { name, exact: true }).locator('+ td');
  await expect(property('Layer')).toHaveText(String(higher + 1));
  await expect(property('Speed')).toHaveText(/^\d+\.\d mm\/s$/);
  await expect(property('Time')).toHaveText(/\(\d+\.\d{3}s\)$/);

  // C hides the G-code window, and the legend's button shows it again.
  await page.keyboard.press('c');
  await expect(gcode).toHaveCount(0);
  const toggle = page.locator('.preview-legend').getByRole('button', { name: 'G-code' });
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  await toggle.click();
  await expect(gcode).toBeVisible();
  await expect(toggle).toHaveAttribute('aria-pressed', 'true');
});

test('the layer slider adds, shows and deletes layer codes, and a change re-slices', async ({ page }) => {
  const server = await fakePreviewServer(page);
  await page.goto('/preview');
  await toolpathCanvas(page);
  const slider = page.locator('.layer-slider');
  await expect(slider).toHaveAttribute('data-higher', '99');
  const [, higher] = await slider.getByRole('slider').all();
  // A change of the codes makes the slice stale: Preview slices the plate again, as the desktop does.
  let revision = 1;
  const resliced = async () => {
    await expect.poll(() => server.state.sliceRequests).toBe(revision);
    server.state.result = { ...server.state.result, stale: false, revision: ++revision };
    await server.finish();
    await expect(slider).toBeVisible();
  };
  await page.keyboard.press('Shift+ArrowDown'); // layer 95, at 19.00 mm
  await expect(slider).toHaveAttribute('data-higher', '94');

  // A right-click on the handle opens the desktop's menu for a layer without a code.
  await higher!.click({ button: 'right' });
  const menu = page.getByRole('menu');
  await expect(menu.getByRole('menuitem')).toHaveText(['Add Pause', 'Add Custom G-code', 'Jump to layer']);
  await menu.getByRole('menuitem', { name: 'Add Pause' }).click();
  await expect.poll(() => server.state.codePuts.length).toBe(1);
  expect(server.state.codePuts[0]).toEqual({
    mode: 'SingleExtruder',
    gcodes: [{ print_z: 19, type: 'PausePrint', extruder: 1, color: '', extra: '' }],
  });
  await resliced();

  // The code shows on its layer, with the pause icon, and the slider keeps its place.
  await expect(slider).toHaveAttribute('data-higher', '94');
  const tick = slider.locator('.layer-tick[data-tick="94"]');
  await expect(tick).toHaveAttribute('data-type', 'PausePrint');
  await expect(tick.locator('.layer-tick-label')).toHaveText('Pause');
  await expect(tick).toHaveAttribute('title', /Pause: "PAUSE"$/);

  // The button beside the label is the menu's visible way in: on a layer with a pause, Delete Pause.
  await expect(slider.getByRole('button', { name: 'Edit' })).toBeVisible();
  await page.keyboard.press('ArrowDown');
  await slider.getByRole('button', { name: 'Add' }).click();
  await menu.getByRole('menuitem', { name: 'Add Custom G-code' }).click();
  const dialog = page.getByRole('dialog', { name: 'Custom G-code' });
  await expect(dialog.getByRole('button', { name: 'OK' })).toBeDisabled();
  await dialog.getByLabel('Enter Custom G-code used on current layer:').fill('M117 Hello');
  await dialog.getByRole('button', { name: 'OK' }).click();
  await expect.poll(() => server.state.codePuts.length).toBe(2);
  expect(server.state.codePuts[1]!.gcodes.map((c) => [c.print_z, c.type, c.extra])).toEqual([
    [18.8, 'Custom', 'M117 Hello'],
    [19, 'PausePrint', ''],
  ]);
  await resliced();

  // The delete icon on the selected layer's code removes it.
  await expect(slider.locator('.layer-tick[data-tick="93"]')).toHaveAttribute('data-type', 'Custom');
  await slider.getByRole('button', { name: 'Delete' }).click();
  await expect.poll(() => server.state.codePuts.length).toBe(3);
  expect(server.state.codePuts[2]!.gcodes.map((c) => c.type)).toEqual(['PausePrint']);
  await resliced();
  await expect(slider.locator('.layer-tick')).toHaveCount(1);

  // Jump to layer moves the selected handle to the layer typed.
  await slider.getByRole('button', { name: 'Add' }).click();
  await menu.getByRole('menuitem', { name: 'Jump to layer' }).click();
  const jump = page.getByRole('dialog', { name: 'Jump to layer' });
  await jump.getByLabel(/Please enter the layer number/).fill('101');
  await expect(jump.getByRole('button', { name: 'OK' })).toBeDisabled();
  await jump.getByLabel(/Please enter the layer number/).fill('50');
  await jump.getByLabel(/Please enter the layer number/).press('Enter');
  await expect(slider).toHaveAttribute('data-higher', '49');
});

test('the sliced info gives the time of each mode, the layers and what the G-code processor warns of', async ({
  page,
}) => {
  const server = await fakePreviewServer(page);
  server.state.result = {
    ...server.state.result,
    gcode_warnings: [
      { kind: 'conflict', layer: 3, height: 0.6, objects: ['20mm_cube.obj', 'pyramid.obj'] },
      { kind: 'outside_plate' },
    ],
    printable: false,
  };
  await page.goto('/preview');
  await toolpathCanvas(page);

  const info = page.getByRole('region', { name: 'Sliced Info' });
  await expect(info.getByText('Layers', { exact: true })).toBeVisible();
  await expect(info.getByText('100', { exact: true })).toBeVisible();
  await expect(info.getByText('Normal mode', { exact: true })).toBeVisible();
  await expect(info.getByText('26m3s')).toBeVisible();
  await expect(info.getByText('Stealth mode', { exact: true })).toBeVisible();
  await expect(info.getByText('31m16s')).toBeVisible();
  await expect(
    info.getByText(
      'Conflicts of G-code paths have been found at layer 3, Z = 0.60mm. Please separate the conflicted objects farther (20mm_cube.obj <-> pyramid.obj).',
    ),
  ).toBeVisible();
  await expect(info.getByRole('alert')).toHaveText('A G-code path goes beyond plate boundaries.');
  await expect(page.locator('.failure-notice')).toContainText('A G-code path goes beyond plate boundaries.');
  // A path beyond the plate keeps the G-code from being exported, as on the desktop.
  await expect(page.getByRole('button', { name: 'Export G-code file' })).toBeDisabled();

  // The legend shows the normal mode's times, and its button switches to the stealth mode's.
  const legend = page.locator('.preview-legend');
  await expect(legend.locator('.legend-time')).toContainText('Total estimation [Normal mode]');
  await expect(legend.locator('.legend-time')).toContainText('26m3s');
  await legend.getByRole('button', { name: 'Show stealth mode' }).click();
  await expect(legend.locator('.legend-time')).toContainText('31m16s');
  await expect(legend.locator('.legend-time')).not.toContainText('[Normal mode]');
  await legend.getByRole('button', { name: 'Show normal mode' }).click();
  await expect(legend.locator('.legend-time')).toContainText('26m3s');
});

test('toggles translucent object shells without reloading the toolpaths', async ({ page }) => {
  const server = await fakePreviewServer(page);
  await page.goto('/preview');
  const canvas = await toolpathCanvas(page);
  await expect(canvas).toHaveAttribute('data-vertices', '31367');
  const snapshot = () => canvas.evaluate((el) => (el as HTMLElement & { snapshot(): string }).snapshot());
  const toggle = page.getByRole('button', { name: 'Shells', exact: true });
  await expect(toggle).toHaveAttribute('aria-pressed', 'false');
  const legend = page.locator('.preview-legend');
  await legend.getByRole('button', { name: 'Collapse' }).click();
  await legend.getByRole('button', { name: 'G-code', exact: true }).click();
  for (let i = 0; i < 10; i++) await page.keyboard.press('Shift+ArrowDown');
  await expect(page.locator('.layer-slider')).toHaveAttribute('data-higher', '49');
  const original = await snapshot();
  await toggle.click();
  await expect.poll(async () => (await snapshot()) !== original).toBe(true);
  await page.screenshot({ path: 'test-results/shells.png' });
  await toggle.click();
  await expect.poll(async () => (await snapshot()) === original).toBe(true);
  expect(server.state.toolpathRequests).toBe(1);
});

test('renders complete layers while the final preview block is still in flight', async ({ page }) => {
  const server = await fakePreviewServer(page);
  const end = 1024 * 1024;
  Object.assign(server.state.result, { slice_id: 'abc', toolpath_ends: [end, CUBE_TOOLPATHS.length] });
  let release!: () => void;
  const wait = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/toolpaths/abc/0*', (route) =>
    route.fulfill({ body: CUBE_TOOLPATHS.subarray(0, end) }),
  );
  await page.route('**/toolpaths/abc/1*', async (route) => {
    await wait;
    await route.fulfill({ body: CUBE_TOOLPATHS.subarray(end) });
  });
  await page.goto('/preview');
  const canvas = await toolpathCanvas(page);
  try {
    await expect(canvas).toHaveAttribute('data-vertices', /^[1-9]/);
    expect(Number(await canvas.getAttribute('data-vertices'))).toBeLessThan(31367);
    await expect(page.getByText(/Loading toolpaths/)).toBeVisible();
    await expect(page.locator('.layer-slider')).toBeHidden();
    await page.screenshot({ path: 'test-results/progressive.png' });
  } finally {
    release();
  }
  await expect(canvas).toHaveAttribute('data-vertices', '31367');
  await expect(page.locator('.layer-slider')).toHaveAttribute('data-higher', '99');
  expect(server.state.codePuts).toEqual([]);
});

test('changing filament stores its colour and re-slices the selected layer', async ({ page }) => {
  const server = await fakePreviewServer(page);
  // Extend the cube's OVGC tool palette with a second filament.
  const tools = Buffer.concat([
    CUBE_TOOLPATHS.subarray(0, 36),
    Buffer.from([255, 0, 0, 255]),
    CUBE_TOOLPATHS.subarray(36),
  ]);
  tools.writeUInt32LE(2, 16);
  server.state.result.toolpaths_size = tools.length;
  await page.route('**/plates/1/toolpaths', (route) => route.fulfill({ body: tools }));
  await page.goto('/preview');
  const slider = page.locator('.layer-slider');
  await expect(slider).toHaveAttribute('data-higher', '99');
  // Shift+Down goes 5 layers down once the slider takes keys, which can be just after it shows.
  await expect(async () => {
    if ((await slider.getAttribute('data-higher')) === '99') await page.keyboard.press('Shift+ArrowDown');
    await expect(slider).toHaveAttribute('data-higher', '94', { timeout: 500 });
  }).toPass();
  await slider.getByRole('button', { name: 'Add' }).click();
  await page.getByRole('menuitem', { name: 'Change Filament' }).hover();
  await page.getByRole('menuitem', { name: 'Filament 2' }).click();
  await expect.poll(() => server.state.sliceRequests).toBe(1);
  expect(server.state.codePuts).toEqual([
    {
      mode: 'MultiAsSingle',
      gcodes: [{ print_z: 19, type: 'ToolChange', extruder: 2, color: '#FF0000', extra: '' }],
    },
  ]);
  server.state.result = { ...server.state.result, stale: false, revision: 2 };
  await server.finish();
  await expect(slider.locator('.layer-tick[data-tick="94"]')).toHaveAttribute('data-type', 'ToolChange');
});

test.describe('Tablet preview', () => {
  test.use({ viewport: { width: 1024, height: 768 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  test('downloads a cached slice once and keeps it through rotation and summary review', async ({ page }) => {
    const server = await fakePreviewServer(page);
    await page.goto('/prepare');
    // Wait for the slice metadata before mounting Preview, as after a finished job.
    await page.getByRole('button', { name: 'Export', exact: true }).tap();
    await expect(page.getByRole('button', { name: 'Export G-code file' })).toBeEnabled();
    await page.getByRole('dialog').getByRole('button', { name: 'Close' }).tap();
    await page.getByRole('link', { name: 'Preview' }).tap();
    const canvas = await toolpathCanvas(page);
    await expect(canvas).toHaveAttribute('data-vertices', '31367');
    await page.getByRole('button', { name: 'Settings', exact: true }).tap();
    await expect(page.getByRole('region', { name: 'Sliced Info' })).toBeVisible();
    await page.setViewportSize({ width: 390, height: 844 });
    await page.locator('.settings-grip').tap();
    await expect(page.locator('.sidebar')).toBeHidden();
    for (const [width, height] of [
      [390, 844],
      [568, 320],
    ] as const) {
      await page.setViewportSize({ width, height });
      const actions = (await page.locator('.plate-actions').boundingBox())!;
      const legend = (await page.locator('.preview-legend').boundingBox())!;
      const history = (await page.locator('.preview-area .topbar-undo-redo').boundingBox())!;
      const add = (await page.locator('.layer-code-button').boundingBox())!;
      expect(history.x + history.width).toBeLessThan(actions.x);
      expect(history.y + history.height <= legend.y || history.x + history.width <= legend.x).toBe(true);
      expect(actions.y + actions.height <= legend.y || legend.x + legend.width <= actions.x).toBe(true);
      expect(actions.x + actions.width <= add.x || actions.y + actions.height <= add.y).toBe(true);
      expect(legend.x + legend.width <= add.x || legend.y + legend.height <= add.y).toBe(true);
      expect((await page.locator('.layer-groove').boundingBox())!.height).toBeGreaterThan(24);
    }
    await expect(canvas).toHaveAttribute('data-vertices', '31367');
    expect(server.state.toolpathRequests).toBe(1);
    expect(server.state.sliceRequests).toBe(0);
  });
});

for (const path of ['/', '/preview']) {
  test(
    'vendor bed stays behind the printable surface in ' + (path === '/' ? 'Prepare' : 'Preview'),
    async ({ page }) => {
      await fakePreviewServer(page);
      await page.emulateMedia({ colorScheme: 'dark' });
      await page.route('**/api/v1/presets', (r) =>
        r.fulfill({
          json: {
            ...PRESETS,
            printer: {
              ...PRESETS.printer,
              model: { ...PRESETS.printer.model, vendor: 'BBL', name: 'Bambu Lab P2S' },
            },
            bed: {
              ...PRESETS.bed,
              area: [
                [0, 0],
                [256, 0],
                [256, 256],
                [0, 256],
              ],
            },
          },
        }),
      );
      await page.route('**/api/v1/projects/1/project.3mf', (r) => r.fulfill({ body: 'PK\x03\x04fixture' }));
      const left = page.waitForResponse('**/icons/bbl_bed_pei_left.svg');
      const front = page.waitForResponse('**/icons/bbl_bed_pei_bottom_n.svg');
      const loaded = page.waitForResponse('**/beds/BBL/bbl-3dp-X1.stl');
      await page.goto(path);
      if (path === '/preview') await toolpathCanvas(page);
      await (await loaded).finished();
      expect((await left).ok() && (await front).ok()).toBe(true);
      const host = page.locator('.plate-view, .toolpath-view').first();
      await host.locator('.plate-canvas').waitFor();
      // Let the STL loader attach the model and both renderers finish their queued frame.
      await page.evaluate(
        () =>
          new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))),
      );
      // The centre includes the cube and grid lines. The dark surface should still
      // occupy most of it, even with the vendor STL directly beneath it.
      const surfaceShare = () =>
        host.evaluate(async (el) => {
          const image = new Image();
          image.src = (el as HTMLElement & { snapshot(): string }).snapshot();
          await image.decode();
          const w = Math.floor(image.width * 0.24),
            h = Math.floor(image.height * 0.24);
          const ctx = new OffscreenCanvas(w, h).getContext('2d')!;
          ctx.drawImage(image, -Math.floor((image.width - w) / 2), -Math.floor((image.height - h) / 2));
          const pixels = ctx.getImageData(0, 0, w, h).data;
          let count = 0;
          for (let i = 0; i < pixels.length; i += 4)
            if (pixels[i] === 56 && pixels[i + 1] === 55 && pixels[i + 2] === 61) count++;
          return count / (w * h);
        });
      await expect.poll(surfaceShare).toBeGreaterThan(0.7);
      const name = path === '/' ? 'prepare' : 'preview';
      await page.screenshot({ path: 'test-results/bed-' + name + '.png' });
      const box = (await host.locator('.plate-canvas').boundingBox())!;
      const x = box.x + box.width * 0.3,
        y = box.y + box.height * 0.58;
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + 55, y + 28, { steps: 4 });
      await page.mouse.up();
      await page.mouse.wheel(0, -220);
      await page.screenshot({ path: 'test-results/angled-' + name + '.png' });
      await expect.poll(surfaceShare).toBeGreaterThan(0.65);
    },
  );
}

test('opens the desktop plate menu in Preview and adds a standalone cylinder', async ({ page }) => {
  const { project } = await fakePreviewServer(page);
  let body: unknown;
  await page.route('**/projects/1/ops', (route) => {
    body = route.request().postDataJSON();
    return route.fulfill({ json: project });
  });
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.goto('/preview');
  await toolpathCanvas(page);
  await page.locator('.toolpath-view .plate-canvas').click({ button: 'right', position: { x: 240, y: 220 } });
  const item = (name: string) => page.getByRole('menuitem', { name, exact: true });
  await expect(item('Reload All')).toBeVisible();
  await item('Add Primitive').hover();
  await page.screenshot({ path: 'test-results/plate-menu.png' });
  await item('Cylinder').click();
  await page.getByRole('button', { name: 'OK', exact: true }).click();
  await expect
    .poll(() => body)
    .toMatchObject({
      op: 'plate.edit',
      action: 'primitive',
      shape: 'Cylinder',
      plate: 0,
      revision: project.revision,
      size: [expect.any(Number), expect.any(Number)],
    });
  await expect(page.locator('.plate-view')).toBeVisible();
});

test('picks a loaded AMS tray above presets and only changes the chosen filament', async ({ page }) => {
  await fakePreviewServer(page);
  const pla = { ...PRESETS.filament.presets[0]!, label: 'Generic PLA', material: 'PLA' };
  const petg = { ...pla, label: 'Generic PETG', name: 'Generic PETG @System', material: 'PETG' };
  const filament = {
    ...PRESETS.filament,
    selected: [pla.name, pla.name],
    colors: ['#FFFFFF', '#444444'],
    presets: [pla, petg],
  };
  await page.route('**/api/v1/presets', (r) => r.fulfill({ json: { ...PRESETS, filament } }));
  await page.route('**/api/v1/bambu/devices', (r) =>
    r.fulfill({
      json: [
        {
          id: 'p',
          name: 'P2S',
          state: {
            connection: 'online',
            slots: [
              { slot: 0, type: 'PETG', color: '#FAFAFA' },
              { slot: 1, type: 'PLA', color: '#BD9ADB' },
              { slot: 2, type: 'PETG', color: '#23509A', remaining: 0 },
              { slot: 3, type: 'ABS', color: '#F6DCAC' },
            ],
          },
        },
      ],
    }),
  );
  let body: unknown;
  await page.route('**/api/v1/presets/filaments/assign', (r) => {
    body = r.request().postDataJSON();
    return r.fulfill({
      json: {
        ...PRESETS,
        filament: { ...filament, selected: [pla.name, petg.name], colors: ['#FFFFFF', '#23509A'] },
      },
    });
  });
  await page.goto('/preview');
  const combo = page.getByRole('combobox', { name: 'Filament 2', exact: true });
  await combo.click();
  const list = page.getByRole('listbox', { name: 'Filament 2' });
  await expect(list.getByRole('option').first()).toHaveText('A1Generic PETG');
  await expect(list.getByRole('option', { name: /A4.*ABS/ })).toBeDisabled();
  await expect(list.getByText('System presets')).toBeVisible();
  await page.screenshot({ path: 'test-results/ams-dropdown.png' });
  await combo.press('Home');
  await combo.press('ArrowDown');
  await combo.press('ArrowDown');
  await combo.press('Enter');
  await expect(combo).toHaveText('Generic PETG');
  expect(body).toEqual({
    selected: filament.selected,
    colors: filament.colors,
    slots: [
      { name: pla.name, color: '#FFFFFF' },
      { name: petg.name, color: '#23509A' },
    ],
  });
});

test('syncs two AMS colours into separate filament slots before applying', async ({ page }) => {
  await fakePreviewServer(page);
  const filament = {
    ...PRESETS.filament,
    presets: PRESETS.filament.presets.map((p) => ({ ...p, material: 'PLA' })),
  };
  await page.route('**/api/v1/presets', (r) => r.fulfill({ json: { ...PRESETS, filament } }));
  await page.route('**/api/v1/bambu/devices', (r) =>
    r.fulfill({
      json: [
        {
          id: 'p',
          name: 'Test',
          state: {
            connection: 'online',
            slots: ['#AA2200', '#1166FF'].map((color, slot) => ({
              slot,
              color,
              type: 'PLA',
              remaining: slot === 1 ? 0 : 70,
            })),
          },
        },
      ],
    }),
  );
  let body: unknown;
  await page.route('**/api/v1/presets/filaments/assign', (r) => {
    body = r.request().postDataJSON();
    return r.fulfill({ json: PRESETS });
  });
  await page.goto('/preview');
  await page.getByRole('button', { name: 'Filament 1 colour', exact: true }).click();
  await page.getByRole('button', { name: 'Sync all' }).click();
  const dialog = page.getByRole('dialog', { name: 'Filament assignments' });
  await expect(dialog.locator('input[type=color]')).toHaveCount(2);
  await page.screenshot({ path: 'test-results/ams-sync.png' });
  await dialog.getByRole('button', { name: 'Apply' }).click();
  await expect.poll(() => body).toMatchObject({ slots: [{ color: '#AA2200' }, { color: '#1166FF' }] });
});

test('empty Preview plate offers primitives and handy models', async ({ page }) => {
  await fakePreviewServer(page, { objects: false, sliced: false });
  await page.goto('/preview');
  const canvas = page.locator('.toolpath-view .plate-canvas');
  await canvas.click({ button: 'right', position: { x: 240, y: 220 } });
  const item = (name: string) => page.getByRole('menuitem', { name, exact: true });
  await expect(item('Delete All')).toBeDisabled();
  await expect(item('Add Primitive')).toBeEnabled();
  await item('Add Handy models').hover();
  await expect(item('3DBenchy')).toBeVisible();
});

test('adds a built-in filament without changing the selected slot', async ({ page }) => {
  await fakePreviewServer(page);
  const pla = PRESETS.filament.presets[0]!;
  const petg = { ...pla, name: 'Generic PETG @System', label: 'Generic PETG', material: 'PETG' };
  await page.route('**/api/v1/presets/filaments/catalog', (route) => {
    if (route.request().method() === 'GET')
      return route.fulfill({
        json: {
          generation: 7,
          presets: [
            { ...pla, material: 'PLA', enabled: true },
            { ...petg, enabled: false },
          ],
        },
      });
    expect(route.request().postDataJSON()).toEqual({ generation: 7, changes: { [petg.name]: true } });
    return route.fulfill({ json: { ...PRESETS, filament: { ...PRESETS.filament, presets: [pla, petg] } } });
  });
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.goto('/preview');
  const combo = page.getByRole('combobox', { name: 'Filament 1', exact: true });
  await combo.click();
  await page.getByRole('option', { name: /Add\/Remove filament/ }).click();
  const dialog = page.getByRole('dialog', { name: 'Add/Remove filament' });
  await expect(dialog.getByRole('checkbox', { name: /PLA/ })).toBeDisabled();
  await dialog.getByLabel('Material', { exact: true }).selectOption('PETG');
  await expect(dialog.getByRole('checkbox')).toHaveCount(1);
  await dialog.getByRole('checkbox', { name: /PETG/ }).check();
  await page.screenshot({ path: 'test-results/filament-catalog.png' });
  await dialog.getByRole('button', { name: 'Apply' }).click();
  await expect(dialog).toHaveCount(0);
  await expect(combo).toContainText('PLA');
  await combo.click();
  await expect(page.getByRole('option', { name: 'Generic PETG' })).toBeVisible();
});

test('exports a visible toolpath range as OBJ', async ({ page }) => {
  await fakePreviewServer(page);
  await page.goto('/preview');
  await toolpathCanvas(page);
  const pending = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export toolpaths as OBJ' }).click();
  const file = await pending;
  expect(file.suggestedFilename()).toBe('plate-1.obj');
  expect(await file.failure()).toBeNull();
});

test('inspects standalone G-code and selects a sliced 3MF plate without slicing', async ({ page }) => {
  const server = await fakePreviewServer(page, { objects: false, sliced: false });
  const sent: string[] = [];
  await page.route('**/inspect-gcode', (route) => {
    sent.push(route.request().postData()!);
    return route.fulfill({ body: CUBE_TOOLPATHS, contentType: 'application/octet-stream' });
  });
  await page.goto('/home');
  await page.getByRole('button', { name: 'OrcaSlicer', exact: true }).click();
  await page.getByRole('menuitem', { name: 'File', exact: true }).hover();
  await page.getByRole('menuitem', { name: 'Open G-code' }).click();
  const dialog = page.getByRole('dialog', { name: 'G-code' });
  const file = dialog.locator('input[type=file]');
  await file.setInputFiles({
    name: 'one.gcode',
    mimeType: 'application/octet-stream',
    buffer: Buffer.from('G1 X1'),
  });
  await expect(dialog.getByRole('img')).toHaveAttribute('data-vertices', '31367');
  const layers = dialog.getByRole('slider', { name: /Layer/ });
  await expect(layers).toHaveValue('99');
  await layers.press('ArrowLeft');
  await expect(layers).toHaveValue('98');
  const archive = zipSync({
    'Metadata/plate_1.gcode': strToU8('G1 X2'),
    'Metadata/plate_2.gcode': strToU8('G1 X3'),
  });
  await file.setInputFiles({ name: 'demo.3mf', mimeType: 'model/3mf', buffer: Buffer.from(archive) });
  await dialog.getByRole('combobox').selectOption('Metadata/plate_2.gcode');
  await expect.poll(() => sent).toEqual(['G1 X1', 'G1 X2', 'G1 X3']);
  expect(server.state.sliceRequests).toBe(0);
  await file.setInputFiles({ name: 'broken.3mf', mimeType: 'model/3mf', buffer: Buffer.from('bad') });
  await expect(dialog.getByRole('alert')).toBeVisible();
  expect(sent).toHaveLength(3);
});

test.describe('Preview rendering on touch devices', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 3 });

  test('limits drawing resolution across rotation without dropping toolpaths', async ({ page }) => {
    const server = await fakePreviewServer(page);
    await page.route('**/api/v1/projects/1/project.3mf', (route) =>
      route.fulfill({ body: Buffer.from(zipSync({ '3D/3dmodel.model': strToU8('<model/>') })) }),
    );
    await page.goto('/preview');
    const host = await toolpathCanvas(page);
    const canvas = host.locator('canvas.plate-canvas');
    for (const [width, height] of [
      [390, 844],
      [844, 390],
    ] as const) {
      await page.setViewportSize({ width, height });
      await expect(host).toHaveAttribute('data-vertices', '31367');
      await expect
        .poll(() =>
          canvas.evaluate((el: HTMLCanvasElement) => {
            const gl = el.getContext('webgl2')!;
            return {
              antialias: gl.getContextAttributes()?.antialias,
              sized:
                gl.drawingBufferWidth === Math.floor(el.clientWidth * 1.5) &&
                gl.drawingBufferHeight === Math.floor(el.clientHeight * 1.5),
              landscape: el.clientWidth > el.clientHeight,
            };
          }),
        )
        .toEqual({ antialias: false, sized: true, landscape: width > height });
      expect(await colouredShare(page)).toBeGreaterThan(0.001);
      await page.screenshot({ path: 'test-results/preview-touch-' + width + '.png' });
    }
    expect(server.state.toolpathRequests).toBe(1);
  });
});

test.describe('Large previews on a desktop browser in a narrow panel', () => {
  test.use({ viewport: { width: 560, height: 900 } });

  test('open in full detail and offer it, as a wide window would', async ({ page }) => {
    await page.addInitScript(() => Object.defineProperty(navigator, 'deviceMemory', { value: 8 }));
    const server = await fakePreviewServer(page);
    Object.assign(server.state.result, {
      slice_id: 'big',
      toolpaths_size: 300 * 1024 * 1024,
      preview_overview_size: CUBE_TOOLPATHS.length,
      preview_pages: [{ first: 0, last: 99, begin: 0, size: CUBE_TOOLPATHS.length }],
    });
    await page.route('**/plates/1/preview/big/*', (route) =>
      route.fulfill({ body: CUBE_TOOLPATHS, contentType: 'application/octet-stream' }),
    );
    await page.goto('/preview');
    const detail = page.getByRole('combobox', { name: 'Preview detail' });
    await expect(detail).toHaveValue('full');
    await expect(detail.locator('option[value=full]')).toHaveCount(1);
  });

  test('open a slice in the overview after a full-detail load was cut short', async ({ page }) => {
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'deviceMemory', { value: 8 });
      sessionStorage.setItem('orca-full-detail-attempt', 'big');
    });
    const server = await fakePreviewServer(page);
    Object.assign(server.state.result, {
      slice_id: 'big',
      toolpaths_size: 300 * 1024 * 1024,
      preview_overview_size: CUBE_TOOLPATHS.length,
      preview_pages: [{ first: 0, last: 99, begin: 0, size: CUBE_TOOLPATHS.length }],
    });
    await page.route('**/plates/1/preview/big/*', (route) =>
      route.fulfill({ body: CUBE_TOOLPATHS, contentType: 'application/octet-stream' }),
    );
    await page.goto('/preview');
    const detail = page.getByRole('combobox', { name: 'Preview detail' });
    await expect(detail).toHaveValue('overview');
    await expect(detail.locator('option[value=full]')).toHaveCount(1);
  });

  test('keep the overview above the 512 MiB limit', async ({ page }) => {
    await page.addInitScript(() => Object.defineProperty(navigator, 'deviceMemory', { value: 8 }));
    const server = await fakePreviewServer(page);
    Object.assign(server.state.result, {
      slice_id: 'huge',
      toolpaths_size: 600 * 1024 * 1024,
      preview_overview_size: CUBE_TOOLPATHS.length,
      preview_pages: [{ first: 0, last: 99, begin: 0, size: CUBE_TOOLPATHS.length }],
    });
    await page.route('**/plates/1/preview/huge/*', (route) =>
      route.fulfill({ body: CUBE_TOOLPATHS, contentType: 'application/octet-stream' }),
    );
    await page.goto('/preview');
    const detail = page.getByRole('combobox', { name: 'Preview detail' });
    await expect(detail).toHaveValue('overview');
    await expect(detail.locator('option[value=full]')).toHaveCount(0);
  });
});

test.describe('Large touch previews', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });

  test('loads only the requested section and recovers after context loss', async ({ page }) => {
    const server = await fakePreviewServer(page);
    Object.assign(server.state.result, {
      slice_id: 'large',
      toolpaths_size: 111522268,
      preview_overview_size: CUBE_TOOLPATHS.length,
      preview_pages: [{ first: 100, last: 199, begin: 12345, size: CUBE_TOOLPATHS.length }],
    });
    await page.route('**/api/v1/projects/1/project.3mf', (route) =>
      route.fulfill({ body: Buffer.from(zipSync({ '3D/3dmodel.model': strToU8('<model/>') })) }),
    );
    const requests: string[] = [];
    await page.route('**/plates/1/preview/large/*', (route) => {
      requests.push(route.request().url().split('/').pop()!);
      return route.fulfill({ body: CUBE_TOOLPATHS, contentType: 'application/octet-stream' });
    });
    await page.goto('/preview');
    const host = await toolpathCanvas(page);
    const detail = page.getByRole('combobox', { name: 'Preview detail' });
    await expect(detail).toHaveValue('overview');
    await expect(host).toHaveAttribute('data-vertices', '31367');
    await expect(page.locator('.layer-slider')).toHaveCount(0);
    await page.screenshot({ path: 'test-results/large-overview.png' });
    await detail.selectOption('0');
    await expect(page.locator('.layer-slider [role=slider]').first()).toHaveAttribute('aria-valuemin', '101');
    await expect(page.getByText('Export toolpaths as OBJ')).toHaveCount(0);
    await page.screenshot({ path: 'test-results/large-page.png' });
    await host.locator('canvas.plate-canvas').dispatchEvent('webglcontextlost');
    await expect(detail).toHaveValue('overview');
    await expect(host).toHaveAttribute('data-vertices', '31367');
    expect(requests).toEqual(['overview?deflate=1', '0?deflate=1', 'overview?deflate=1']);
    expect(server.state.toolpathRequests).toBe(0);
  });
});

test('scrubs across the entire print without downloading the full file', async ({ page }) => {
  const server = await fakePreviewServer(page);
  Object.assign(server.state.result, {
    slice_id: 'paged',
    toolpaths_size: 600 * 1024 * 1024,
    preview_overview_size: CUBE_TOOLPATHS.length,
    preview_pages: [0, 1, 2].map((i) => ({
      first: i * 100,
      last: i * 100 + 99,
      begin: 0,
      size: CUBE_TOOLPATHS.length,
    })),
  });
  const requests: string[] = [];
  await page.route('**/plates/1/preview/paged/*', (route) => {
    requests.push(route.request().url().split('/').pop()!);
    return route.fulfill({ body: CUBE_TOOLPATHS, contentType: 'application/octet-stream' });
  });
  await page.goto('/preview');
  await toolpathCanvas(page);
  const slider = page.locator('.preview-scrub input');
  await slider.fill('260');
  await expect(page.locator('.layer-slider [role=slider]').first()).toHaveAttribute('aria-valuenow', '260');
  await slider.fill('13');
  await expect(page.locator('.layer-slider [role=slider]').first()).toHaveAttribute('aria-valuenow', '13');
  expect(requests).toEqual(['overview?deflate=1', '2?deflate=1', '0?deflate=1']);
  expect(server.state.toolpathRequests).toBe(0);
  expect(server.state.codePuts).toEqual([]);
});

test('slices an unsliced plate once after the background delay in Prepare', async ({ page }) => {
  const server = await fakePreviewServer(page, { sliced: false });
  await page.addInitScript(() =>
    localStorage.setItem('orca.preferences', JSON.stringify({ backgroundSlice: true })),
  );
  await page.goto('/prepare');
  await expect(page.locator('.plate-canvas').first()).toBeVisible();
  expect(server.state.sliceRequests).toBe(0);
  await expect.poll(() => server.state.sliceRequests, { timeout: 16000 }).toBe(1);
});
