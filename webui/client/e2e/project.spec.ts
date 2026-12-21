import { zipSync, unzipSync, strToU8 } from 'fflate';
import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from './session';

import { encodeMesh } from '../src/prepare/meshBlob';
import { fakeConfigs, fakeSettings, KLIPPER_CARD } from './fakeSettings';

const HEALTH = {
  status: 'ok',
  app: 'OrcaSlicer',
  version: '2.6.0-dev',
  build_id: 'test',
  commit: '1a2b3c4d5e',
  api: 'v1',
  config_options: 1200,
};

const preset = (name: string) => ({ name, label: name, vendor: 'Custom Printer', kind: 'system' });

const PRESETS = {
  printer: { ...KLIPPER_CARD, selected: 'MyKlipper 0.4 nozzle', presets: [preset('MyKlipper 0.4 nozzle')] },
  print: {
    dirty: false,
    selected: '0.20mm Standard @MyKlipper',
    presets: [preset('0.20mm Standard @MyKlipper')],
  },
  filament: {
    dirty: false,
    selected: ['Generic PLA @System'],
    colors: ['#F2754E'],
    presets: [preset('Generic PLA @System')],
  },
  bed: {
    area: [
      [0, 0],
      [250, 0],
      [250, 250],
      [0, 250],
    ],
    exclude: [],
    types: ['Cool Plate', 'Textured PEI Plate'],
    types_selectable: true,
    height: 250,
  },
};

// A 20 mm cube: 8 vertices, 12 triangles.
const CUBE = encodeMesh({
  positions: new Float32Array([
    -10, -10, -10, 10, -10, -10, 10, 10, -10, -10, 10, -10, -10, -10, 10, 10, -10, 10, 10, 10, 10, -10, 10,
    10,
  ]),
  indices: new Uint32Array([
    0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4,
    7,
  ]),
});

const IDENTITY = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
const at = (x: number, y: number) => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, x, y, 10, 1];

const object = (name: string, x: number, y: number, id: number) => ({
  id,
  name,
  auto_drop: true,
  filament: 1,
  cut: false,
  splittable: true,
  size: [20, 20, 20],
  volumes: [{ id: id + 1, name, type: 'part', mesh: 'cube', transform: IDENTITY, extruder: 1, filament: 0 }],
  instances: [
    {
      id: id + 2,
      transform: at(x, y),
      offset: [x, y, 10],
      rotation: [0, 0, 0],
      scale: [1, 1, 1],
      plate: 0,
      inside: true,
      printable: true,
      bbox: { min: [x - 10, y - 10, 0], max: [x + 10, y + 10, 20] },
    },
  ],
});

const job = (state: string, percent: number, message: string, extra: object = {}) => ({
  id: '7',
  kind: 'slice',
  info: { project: '1', plate: 0 },
  state,
  percent,
  message,
  warnings: [],
  created: 1,
  ...extra,
});

const RESULT = {
  slice_id: 'cube-slice',
  state: 'done',
  stale: false,
  project: '1',
  plate: 0,
  revision: 3,
  gcode_name: 'cube_plate_1.gcode',
  gcode_size: 1234,
  toolpaths_size: 999,
  print_time: 3725,
  filament_used_mm: 1520,
  filament_weight_g: 4.53,
  filament_cost: 0,
};

/** A fake orca-server with one project, which imports every file as a cube. */
async function fakeServer(page: Page, presets: object = PRESETS) {
  const project = {
    id: '1',
    name: 'Untitled',
    revision: 1,
    plates: [{ index: 0, name: '', locked: false, customized: false, offset: [0, 0] }],
    objects: [] as ReturnType<typeof object>[],
    undo: null as string | null,
    redo: null as string | null,
  };
  const imported: string[] = [];
  const ops: Record<string, unknown>[] = [];
  let sliced = false;
  let sliceRequests = 0;

  await page.route('**/api/v1/health', (route) => route.fulfill({ json: HEALTH }));
  await page.route('**/api/v1/presets', (route) => route.fulfill({ json: presets }));
  await page.route('**/api/v1/bambu/setup', (route) =>
    route.fulfill({ json: { enabled: false, plugin: false, installed: false } }),
  );
  await fakeSettings(page, fakeConfigs());
  await page.route('**/api/v1/jobs', (route) => route.fulfill({ json: { jobs: [] } }));
  await page.route('**/api/v1/projects', (route) =>
    route.fulfill({ json: { projects: [{ id: '1', name: project.name, revision: project.revision }] } }),
  );
  await page.route('**/api/v1/projects/1', (route) => route.fulfill({ json: project }));
  await page.route('**/api/v1/projects/1/import?*', (route) => {
    const name = new URL(route.request().url()).searchParams.get('filename')!;
    imported.push(name);
    project.objects.push(object(name, 60 + 40 * project.objects.length, 125, 10 * project.objects.length));
    project.revision += 1;
    return route.fulfill({ json: project });
  });
  await page.route('**/api/v1/projects/1/ops', (route) => {
    const op = route.request().postDataJSON() as { op: string; objects?: number[]; keep_z?: boolean };
    ops.push(op);
    // Split asks whether to keep the pieces' height until it is told.
    if (op.op === 'object.split' && op.keep_z === undefined)
      return route.fulfill({
        status: 409,
        json: { error: 'op_question', message: 'Disable Auto-Drop to preserve Z positioning?' },
      });
    if (op.op === 'object.delete')
      project.objects = project.objects.filter((_, i) => !op.objects!.includes(i));
    project.revision += 1;
    return route.fulfill({ json: project });
  });
  // One step each way: Undo makes the last change Redo's.
  for (const way of ['undo', 'redo'] as const)
    await page.route(`**/api/v1/projects/1/${way}`, (route) => {
      ops.push({ op: way });
      const back = way === 'undo' ? 'redo' : 'undo';
      project[back] = project[way];
      project[way] = null;
      project.revision += 1;
      return route.fulfill({ json: project });
    });
  // Lay on face's faces: the cube's top and front, a tenth of a millimetre out.
  await page.route('**/api/v1/projects/1/objects/*/faces', (route) =>
    route.fulfill({
      json: {
        revision: project.revision,
        faces: [
          {
            normal: [0, 0, 1],
            vertices: [
              [-9, -9, 10.1],
              [9, -9, 10.1],
              [9, 9, 10.1],
              [-9, 9, 10.1],
            ],
          },
          {
            normal: [0, -1, 0],
            vertices: [
              [-9, -10.1, -9],
              [9, -10.1, -9],
              [9, -10.1, 9],
              [-9, -10.1, 9],
            ],
          },
        ],
      },
    }),
  );
  await page.route('**/api/v1/projects/1/plates/*/thumbnail/*', (route) => route.fulfill({ json: {} }));
  await page.route('**/api/v1/blobs/cube', (route) =>
    route.fulfill({ body: Buffer.from(CUBE), contentType: 'application/octet-stream' }),
  );
  await page.route('**/api/v1/projects/1/plates/1/slice', (route) => {
    if (route.request().method() === 'POST') {
      sliceRequests += 1;
      return route.fulfill({ status: 202, json: { job: '7' } });
    }
    return route.fulfill({ json: sliced ? RESULT : { state: 'none' } });
  });
  await page.route('**/api/v1/projects/1/plates/1/gcode', (route) =>
    route.fulfill({
      body: 'G1 X10 Y10\n',
      contentType: 'text/x-gcode',
      headers: { 'Content-Disposition': 'attachment; filename="cube_plate_1.gcode"' },
    }),
  );

  let send: ((message: object) => void) | null = null;
  await page.routeWebSocket('**/api/v1/events', (ws) => {
    send = (message) => ws.send(JSON.stringify(message));
    send({ seq: 0, type: 'hello', data: { resync: false } });
  });

  return {
    project,
    imported,
    ops,
    sliceRequests: () => sliceRequests,
    finishSlice: () => {
      sliced = true;
    },
    emit: async (message: object) => {
      await expect.poll(() => send !== null).toBe(true);
      send!(message);
    },
  };
}

/** Drops files on an element as the browser does when they are dragged from the desktop. */
async function dropFiles(page: Page, selector: string, files: { name: string; text: string }[]) {
  const transfer = await page.evaluateHandle((list) => {
    const dt = new DataTransfer();
    for (const f of list) dt.items.add(new File([f.text], f.name));
    return dt;
  }, files);
  await page.dispatchEvent(selector, 'dragover', { dataTransfer: transfer });
  await page.dispatchEvent(selector, 'drop', { dataTransfer: transfer });
}

test.use({ locale: 'en-US' });

test('advanced editing disables slicing when every instance is non-printable', async ({ page }) => {
  const server = await fakeServer(page);
  const cube = object('cube.stl', 125, 125, 0);
  cube.instances[0]!.printable = false;
  server.project.objects.push(cube);
  await page.goto('/');
  await expect(page.getByRole('img', { name: /250 × 250 × 250 mm/ })).toHaveAttribute('data-objects', '1');
  await expect(page.getByRole('button', { name: 'Slice plate', exact: true })).toBeDisabled();
  expect(server.sliceRequests()).toBe(0);
});

test('imports models, slices the plate and downloads its G-code', async ({ page }) => {
  const server = await fakeServer(page);
  await page.goto('/');
  const plate = page.getByRole('img', { name: /250 × 250 × 250 mm/ });
  await expect(plate).toBeVisible();
  const slice = page.getByRole('button', { name: 'Slice plate', exact: true });
  await expect(slice).toBeDisabled();

  // With the toolbar's Add button, which opens the file chooser...
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await (await chooser).setFiles({ name: 'cube.stl', mimeType: 'model/stl', buffer: Buffer.from('solid') });
  await expect(plate).toHaveAttribute('data-objects', '1');

  // ...and by dropping a file on the plate.
  await dropFiles(page, '.plate-area', [{ name: 'second.obj', text: 'v 0 0 0' }]);
  await expect(plate).toHaveAttribute('data-objects', '2');
  expect(server.imported).toEqual(['cube.stl', 'second.obj']);

  await expect(slice).toBeEnabled();
  await slice.click();
  await expect.poll(() => server.sliceRequests()).toBe(1);
  await server.emit({ seq: 1, type: 'job.started', data: job('running', 0, 'Slicing') });
  await server.emit({
    seq: 2,
    type: 'job.progress',
    data: { id: '7', percent: 40, message: 'Generating perimeters' },
  });
  await expect(page.getByRole('button', { name: 'Slicing 40%' })).toBeDisabled();

  server.finishSlice();
  await server.emit({ seq: 3, type: 'job.finished', data: job('done', 100, '', { result: RESULT }) });
  const info = page.getByRole('region', { name: 'Sliced Info' });
  await expect(info).toContainText('Estimated time');
  await expect(info).toContainText('1h2m');
  await expect(info).toContainText('1.52');
  await expect(info).toContainText('4.53');
  await expect(slice).toBeEnabled();

  // The print button's mode is "Export G-code file" by default.
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export G-code file' }).click();
  expect((await download).suggestedFilename()).toBe('cube_plate_1.gcode');
});

test('chooses what the slice and print buttons do from their menus', async ({ page }) => {
  const server = await fakeServer(page);
  server.project.objects.push(object('cube.stl', 125, 125, 0));
  await page.goto('/');

  const slicing = page.getByRole('group', { name: 'Slice plate' });
  await slicing.getByRole('button', { name: 'Options' }).click();
  const menu = page.getByRole('menu', { name: 'Slice plate' });
  await expect(menu.getByRole('menuitemradio')).toHaveText(['Slice all', 'Slice plate']);
  await menu.getByRole('menuitemradio', { name: 'Slice all' }).click();
  await expect(menu).toBeHidden();
  await page.getByRole('button', { name: 'Slice all', exact: true }).click();
  await expect.poll(() => server.sliceRequests()).toBe(1);

  await page.getByRole('group', { name: 'Print plate' }).getByRole('button', { name: 'Options' }).click();
  const printing = page.getByRole('menu', { name: 'Print plate' });
  await expect(printing.getByRole('menuitemradio', { name: 'Print plate' })).toBeEnabled();
  await expect(printing.getByRole('menuitemradio', { name: 'Export G-code file' })).toBeChecked();
  await page.keyboard.press('Escape');
  await expect(printing).toBeHidden();
});

test('Slice all skips empty plates and keeps going after a rejected plate', async ({ page }) => {
  const server = await fakeServer(page);
  for (const index of [1, 2, 3]) {
    server.project.plates.push({ ...server.project.plates[0]!, index, offset: [300 * index, 0] });
    const cube = object('cube.stl', 125 + 300 * index, 125, 3 * index);
    cube.instances[0]!.plate = index;
    server.project.objects.push(cube);
  }
  const requests: number[] = [];
  const done = new Set<number>();
  await page.route('**/api/v1/projects/1/plates/*/slice', (route) => {
    const n = Number(route.request().url().split('/').at(-2));
    if (route.request().method() === 'GET')
      return route.fulfill({ json: done.has(n) ? { ...RESULT, plate: n - 1 } : { state: 'none' } });
    requests.push(n);
    return n === 3
      ? route.fulfill({ status: 409, json: { message: 'Cannot start this slice.' } })
      : route.fulfill({ status: 202, json: { job: String(n) } });
  });
  await page.goto('/');
  await page.getByRole('group', { name: 'Slice plate' }).getByRole('button', { name: 'Options' }).click();
  await page.getByRole('menuitemradio', { name: 'Slice all' }).click();
  await page.getByRole('button', { name: 'Slice all', exact: true }).click();
  await expect.poll(() => requests).toEqual([2, 3, 4]);
  const last = { id: '4', info: { project: '1', plate: 3 } };
  await server.emit({ seq: 1, type: 'job.started', data: job('running', 35, '', last) });
  done.add(2);
  await server.emit({
    seq: 2,
    type: 'job.finished',
    data: job('done', 100, '', { id: '2', info: { project: '1', plate: 1 } }),
  });
  const selected = page.getByRole('button', { name: 'Plate 2', exact: true });
  await expect(selected).toHaveAttribute('aria-current', 'true');
  await expect(selected.getByTitle('Slice complete')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Slicing plate 4: 35%' })).toBeDisabled();
  await expect(page.getByLabel('Plate 3', { exact: true })).toContainText('Review');
  done.add(4);
  await server.emit({ seq: 3, type: 'job.finished', data: job('done', 100, '', last) });
  await expect(page.getByTitle('Slice complete')).toHaveCount(2);
  await expect(page.getByRole('button', { name: 'Slice all', exact: true })).toBeEnabled();
  expect(requests).toEqual([2, 3, 4]);
});

test('shows why a slice failed', async ({ page }) => {
  const server = await fakeServer(page);
  server.project.objects.push(object('cube.stl', 125, 125, 0));
  await page.goto('/');
  await page.getByRole('button', { name: 'Slice plate', exact: true }).click();
  await expect.poll(() => server.sliceRequests()).toBe(1);
  await server.emit({
    seq: 1,
    type: 'job.finished',
    data: job('failed', 10, '', { error: 'Some objects are too close.' }),
  });
  await expect(page.getByRole('alert')).toHaveText('Some objects are too close.');
});

test('keeps failures on separate plates until each retries', async ({ page }) => {
  const server = await fakeServer(page);
  server.project.plates.push({ ...server.project.plates[0]!, index: 1, offset: [300, 0] });
  await page.goto('/');
  const second = { id: '8', info: { project: '1', plate: 1 } };
  await server.emit({ seq: 1, type: 'job.finished', data: job('failed', 0, '', { error: 'First error' }) });
  await server.emit({
    seq: 2,
    type: 'job.finished',
    data: job('failed', 0, '', { ...second, error: 'Second error' }),
  });
  const errors = page.locator('.slice-failures');
  await expect(errors.getByRole('alert')).toHaveText(['First error', 'Second error']);
  await errors.getByRole('button', { name: 'Plate 2' }).click();
  await expect(page.locator('.plate-thumb[aria-current=true]')).toHaveAccessibleName('Plate 2');
  await server.emit({
    seq: 3,
    type: 'job.started',
    data: job('running', 0, '', { ...second, id: '9', created: 2 }),
  });
  await expect(errors.getByRole('alert')).toHaveText('First error');
});

test('shows rejected slice requests in Preview and clears the error on retry', async ({ page }) => {
  const server = await fakeServer(page);
  server.project.objects.push(object('cube.stl', 125, 125, 0));
  let reject = true;
  await page.route('**/api/v1/projects/1/plates/1/slice', (route) =>
    route.request().method() === 'POST' && reject
      ? route.fulfill({ status: 409, json: { message: 'Cannot start this slice.' } })
      : route.fallback(),
  );
  await page.goto('/');
  const slice = page.getByRole('button', { name: 'Slice plate', exact: true });
  await slice.click();
  await expect(page.getByRole('alert')).toHaveText('Cannot start this slice.');
  reject = false;
  await slice.click();
  await expect.poll(() => server.sliceRequests()).toBe(1);
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('selects an object by clicking it, and deletes it', async ({ page }) => {
  const server = await fakeServer(page);
  server.project.objects.push(object('cube.stl', 125, 125, 0));
  await page.goto('/');
  const plate = page.getByRole('img', { name: /250 × 250 × 250 mm/ });
  await expect(plate).toHaveAttribute('data-objects', '1');
  const remove = page.getByRole('button', { name: 'Delete the selected object' });
  await expect(remove).toBeDisabled();

  // The cube stands at the plate's centre, which the default view frames at the centre of the canvas.
  const box = (await plate.boundingBox())!;
  await expect
    .poll(async () => {
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      return remove.isEnabled();
    })
    .toBe(true);
  await remove.click();
  await expect(plate).toHaveAttribute('data-objects', '0');
});

/** Right-clicks the middle of the plate, where the default view frames a cube at the plate's centre. */
async function openMenuOnCube(page: Page) {
  const plate = page.getByRole('img', { name: /250 × 250 × 250 mm/ });
  await expect(plate).toHaveAttribute('data-objects', '1');
  const box = (await plate.boundingBox())!;
  const menu = page.getByRole('menu', { name: 'cube.stl' });
  await expect
    .poll(async () => {
      await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2, { button: 'right' });
      return menu.isVisible();
    })
    .toBe(true);
  return { plate, menu };
}

test("right-clicking an object opens the desktop's object menu", async ({ page }) => {
  const server = await fakeServer(page);
  server.project.objects.push(object('cube.stl', 125, 125, 0));
  await page.goto('/');
  const { plate, menu } = await openMenuOnCube(page);
  await expect(plate).toHaveAttribute('data-selected', '0');
  await expect(menu.getByRole('menuitem')).toHaveText([
    /^Cut/,
    /^Copy/,
    /^Clone/,
    'Instances',
    'Center',
    'Drop',
    'Transform',
    'Align/Distribute',
    'Modify',
    'Rename',
    'Plate',
    /^Delete/,
    'Add Part',
    'Add Negative Part',
    'Add Modifier',
    'Add Support Blocker',
    'Add Support Enforcer',
  ]);
  await expect(menu.getByRole('menuitemcheckbox')).toHaveText([/^Printable/, 'Auto Drop']);
  await expect(menu.getByRole('menuitemcheckbox', { name: /^Printable/ })).toHaveAttribute(
    'aria-checked',
    'true',
  );
  // The cube stands centred on the bed: Center and Drop have nothing to do.
  await expect(menu.getByRole('menuitem', { name: 'Center' })).toBeDisabled();
  await expect(menu.getByRole('menuitem', { name: 'Drop' })).toBeDisabled();

  const item = menu.getByRole('menuitem', { name: 'Transform' });
  await item.hover();
  await expect(item).toHaveAttribute('aria-expanded', 'true');
  await item.click();
  const transform = page.getByRole('menu', { name: 'Transform' });
  await expect(transform).toContainText('Mirror:');
  await transform.getByRole('menuitem', { name: 'Along Y Axis' }).click();
  await expect(menu).toBeHidden();
  await expect.poll(() => server.ops).toEqual([{ op: 'object.mirror', objects: [0], axis: 'y' }]);

  await openMenuOnCube(page);
  await page.getByRole('menuitem', { name: 'Plate' }).click();
  await page.getByRole('menuitem', { name: 'Add plate' }).click();
  await expect.poll(() => server.ops.at(-1)).toEqual({ op: 'object.move_to_plate', objects: [0], to: 1 });

  await openMenuOnCube(page);
  await page.getByRole('menuitem', { name: /^Delete/ }).click();
  await expect(plate).toHaveAttribute('data-objects', '0');
  expect(server.ops.at(-1)).toEqual({ op: 'object.delete', objects: [0] });
});

test('clones the selected object through the Clone dialog', async ({ page }) => {
  const server = await fakeServer(page);
  server.project.objects.push(object('cube.stl', 125, 125, 0));
  await page.goto('/');
  await openMenuOnCube(page);
  await page.getByRole('menuitem', { name: /^Clone/ }).click();

  const dialog = page.getByRole('dialog', { name: 'Clone' });
  await expect(dialog).toBeVisible();
  await dialog.getByLabel('Number of copies:').fill('3');
  await expect(dialog.getByLabel('Auto arrange plate after cloning:')).toBeChecked();
  await dialog.getByRole('button', { name: 'OK' }).click();
  await expect(dialog).toBeHidden();
  await expect
    .poll(() => server.ops)
    .toEqual([{ op: 'object.clone', objects: [0], count: 3, arrange: true, plate: 0 }]);

  // Ctrl+K opens it for the selection too.
  await page.keyboard.press('ControlOrMeta+k');
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toBeHidden();
  expect(server.ops).toHaveLength(1);
});

test("the plate's menu arranges it, and the toolbar arranges all plates", async ({ page }) => {
  const server = await fakeServer(page);
  server.project.objects.push(object('cube.stl', 125, 125, 0));
  await page.goto('/');
  const plate = page.getByRole('img', { name: /250 × 250 × 250 mm/ });
  await expect(plate).toHaveAttribute('data-objects', '1');
  const box = (await plate.boundingBox())!;
  // A right click beside the plate, on nothing.
  const empty = { x: box.x + box.width - 30, y: box.y + box.height / 2 };
  const menu = page.getByRole('menu', { name: 'Plate' });
  await expect
    .poll(async () => {
      await page.mouse.click(empty.x, empty.y, { button: 'right' });
      return menu.isVisible();
    })
    .toBe(true);
  await expect(menu.getByRole('menuitem')).toHaveText([
    'Select All',
    'Select All Plates',
    'Delete All',
    'Arrange',
    'Auto Rotate',
    'Order By',
    'Name',
    'Filament',
    'Height',
    'Size',
    'All Plates',
    'Modify',
    'Edit Plate Name',
    'Lock',
    'Delete Plate',
    'Add Primitive',
    'Add Handy models',
    'Add Models',
    'Reload All',
    'Replace all with 3D files...',
  ]);
  await menu.getByRole('menuitem', { name: 'Arrange' }).click();
  await expect.poll(() => server.ops).toEqual([{ op: 'plate.arrange', plate: 0 }]);

  await page.getByRole('button', { name: 'Arrange all objects' }).click();
  await expect.poll(() => server.ops.at(-1)).toEqual({ op: 'plate.arrange' });

  // Select All selects the plate's objects, and Delete removes them.
  await page.mouse.click(empty.x, empty.y, { button: 'right' });
  await menu.getByRole('menuitem', { name: 'Select All', exact: true }).click();
  await expect(plate).toHaveAttribute('data-selected', '0');
  await page.keyboard.press('Delete');
  await expect.poll(() => server.ops.at(-1)).toEqual({ op: 'object.delete', objects: [0] });
});

test("the object menu's instances, split, rename and printable send their ops", async ({ page }) => {
  const server = await fakeServer(page);
  server.project.objects.push(object('cube.stl', 125, 125, 0));
  await page.goto('/');
  await openMenuOnCube(page);
  await page.getByRole('menuitem', { name: 'Instances' }).click();
  const instances = page.getByRole('menu', { name: 'Instances' });
  // One instance: none to remove.
  await expect(instances.getByRole('menuitem', { name: /^Remove instance/ })).toBeDisabled();
  await instances.getByRole('menuitem', { name: /^Add instance/ }).click();
  await expect.poll(() => server.ops).toEqual([{ op: 'object.set_instances', object: 0, count: 2 }]);

  await openMenuOnCube(page);
  await page.getByRole('menuitem', { name: 'Instances' }).click();
  await page.getByRole('menuitem', { name: /^Set number of instances/ }).click();
  const copies = page.getByRole('dialog', { name: 'Copies of the selected object' });
  await copies.getByLabel('Number of copies:').fill('5');
  await copies.getByRole('button', { name: 'OK' }).click();
  await expect.poll(() => server.ops.at(-1)).toEqual({ op: 'object.set_instances', object: 0, count: 5 });

  // Split asks whether to keep the floating pieces' height, then splits with the answer.
  await openMenuOnCube(page);
  await page.getByRole('menuitem', { name: 'Modify' }).click();
  await page.getByRole('menuitem', { name: 'To Objects' }).click();
  const question = page.getByRole('dialog', { name: 'Object with floating parts was detected' });
  await expect(question).toBeVisible();
  await question.getByRole('button', { name: 'Yes' }).click();
  await expect.poll(() => server.ops.at(-1)).toEqual({ op: 'object.split', object: 0, keep_z: true });

  await openMenuOnCube(page);
  await page.getByRole('menuitem', { name: 'Rename' }).click();
  const rename = page.getByRole('dialog', { name: 'Rename' });
  await rename.getByLabel('Name').fill('a/b');
  await expect(rename.getByRole('button', { name: 'OK' })).toBeDisabled();
  await rename.getByLabel('Name').fill('Box');
  await rename.getByRole('button', { name: 'OK' }).click();
  await expect.poll(() => server.ops.at(-1)).toEqual({ op: 'object.rename', object: 0, name: 'Box' });

  await openMenuOnCube(page);
  await page.getByRole('menuitemcheckbox', { name: /^Printable/ }).click();
  await expect
    .poll(() => server.ops.at(-1))
    .toEqual({ op: 'object.printable', objects: [0], printable: false });
});

test("the object menu's Add Part and Add Modifier add a shape or load a file into the object", async ({
  page,
}) => {
  const server = await fakeServer(page);
  server.project.objects.push(object('cube.stl', 125, 125, 0));
  await page.goto('/');
  await openMenuOnCube(page);
  for (const label of [
    'Add Part',
    'Add Negative Part',
    'Add Modifier',
    'Add Support Blocker',
    'Add Support Enforcer',
  ])
    await expect(page.getByRole('menuitem', { name: label, exact: true })).toBeVisible();
  await page.getByRole('menuitem', { name: 'Add Modifier', exact: true }).click();
  const shapes = page.getByRole('menu', { name: 'Add Modifier' });
  await expect(shapes.getByRole('menuitem')).toHaveText([
    'Load...',
    'Cube',
    'Cylinder',
    'Sphere',
    'Cone',
    'Disc',
    'Torus',
  ]);
  await shapes.getByRole('menuitem', { name: 'Cylinder' }).click();
  // The size dialog asks for the shape's dimensions, at the default for the bed.
  const size = page.getByRole('dialog', { name: 'Cylinder' });
  const diameter = size.getByLabel('Diameter');
  const height = size.getByLabel('Height');
  const side = await diameter.inputValue();
  await expect(height).toHaveValue(side);
  await diameter.fill('0');
  await expect(size.getByRole('alert')).toHaveText('The size must be greater than zero');
  await expect(size.getByRole('button', { name: 'OK' })).toBeDisabled();
  await diameter.fill('x');
  await expect(size.getByRole('alert')).toHaveText('Invalid numeric input.');
  await diameter.fill('10');
  // Uniform scale changes the others in proportion.
  await size.getByLabel('Uniform scale').check();
  await diameter.fill('20');
  await expect(height).toHaveValue(String(Number((Number(side) * 2).toFixed(2))));
  await size.getByLabel('Uniform scale').uncheck();
  await height.fill('5');
  await expect(diameter).toHaveValue('20');
  await size.getByLabel('Save these settings as default').check();
  await size.getByRole('button', { name: 'OK' }).click();
  await expect
    .poll(() => server.ops.at(-1))
    .toEqual({
      op: 'volume.add_primitive',
      object: 0,
      instance: 0,
      type: 'modifier',
      shape: 'cylinder',
      size: [20, 5],
      name: 'Generic-Cylinder',
    });
  // The saved size is offered next time; Cancel adds nothing.
  await openMenuOnCube(page);
  await page.getByRole('menuitem', { name: 'Add Negative Part', exact: true }).click();
  await page
    .getByRole('menu', { name: 'Add Negative Part' })
    .getByRole('menuitem', { name: 'Cylinder' })
    .click();
  await expect(size.getByLabel('Diameter')).toHaveValue('20');
  await expect(size.getByLabel('Height')).toHaveValue('5');
  await size.getByRole('button', { name: 'Cancel' }).click();
  await expect(size).toBeHidden();
  expect(server.ops).toHaveLength(1);

  // Load... chooses files, each posted to the import route for the object.
  await openMenuOnCube(page);
  await page.getByRole('menuitem', { name: 'Add Part', exact: true }).click();
  const chooser = page.waitForEvent('filechooser');
  const request = page.waitForRequest('**/api/v1/projects/1/import?*');
  await page.getByRole('menu', { name: 'Add Part' }).getByRole('menuitem', { name: 'Load...' }).click();
  await (await chooser).setFiles({ name: 'lid.stl', mimeType: 'model/stl', buffer: Buffer.from('solid') });
  const params = new URL((await request).url()).searchParams;
  expect([params.get('filename'), params.get('object'), params.get('type')]).toEqual([
    'lid.stl',
    '0',
    'part',
  ]);
});

test("the canvas toolbar's tools act on the selection or the plates", async ({ page }) => {
  const server = await fakeServer(page);
  server.project.objects.push(object('cube.stl', 125, 125, 0));
  await page.goto('/');
  // Nothing selected: the tools for one object are off, Auto orient turns them all.
  await expect(page.getByRole('button', { name: /^Add instance/ })).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Split to objects' })).toBeDisabled();
  await page.getByRole('button', { name: 'Auto orient all/selected objects' }).click();
  await expect.poll(() => server.ops).toEqual([{ op: 'plate.orient' }]);
  await page.getByRole('button', { name: 'Add plate' }).click();
  await expect.poll(() => server.ops.at(-1)).toEqual({ op: 'plate.add' });

  await openMenuOnCube(page);
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: /^Add instance/ }).click();
  await expect.poll(() => server.ops.at(-1)).toEqual({ op: 'object.set_instances', object: 0, count: 2 });
  await page.getByRole('button', { name: 'Auto orient all/selected objects' }).click();
  await expect.poll(() => server.ops.at(-1)).toEqual({ op: 'object.orient', objects: [0] });
  // The cube is one shell: Split to parts is off, until its part has several.
  await expect(page.getByRole('button', { name: 'Split to parts' })).toBeDisabled();
});

test("the plate's settings icon opens Plate Settings, which sets the plate's own settings", async ({
  page,
}) => {
  const server = await fakeServer(page);
  const writes: object[] = [];
  let revision = server.project.revision;
  await page.route('**/api/v1/schema/config', (route) =>
    route.fulfill({
      json: {
        format: 1,
        version: '1',
        options: {
          curr_bed_type: {
            type: 'enum',
            label: 'Bed type',
            enum_values: ['Cool Plate', 'Engineering Plate', 'Textured PEI Plate'],
            enum_labels: ['Smooth Cool Plate', 'Engineering Plate', 'Textured PEI Plate'],
          },
        },
      },
    }),
  );
  await page.route('**/api/v1/projects/1/settings', (route) => {
    const body = route.request().postDataJSON() as { key?: string };
    if (body.key) writes.push(body);
    if (body.key) revision += 1;
    return route.fulfill({
      json: {
        revision,
        values: { curr_bed_type: 'Cool Plate', print_sequence: 'by layer', spiral_mode: '0' },
        modified: ['spiral_mode'],
        sequences: { first: [], other: [] },
      },
    });
  });
  await page.goto('/');
  const plate = page.getByRole('img', { name: /250 × 250 × 250 mm/ });
  await expect(plate).toBeVisible();
  const box = (await plate.boundingBox())!;
  type El = HTMLElement & { plateButtonAt?: (plate: number, action: string) => number[] | undefined };
  const p = (await plate.evaluate((el) => (el as El).plateButtonAt?.(0, 'settings')))!;
  await page.mouse.move(box.x + p[0]!, box.y + p[1]!);
  await expect(plate).toHaveAttribute('title', 'Customize current plate');
  await page.mouse.click(box.x + p[0]!, box.y + p[1]!);

  const dialog = page.getByRole('dialog', { name: 'Plate Settings' });
  // The printer's bed types; the plate's own spiral vase setting, the global others.
  const bed = dialog.getByLabel('Bed type');
  await expect(bed.getByRole('option')).toHaveText([
    'Same as Global Plate Type',
    'Smooth Cool Plate',
    'Textured PEI Plate',
  ]);
  await expect(bed).toHaveValue('');
  await expect(dialog.getByLabel('Spiral vase')).toHaveValue('0');
  await bed.selectOption('Textured PEI Plate');
  await dialog.getByLabel('Print sequence').selectOption('by object');
  await dialog.getByLabel('Spiral vase').selectOption('');
  await dialog.getByLabel('Plate name').fill('Left');
  const start = server.project.revision;
  await dialog.getByRole('button', { name: 'OK' }).click();
  await expect(dialog).toBeHidden();
  await expect.poll(() => server.ops.at(-1)).toEqual({ op: 'plate.rename', plate: 0, name: 'Left' });
  expect(writes).toEqual([
    { revision: start, plate: 0, key: 'curr_bed_type', value: 'Textured PEI Plate' },
    { revision: start + 1, plate: 0, key: 'print_sequence', value: 'by object' },
    { revision: start + 2, plate: 0, key: 'spiral_mode' },
  ]);
});

test('Align/Distribute, from the object menu and the Move window', async ({ page }) => {
  const server = await fakeServer(page);
  const cube = object('cube.stl', 125, 125, 0);
  server.project.objects.push(cube);
  await page.goto('/');
  // One instance: nothing to align with in the menu; the Move window aligns it to the plate.
  await openMenuOnCube(page);
  await expect(page.getByRole('menuitem', { name: 'Align/Distribute' })).toBeDisabled();
  await page.keyboard.press('Escape');
  await page.keyboard.press('m');
  const panel = page.getByRole('group', { name: 'Object operations' });
  const mode = panel.getByRole('combobox', { name: 'Reference for alignment' });
  await expect(mode).toHaveValue('plate');
  await expect(mode.getByRole('option')).toHaveText(['Plate']);
  await expect(panel.getByRole('button', { name: 'Align top (+Z)' })).toBeDisabled();
  await panel.getByRole('button', { name: 'Align left (-X)' }).click();
  await expect
    .poll(() => server.ops.at(-1))
    .toEqual({ op: 'object.align', objects: [0], type: 'x_min', to_plate: true });
  await panel.getByRole('button', { name: 'Done' }).click();

  // Two instances align with each other; distributing needs three.
  cube.instances.push({ ...cube.instances[0]!, id: 99 });
  server.project.revision += 1;
  await page.reload();
  await openMenuOnCube(page);
  await page.getByRole('menuitem', { name: 'Align/Distribute' }).click();
  await expect(page.getByRole('menuitem', { name: 'Distribute left-right (X)' })).toBeDisabled();
  await expect(page.getByRole('menuitem', { name: 'Align top (+Z)' })).toBeDisabled();
  await page.getByRole('menuitem', { name: 'Align back (+Y)' }).click();
  await expect.poll(() => server.ops.at(-1)).toEqual({ op: 'object.align', objects: [0], type: 'y_max' });
  await page.keyboard.press('m');
  await expect(mode).toHaveValue('selection');
  await panel.getByRole('button', { name: 'Align front-back center (Y)' }).click();
  await expect
    .poll(() => server.ops.at(-1))
    .toEqual({ op: 'object.align', objects: [0], type: 'y_center', to_plate: false });
  await expect(panel.getByRole('button', { name: 'Distribute front-back (Y)' })).toBeDisabled();
});

test('Split to parts, from the object menu and the toolbar', async ({ page }) => {
  const server = await fakeServer(page);
  const two = { ...object('cube.stl', 125, 125, 0), parts_splittable: true };
  two.volumes[0] = { ...two.volumes[0]!, splittable: true } as never;
  server.project.objects.push(two);
  await page.goto('/');
  await openMenuOnCube(page);
  await page.getByRole('menuitem', { name: 'Modify' }).click();
  await page.getByRole('menuitem', { name: 'To Parts' }).click();
  await expect.poll(() => server.ops.at(-1)).toEqual({ op: 'object.split_to_parts', object: 0 });
  await page.getByRole('button', { name: 'Split to parts' }).click();
  await expect.poll(() => server.ops.length).toBe(2);
  expect(server.ops.at(-1)).toEqual({ op: 'object.split_to_parts', object: 0 });
});

test('Undo and Redo in the top bar step through the changes, also by their keys', async ({ page }) => {
  const server = await fakeServer(page);
  server.project.undo = 'Delete Object';
  await page.goto('/');
  const undo = page.getByRole('button', { name: /^Undo/ });
  const redo = page.getByRole('button', { name: /^Redo/ });
  await expect(undo).toHaveAttribute('title', 'Undo: Delete Object');
  await expect(redo).toBeDisabled();
  await undo.click();
  await expect(redo).toHaveAttribute('title', 'Redo: Delete Object');
  await expect(undo).toBeDisabled();
  await page.keyboard.press('Control+Y');
  await expect(undo).toBeEnabled();
  await page.keyboard.press('Control+Z');
  await expect.poll(() => server.ops).toEqual([{ op: 'undo' }, { op: 'redo' }, { op: 'undo' }]);
});

test('the gizmos turn on for a selection, and a drag or a face sends the new matrices', async ({ page }) => {
  const server = await fakeServer(page);
  server.project.objects.push(object('cube.stl', 125, 125, 0));
  await page.goto('/');
  const plate = page.getByRole('img', { name: /250 × 250 × 250 mm/ });
  const move = page.getByRole('button', { name: 'Move [M]' });
  await expect(move).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Scale [S]' })).toBeDisabled();

  await openMenuOnCube(page);
  await page.keyboard.press('Escape');
  await page.keyboard.press('m');
  await expect(move).toHaveAttribute('aria-pressed', 'true');
  await expect(plate).toHaveAttribute('data-gizmo', 'move');

  // The move gizmo's middle handle sits on the middle of the cube and moves it in the view's plane.
  const box = (await plate.boundingBox())!;
  const at = await plate.evaluate((el) => (el as HTMLElement & { gizmoAt?: () => number[] }).gizmoAt?.());
  const [x, y] = at ?? [box.width / 2, box.height / 2];
  await page.mouse.move(box.x + x!, box.y + y!);
  await page.mouse.down();
  await page.mouse.move(box.x + x! + 30, box.y + y!, { steps: 5 });
  await page.mouse.up();
  await expect
    .poll(
      () =>
        server.ops.at(-1) as { op: string; kind: string; instances: { object: number; matrix: number[] }[] },
    )
    .toMatchObject({ op: 'instances.transform', kind: 'move', instances: [{ object: 0, instance: 0 }] });
  const moved = (server.ops.at(-1) as { instances: { matrix: number[] }[] }).instances[0]!.matrix;
  expect(moved).toHaveLength(16);
  expect(moved[12]).not.toBeCloseTo(125);

  // Lay on Face: a click on a face of the selected cube lays it on the bed.
  await page.getByRole('button', { name: 'Lay on Face [F]' }).click();
  await expect(plate).toHaveAttribute('data-gizmo', 'flatten');
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect
    .poll(() => server.ops.at(-1))
    .toMatchObject({ op: 'instances.transform', kind: 'flatten', instances: [{ object: 0, instance: 0 }] });
});

test('the Move, Rotate and Scale gizmos show the object operations of the selected object', async ({
  page,
}) => {
  const server = await fakeServer(page);
  server.project.objects.push(object('cube.stl', 125, 125, 0));
  server.project.objects[0]!.instances[0]!.rotation = [0, 0, 30];
  // It floats 5 mm above the bed, so Drop has something to do; it is in the middle, so Center has not.
  server.project.objects[0]!.instances[0]!.bbox = { min: [115, 115, 5], max: [135, 135, 25] };
  await page.goto('/');
  await openMenuOnCube(page);
  await page.keyboard.press('Escape');
  const panel = page.getByRole('group', { name: 'Object operations' });
  await expect(panel).toHaveCount(0);

  await page.keyboard.press('m');
  await expect(panel.getByRole('textbox', { name: 'Position X' })).toHaveValue('125.00');
  await expect(panel.getByRole('textbox', { name: 'Position Z' })).toHaveValue('10.00');
  await panel.getByRole('textbox', { name: 'Position X' }).fill('100');
  await panel.getByRole('textbox', { name: 'Position X' }).press('Enter');
  await expect
    .poll(() => server.ops.at(-1))
    .toEqual({ op: 'instance.transform', object: 0, instance: 0, position: [100, 125, 10] });
  await expect(panel.getByRole('button', { name: 'Center', exact: true })).toBeDisabled();
  await panel.getByRole('button', { name: 'Drop' }).click();
  await expect.poll(() => server.ops.at(-1)).toEqual({ op: 'object.drop', objects: [0] });

  await page.keyboard.press('r');
  await expect(panel.getByRole('textbox', { name: 'Absolute Z' })).toHaveValue('30.00');
  await panel.getByRole('textbox', { name: 'Relative Z' }).fill('15');
  await panel.getByRole('textbox', { name: 'Relative Z' }).press('Enter');
  await expect(panel.getByRole('textbox', { name: 'Relative Z' })).toHaveValue('0.00');
  await expect
    .poll(() => (server.ops.at(-1) as { rotation?: number[] }).rotation?.map((r) => Math.round(r)))
    .toEqual([0, 0, 45]);
  await panel.getByRole('button', { name: 'Reset current rotation to real zeros.' }).click();
  await expect
    .poll(() => server.ops.at(-1))
    .toEqual({ op: 'instance.transform', object: 0, instance: 0, rotation: [0, 0, 0] });

  await page.keyboard.press('s');
  await expect(panel.getByRole('textbox', { name: 'Scale ratios X' })).toHaveValue('100.00');
  await panel.getByRole('textbox', { name: 'Size Y' }).fill('40');
  await panel.getByRole('textbox', { name: 'Size Y' }).press('Enter');
  await expect
    .poll(() => server.ops.at(-1))
    .toEqual({ op: 'instance.transform', object: 0, instance: 0, scale: [2, 2, 2] });
  await panel.getByRole('checkbox', { name: 'Uniform scale' }).uncheck();
  await panel.getByRole('textbox', { name: 'Scale ratios X' }).fill('50');
  await panel.getByRole('textbox', { name: 'Scale ratios X' }).press('Enter');
  await expect
    .poll(() => server.ops.at(-1))
    .toEqual({ op: 'instance.transform', object: 0, instance: 0, scale: [0.5, 1, 1] });

  await panel.getByRole('button', { name: 'Done' }).click();
  await expect(panel).toHaveCount(0);
});

test('the rotate gizmo turns about an axis by its grabber, snapping to 45° in the snap radii', async ({
  page,
}) => {
  const server = await fakeServer(page);
  server.project.objects.push(object('cube.stl', 125, 125, 0));
  await page.goto('/');
  await openMenuOnCube(page);
  await page.keyboard.press('Escape');
  await page.keyboard.press('r');
  const plate = page.getByRole('img', { name: /250 × 250 × 250 mm/ });
  await expect(plate).toHaveAttribute('data-gizmo', 'rotate');
  const box = (await plate.boundingBox())!;
  type El = HTMLElement & {
    gizmoAt?: () => number[];
    rotateGrabber?: (axis: number) => number[] | undefined;
  };
  const middle = (await plate.evaluate((el) => (el as El).gizmoAt?.()))!;
  const grabber = (await plate.evaluate((el) => (el as El).rotateGrabber?.(2)))!;
  expect(grabber).toBeDefined();

  // Z's grabber, taken and dragged to the far side of the middle, within the snap radii: half a turn.
  await page.mouse.move(box.x + grabber[0]!, box.y + grabber[1]!);
  await expect(page.locator('.gizmo-tooltip')).toHaveText('Z: 0.00');
  await page.mouse.down();
  const half = [middle[0]! - (grabber[0]! - middle[0]!) / 2, middle[1]! - (grabber[1]! - middle[1]!) / 2];
  await page.mouse.move(box.x + half[0]!, box.y + half[1]!, { steps: 8 });
  await expect(page.locator('.gizmo-tooltip')).toHaveText('Z: 180.00');
  await page.mouse.up();
  await expect
    .poll(() => server.ops.at(-1))
    .toMatchObject({ op: 'instances.transform', kind: 'rotate', instances: [{ object: 0, instance: 0 }] });
  const matrix = (server.ops.at(-1) as { instances: { matrix: number[] }[] }).instances[0]!.matrix;
  expect(matrix[0]).toBeCloseTo(-1);
  expect(matrix[5]).toBeCloseTo(-1);
  expect(matrix[10]).toBeCloseTo(1);
  // About the cube's middle, which stays where it was.
  expect(matrix[12]).toBeCloseTo(125);
  expect(matrix[13]).toBeCloseTo(125);
});

test('a dropped object stays put until the server rejects the move', async ({ page }) => {
  const server = await fakeServer(page);
  server.project.objects.push(object('cube.stl', 125, 125, 0));
  let rejectMove!: () => void;
  const pending = new Promise<void>((resolve) => (rejectMove = resolve));
  await page.route('**/api/v1/projects/1/ops', async (route) => {
    await pending;
    await route.fulfill({ status: 400, json: { error: 'invalid_op', message: 'Move refused' } });
  });
  await page.goto('/');
  const plate = page.getByRole('img', { name: /250 × 250 × 250 mm/ });
  await openMenuOnCube(page);
  await page.keyboard.press('Escape');
  const remove = page.getByRole('button', { name: 'Delete the selected object' });
  await expect(remove).toBeEnabled();
  const snapshot = () => plate.evaluate((el) => (el as HTMLElement & { snapshot(): string }).snapshot());
  const original = await snapshot();
  const box = (await plate.boundingBox())!;
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 80, y, { steps: 5 });
  const dropped = await snapshot();
  expect(dropped !== original).toBe(true);
  await page.mouse.up();
  await expect(remove).toBeDisabled();
  const waiting = await snapshot();
  rejectMove();
  expect(waiting === dropped).toBe(true);
  await expect(remove).toBeEnabled();
  await expect.poll(async () => (await snapshot()) === original).toBe(true);
});

test('dragging an object selects it and moves it along the bed', async ({ page }) => {
  const server = await fakeServer(page);
  server.project.objects.push(object('cube.stl', 125, 125, 0));
  await page.goto('/');
  const plate = page.getByRole('img', { name: /250 × 250 × 250 mm/ });
  await expect(plate).toHaveAttribute('data-objects', '1');
  const box = (await plate.boundingBox())!;
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  // A drag that starts on the cube, not selected yet, selects it and moves it; the camera stays.
  await expect
    .poll(async () => {
      await page.mouse.move(x, y);
      await page.mouse.down();
      await page.mouse.move(x + 40, y, { steps: 5 });
      await page.mouse.up();
      return server.ops.at(-1);
    })
    .toMatchObject({ op: 'instances.transform', kind: 'move', instances: [{ object: 0, instance: 0 }] });
  const matrix = (server.ops.at(-1) as { instances: { matrix: number[] }[] }).instances[0]!.matrix;
  expect(matrix[12]).toBeGreaterThan(130);
  expect(matrix[13]).toBeCloseTo(125, -1);
  expect(matrix[14]).toBeCloseTo(10);
  await expect(plate).toHaveAttribute('data-selected', '0');
});

test('the plate name on the bed opens Edit Plate Name', async ({ page }) => {
  const server = await fakeServer(page);
  await page.goto('/');
  const plate = page.getByRole('img', { name: /250 × 250 × 250 mm/ });
  await expect(plate).toBeVisible();
  const at = await plate.evaluate((el) =>
    (el as HTMLElement & { plateNameAt?: () => number[] }).plateNameAt?.(),
  );
  const box = (await plate.boundingBox())!;
  await page.mouse.click(box.x + at![0]!, box.y + at![1]!);
  const dialog = page.getByRole('dialog', { name: 'Edit Plate Name' });
  await dialog.getByLabel('Plate name').fill('Brackets');
  await dialog.getByRole('button', { name: 'OK' }).click();
  await expect.poll(() => server.ops.at(-1)).toEqual({ op: 'plate.rename', plate: 0, name: 'Brackets' });
});

test("the plate's lock and Move plate to the front icons", async ({ page }) => {
  const server = await fakeServer(page);
  server.project.plates.push({ index: 1, name: '', locked: true, offset: [300, 0] } as never);
  await page.goto('/');
  const plate = page.getByRole('img', { name: /250 × 250 × 250 mm/ });
  await expect(plate).toBeVisible();
  const box = (await plate.boundingBox())!;
  type El = HTMLElement & { plateButtonAt?: (plate: number, action: string) => number[] | undefined };
  const at = async (index: number, action: string) => {
    const p = (await plate.evaluate(
      (el, [i, a]) => (el as El).plateButtonAt?.(i as number, a as string),
      [index, action],
    ))!;
    return { x: box.x + p[0]!, y: box.y + p[1]! };
  };

  // The first plate is not locked: its icon locks it.
  let icon = await at(0, 'lock');
  await page.mouse.move(icon.x, icon.y);
  await expect(plate).toHaveAttribute('title', 'Lock current plate');
  await page.mouse.click(icon.x, icon.y);
  await expect.poll(() => server.ops.at(-1)).toEqual({ op: 'plate.lock', plate: 0, locked: true });

  // The second one is: its icon unlocks it.
  icon = await at(1, 'lock');
  await page.mouse.move(icon.x, icon.y);
  await expect(plate).toHaveAttribute('title', 'Unlock current plate');
  await page.mouse.click(icon.x, icon.y);
  await expect.poll(() => server.ops.at(-1)).toEqual({ op: 'plate.lock', plate: 1, locked: false });

  icon = await at(1, 'move_to_front');
  await page.mouse.move(icon.x, icon.y);
  await expect(plate).toHaveAttribute('title', 'Move plate to the front');
  await page.mouse.click(icon.x, icon.y);
  await expect.poll(() => server.ops.at(-1)).toEqual({ op: 'plate.move_to_front', plate: 1 });
});

/** A box of two parts beside the cube: the part and a modifier inside it. */
function box(x: number) {
  const o = object('box.stl', x, 125, 50);
  o.volumes.push({
    id: 60,
    name: 'modifier',
    type: 'modifier',
    mesh: 'cube',
    transform: IDENTITY,
    extruder: 1,
    filament: 0,
  });
  return o;
}

test('the object list shows plates, objects and parts, and selects what the 3D view selects', async ({
  page,
}) => {
  const server = await fakeServer(page);
  server.project.objects.push(object('cube.stl', 125, 125, 0), box(60));
  await page.goto('/');
  const plate = page.getByRole('img', { name: /250 × 250 × 250 mm/ });
  await expect(plate).toHaveAttribute('data-objects', '2');

  // A double click on an object shows the objects in the Process panel, as on the desktop.
  const tree = page.getByRole('tree', { name: 'Objects' });
  await expect(tree).toBeHidden();
  const view = (await plate.boundingBox())!;
  await expect
    .poll(async () => {
      await page.mouse.dblclick(view.x + view.width / 2, view.y + view.height / 2);
      return tree.isVisible();
    })
    .toBe(true);
  await expect(page.getByRole('radio', { name: 'Objects' })).toHaveAttribute('aria-checked', 'true');
  await expect(tree.getByRole('treeitem')).toHaveText(['Plate 1', /^cube\.stl/, /^box\.stl/]);
  await expect(tree.getByRole('treeitem', { name: 'cube.stl' })).toHaveAttribute('aria-selected', 'true');

  // A click selects the object in the 3D view too; its arrow shows its parts.
  const boxRow = tree.getByRole('treeitem', { name: 'box.stl' });
  await boxRow.click();
  await expect(plate).toHaveAttribute('data-selected', '1');
  await boxRow.locator('.object-list-expander').click();
  await expect(tree.getByRole('treeitem', { name: 'modifier' })).toBeVisible();

  // The search keeps what matches, with the plate and object above it.
  const search = page.getByRole('searchbox', { name: 'Search plate, object and part.' });
  await search.fill('modi');
  await expect(tree.getByRole('treeitem')).toHaveText(['Plate 1', /^box\.stl/, /^modifier/]);
  await search.fill('');

  // The printable check, then a part's menu.
  await tree.getByRole('treeitem', { name: 'cube.stl' }).getByRole('checkbox', { name: 'Printable' }).click();
  await expect
    .poll(() => server.ops.at(-1))
    .toEqual({ op: 'object.printable', objects: [0], printable: false });
  await tree.getByRole('treeitem', { name: 'modifier' }).click({ button: 'right' });
  const menu = page.getByRole('menu', { name: 'modifier' });
  await expect(menu.getByRole('menuitem')).toHaveText(['Modify', 'Rename', /^Delete/]);
  await menu.getByRole('menuitem', { name: /Delete/ }).click();
  await expect.poll(() => server.ops.at(-1)).toEqual({ op: 'volume.delete', object: 1, volume: 1 });

  // A double click renames in place; a right click opens the 3D view's object menu.
  await tree.getByRole('treeitem', { name: 'cube.stl' }).dblclick();
  const name = tree.getByRole('textbox', { name: 'Rename' });
  await name.fill('Lid');
  await name.press('Enter');
  await expect.poll(() => server.ops.at(-1)).toEqual({ op: 'object.rename', object: 0, name: 'Lid' });
  await tree.getByRole('treeitem', { name: 'box.stl', level: 2 }).click({ button: 'right' });
  await expect(
    page.getByRole('menu', { name: 'box.stl' }).getByRole('menuitem', { name: 'Center' }),
  ).toBeVisible();
});

test("the object list's filament column and the object menu change an object's filament", async ({
  page,
}) => {
  const server = await fakeServer(page, {
    ...PRESETS,
    filament: {
      ...PRESETS.filament,
      selected: ['Generic PLA @System', 'Generic PETG @System'],
      colors: ['#F2754E', '#2850E0'],
    },
  });
  server.project.objects.push(object('cube.stl', 125, 125, 0));
  await page.goto('/');
  await page.getByRole('radio', { name: 'Objects' }).click();
  const tree = page.getByRole('tree', { name: 'Objects' });
  await tree.getByRole('button', { name: /^Change Filament: Filament 1/ }).click();
  const choices = page.getByRole('menu', { name: 'Change Filament' });
  await expect(choices.getByRole('menuitem')).toHaveText(['Generic PLA @System', 'Generic PETG @System']);
  await choices.getByRole('menuitem', { name: 'Generic PETG @System' }).click();
  await expect
    .poll(() => server.ops.at(-1))
    .toEqual({ op: 'object.set_filament', objects: [0], filament: 2 });

  await tree.getByRole('treeitem', { name: 'cube.stl' }).click({ button: 'right' });
  const menu = page.getByRole('menu', { name: 'cube.stl' });
  await menu.getByRole('menuitem', { name: 'Change Filament' }).click();
  await menu.getByRole('menuitem', { name: 'Generic PLA @System' }).click();
  await expect
    .poll(() => server.ops.at(-1))
    .toEqual({ op: 'object.set_filament', objects: [0], filament: 1 });
});

test('a long press of a finger opens the object menu', async ({ page }) => {
  const server = await fakeServer(page);
  server.project.objects.push(object('cube.stl', 125, 125, 0));
  await page.goto('/');
  const plate = page.getByRole('img', { name: /250 × 250 × 250 mm/ });
  await expect(plate).toHaveAttribute('data-objects', '1');
  const box = (await plate.boundingBox())!;
  const menu = page.getByRole('menu', { name: 'cube.stl' });
  // A finger rests on the cube, then lifts after the menu opened.
  const touch = await page.context().newCDPSession(page);
  const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  await expect
    .poll(async () => {
      await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
      await page.waitForTimeout(700);
      await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      return menu.isVisible();
    })
    .toBe(true);
  await expect(menu.getByRole('menuitem', { name: 'Center' })).toBeVisible();
});

test('reviews a plate, refuses changed slices and queues all reviewed plates together', async ({ page }) => {
  const server = await fakeServer(page);
  server.project.objects.push(object('cube.stl', 125, 125, 0));
  server.finishSlice();
  await page.route('**/api/v1/bambu/devices', (route) => route.fulfill({ json: [] }));
  const first = { plate: 0, name: 'cube.gcode', time: 120, slice_id: 'first', warnings: [] };
  const second = { ...first, plate: 1, name: 'second.gcode', slice_id: 'second' };
  const submissions: unknown[] = [];
  let ready = false;
  await page.route('**/api/v1/projects/1/print-plan', (route) => {
    const { plate } = route.request().postDataJSON() as { plate: number | null };
    return route.fulfill({
      json: {
        plate,
        printer: 'MyKlipper',
        queue: 'Workshop',
        revision: 1,
        items:
          plate === null
            ? [first, ready ? second : { plate: 1, issue: 'Slice this plate before printing.' }]
            : [first],
      },
    });
  });
  await page.route('**/api/v1/projects/1/print', (route) => {
    submissions.push(route.request().postDataJSON());
    return ready
      ? route.fulfill({ status: 202, json: { job: '8' } })
      : route.fulfill({ status: 409, json: { error: 'print_refused', message: 'Slice changed.' } });
  });
  await page.route('**/api/v1/jobs/8', (route) =>
    route.fulfill({ json: job('done', 100, '', { id: '8', kind: 'print' }) }),
  );
  await page.goto('/');
  const group = page.getByRole('group', { name: 'Print plate' });
  const select = async (name: string) => {
    await group.getByRole('button', { name: 'Options' }).click();
    await page.getByRole('menuitemradio', { name, exact: true }).click();
    await group.getByRole('button', { name, exact: true }).click();
  };
  const dialog = page.getByRole('dialog');
  const confirm = dialog.getByRole('button', { name: 'Queue print' });
  await select('Print plate');
  await expect(confirm).toBeEnabled();
  expect(submissions).toEqual([]);
  await confirm.click();
  await expect(dialog.getByRole('alert')).toHaveText('Slice changed.');
  await dialog.getByText('Close').click();
  await select('Print all');
  await expect(confirm).toBeDisabled();
  await expect(dialog.getByRole('alert')).toHaveText('Slice this plate before printing.');
  await dialog.getByText('Close').click();
  ready = true;
  await group.getByRole('button', { name: 'Print all', exact: true }).click();
  await expect(confirm).toBeEnabled();
  await page.screenshot({ path: 'test-results/print-all.png' });
  await confirm.click();
  await expect(dialog.getByRole('status')).toHaveText('Batch queued for printing.');
  expect(submissions).toEqual([
    expect.objectContaining({ plate: 0, items: [first] }),
    expect.objectContaining({ plate: null, items: [first, second] }),
  ]);
});

test('exports the current slice as a 3MF and reports a stale slice', async ({ page }) => {
  const server = await fakeServer(page);
  server.project.objects.push(object('cube.stl', 125, 125, 0));
  server.finishSlice();
  let stale = false;
  let polls = 0;
  await page.route('**/api/v1/projects/1/plates/1/sliced/cube-slice', (route) => {
    if (stale)
      return route.fulfill({
        status: 409,
        json: { error: 'slice_changed', message: 'Slice the plate again before exporting.' },
      });
    if (route.request().method() === 'POST') return route.fulfill({ status: 202, json: { job: '88' } });
    return route.fulfill({
      body: 'PK',
      contentType: 'model/3mf',
      headers: { 'Content-Disposition': 'attachment; filename="cube_plate_1.gcode.3mf"' },
    });
  });
  await page.route('**/api/v1/jobs/88', (route) =>
    route.fulfill({
      json: {
        id: '88',
        state: ++polls === 1 ? 'running' : 'done',
        result: { name: 'cube_plate_1.gcode.3mf' },
      },
    }),
  );
  await page.goto('/');
  const group = page.getByRole('group', { name: 'Print plate' });
  await group.getByRole('button', { name: 'Options' }).click();
  await page.screenshot({ path: 'test-results/export-menu.png' });
  await page.getByRole('menuitemradio', { name: 'Export plate sliced file' }).click();
  const button = group.getByRole('button', { name: 'Export plate sliced file' });
  const download = page.waitForEvent('download');
  await button.click();
  await expect(group.getByRole('button', { name: /Exporting sliced file/ })).toBeDisabled();
  expect((await download).suggestedFilename()).toBe('cube_plate_1.gcode.3mf');
  expect(polls).toBe(2);
  stale = true;
  await button.click();
  await expect(page.getByRole('alert')).toContainText('Slice the plate again');
  await page.screenshot({ path: 'test-results/sliced-export.png' });
  await page.getByRole('alert').getByRole('button', { name: 'Close' }).click();
  await expect(page.getByRole('alert')).toHaveCount(0);
});

test('checks simulated AMS mapping without submitting a print', async ({ page }) => {
  const server = await fakeServer(page);
  server.project.objects.push(object('cube.stl', 125, 125, 0));
  server.finishSlice();
  const slots = [
    { slot: 0, type: 'PLA', color: '#26A69A', remaining: 73 },
    { slot: 1, type: 'PLA', color: '#F2754E', remaining: 42 },
    { slot: 2, type: 'PETG', color: '#353A43' },
  ];
  const materials = [
    { filament: 0, type: 'PLA', color: '#F2754E' },
    { filament: 1, type: 'PLA', color: '#26A69A' },
  ];
  const plan = {
    plate: 0,
    printer: 'Bambu Lab P2S 0.4 nozzle',
    model_id: 'N7',
    queue: 'Workshop',
    revision: 1,
    items: [{ plate: 0, name: 'cube.gcode', time: 120, slice_id: 'first', materials }],
  };
  const calls: unknown[] = [];
  let queued = false;
  await page.route('**/api/v1/bambu/devices', (route) =>
    route.fulfill({
      json: [
        {
          id: 'replay',
          model_id: 'N7',
          simulated: true,
          state: { slots },
          print_options: {
            bed_leveling: ['off', 'on', 'auto'],
            flow_calibration: ['off', 'on', 'auto'],
            timelapse: true,
          },
        },
      ],
    }),
  );
  await page.route('**/api/v1/projects/1/print-plan', (route) => route.fulfill({ json: plan }));
  await page.route('**/api/v1/projects/1/print', (route) => {
    queued = true;
    return route.abort();
  });
  await page.route('**/api/v1/projects/1/bambu/check', (route) => {
    calls.push(route.request().postDataJSON());
    return route.fulfill({ json: { simulated: true, plates: [{ plate: 0, ams_mapping: [0, 1] }] } });
  });
  await page.goto('/');
  const group = page.getByRole('group', { name: 'Print plate' });
  await group.getByRole('button', { name: 'Options' }).click();
  await page.getByRole('menuitemradio', { name: 'Print plate', exact: true }).click();
  await group.getByRole('button', { name: 'Print plate', exact: true }).click();
  const dialog = page.getByRole('dialog');
  const first = dialog.getByRole('combobox', { name: 'Filament 1' });
  const second = dialog.getByRole('combobox', { name: 'Filament 2' });
  const check = dialog.getByRole('button', { name: 'Check mapping' });
  await expect(first).toHaveValue('1');
  await expect(second).toHaveValue('0');
  await expect(first.getByRole('option', { name: /PETG/ })).toHaveJSProperty('disabled', true);
  await expect(dialog.getByText('Queue print')).toHaveCount(0);
  await first.selectOption('0');
  await expect(check).toBeDisabled();
  await second.selectOption('1');
  await expect(dialog.getByText(/loaded color differs/)).toHaveCount(2);
  const option = (name: string, mode: string) =>
    dialog.getByRole('group', { name }).getByRole('button', { name: mode, exact: true });
  await expect(option('Auto Bed Leveling', 'Auto')).toHaveAttribute('aria-pressed', 'true');
  await option('Flow Dynamics Calibration', 'On').click();
  await option('Timelapse', 'On').click();
  await check.click();
  await expect(dialog.getByRole('status')).toContainText('Mapping verified in simulation');
  expect(calls).toEqual([
    {
      plan,
      device: 'replay',
      slots,
      mapping: { 0: 0, 1: 1 },
      options: {
        bed_leveling: 'auto',
        flow_calibration: 'on',
        timelapse: true,
      },
    },
  ]);
  await page.screenshot({ path: 'test-results/ams.png' });
  await option('Auto Bed Leveling', 'Off').click();
  await expect(dialog.getByRole('status')).toHaveCount(0);
  await check.click();
  await expect(dialog.getByRole('status')).toBeVisible();
  slots.splice(0, 1);
  await server.emit({ seq: 1, type: 'bambu.status', data: { patch: { slots } } });
  await expect(dialog.getByRole('status')).toHaveCount(0);
  await expect(check).toBeDisabled();
  await dialog.getByLabel('Destination').selectOption('queue');
  await expect(dialog.getByText('Queue print')).toBeVisible();
  expect(queued).toBe(false);
});

test('sends a single plate to printer storage without queueing a print', async ({ page }) => {
  const server = await fakeServer(page);
  server.project.objects.push(object('cube.stl', 125, 125, 0));
  server.finishSlice();
  const plan = {
    plate: 0,
    printer: 'Bambu Lab P2S 0.4 nozzle',
    model_id: 'N7',
    queue: 'Workshop',
    revision: 1,
    storage: 'Studio P2S',
    items: [{ plate: 0, name: 'cube.gcode', time: 120, slice_id: 'first' }],
  };
  let queued = false;
  let done = false;
  const calls: unknown[] = [];
  await page.route('**/api/v1/bambu/devices', (route) => route.fulfill({ json: [] }));
  await page.route('**/api/v1/projects/1/print-plan', (route) => route.fulfill({ json: plan }));
  await page.route('**/api/v1/projects/1/print', (route) => {
    queued = true;
    return route.abort();
  });
  await page.route('**/api/v1/projects/1/bambu/upload', (route) => {
    calls.push(route.request().postDataJSON());
    return route.fulfill({ status: 202, json: { job: '99' } });
  });
  await page.route('**/api/v1/jobs/99', (route) =>
    route.fulfill({
      json: done
        ? { state: 'done', result: { name: 'plate_1.gcode.3mf' } }
        : { state: 'running', percent: 67 },
    }),
  );
  await page.goto('/');
  const group = page.getByRole('group', { name: 'Print plate' });
  await group.getByRole('button', { name: 'Options' }).click();
  await page.getByRole('menuitemradio', { name: 'Print plate', exact: true }).click();
  await group.getByRole('button', { name: 'Print plate', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByLabel('Destination')).toHaveValue('storage');
  await expect(dialog.getByText('Queue print')).toHaveCount(0);
  await expect(dialog.getByText(/Printing will not start/)).toBeVisible();
  expect(calls).toEqual([]);
  await dialog.getByRole('button', { name: 'Send to printer' }).click();
  await expect(dialog.getByRole('status')).toContainText('67%');
  await expect(dialog.getByText('Cancel upload')).toBeVisible();
  await page.screenshot({ path: 'test-results/storage.png' });
  done = true;
  await expect(dialog.getByRole('status')).toContainText('plate_1.gcode.3mf');
  expect(calls).toEqual([plan]);
  expect(queued).toBe(false);
  await expect(page).toHaveURL(/\/device$/);
  await expect(dialog).toHaveCount(0);
});

test('monitors printer reports and clears old fields when a simulation restarts', async ({ page }) => {
  const server = await fakeServer(page);
  const device = {
    id: 'replay',
    model_id: 'N7',
    name: 'Bambu Lab P2S',
    revision: 1,
    simulated: true,
    state: {
      gcode_state: 'RUNNING',
      layer_num: 2,
      total_layer_num: 3,
      slots: [{ slot: 4, type: 'PLA', remaining: 0 }],
    },
  };
  await page.route('**/api/v1/bambu/devices', (route) => route.fulfill({ json: [device] }));
  await page.route('**/api/v1/bambu/models/N7/image', (route) => route.fulfill({ status: 404 }));
  await page.route('**/api/v1/bambu/storage', (route) => route.fulfill({ json: {} }));
  await page.route('**/api/v1/bambu/plugin', (route) =>
    route.fulfill({ json: [{ series: '01.10.01', latest: false, files: [] }] }),
  );
  await page.goto('/device');
  const main = page.getByRole('main');
  await expect(main.getByText('AMS 2')).toBeVisible();
  await expect(main.getByText('0%', { exact: true })).toBeVisible();
  await expect(main.getByRole('button', { name: 'Pause' })).toBeVisible();
  await server.emit({
    type: 'bambu.status',
    seq: 1,
    data: {
      id: 'replay',
      revision: 2,
      patch: {
        gcode_state: 'FAILED',
        hms: [{ message: 'Test warning', code: '0500030000010004', level: 1 }],
      },
    },
  });
  await expect(main.getByRole('alert')).toContainText('Test warning');
  await expect(main.getByText('AMS 2')).toBeVisible();
  await server.emit({
    type: 'bambu.status',
    seq: 2,
    data: { id: 'replay', revision: 3, replace: true, patch: { gcode_state: 'IDLE' } },
  });
  await expect(main.getByRole('heading', { name: 'Idle' })).toBeVisible();
  await expect(main.getByRole('alert')).toHaveCount(0);
  await expect(main.getByText('AMS 2')).toHaveCount(0);
});

test('keeps LAN status read-only and removes stale readings on disconnect', async ({ page }) => {
  const server = await fakeServer(page);
  const device = {
    id: 'lan',
    model_id: 'N7',
    name: 'Studio P2S',
    revision: 1,
    simulated: false,
    state: {
      connection: 'online',
      firmware: '01.02.03.04',
      gcode_state: 'RUNNING',
      percent: 42,
      nozzle_temper: 206,
    },
  };
  await page.route('**/api/v1/bambu/devices', (route) => route.fulfill({ json: [device] }));
  await page.route('**/api/v1/bambu/storage', (route) => route.fulfill({ json: {} }));
  await page.route('**/api/v1/bambu/plugin', (route) => route.fulfill({ json: [] }));
  await page.route('**/api/v1/bambu/models/N7/image', (route) => route.fulfill({ status: 404 }));
  await page.goto('/device');
  const main = page.getByRole('main');
  await expect(main.getByText('LAN · Read only')).toBeVisible();
  await expect(main.getByText(/01.02.03.04/)).toBeVisible();
  await expect(main.getByText('42%')).toBeVisible();
  await expect(main.getByRole('button', { name: /^(Pause|Stop|Restart simulation)$/ })).toHaveCount(0);
  await server.emit({
    type: 'bambu.status',
    seq: 1,
    data: { id: 'lan', revision: 2, replace: true, patch: { connection: 'offline' } },
  });
  await expect(main.getByRole('alert')).toContainText('Retrying automatically');
  await expect(main.getByText('42%')).toHaveCount(0);
  await server.emit({
    type: 'bambu.status',
    seq: 2,
    data: { id: 'lan', revision: 3, replace: true, patch: { connection: 'refused' } },
  });
  await expect(main.getByRole('alert')).toContainText('refused LAN access');
});

test('browses and filters printer storage only on request', async ({ page }) => {
  await fakeServer(page);
  await page.route('**/api/v1/bambu/devices', (route) => route.fulfill({ json: [] }));
  await page.route('**/api/v1/bambu/plugin', (route) => route.fulfill({ json: [] }));
  await page.route('**/api/v1/bambu/storage', (route) =>
    route.fulfill({ json: { name: 'Studio P2S', model_id: 'N7' } }),
  );
  const reads: string[] = [];
  await page.route('**/api/v1/bambu/storage/*', (route) => {
    reads.push(route.request().url().split('/').pop()!);
    return route.fulfill({ status: 202, json: { job: 'storage-' + reads.length } });
  });
  await page.route('**/api/v1/jobs/storage-*', (route) =>
    route.fulfill({
      json: {
        state: 'done',
        result: { files: reads.at(-1) === 'prints' ? ['Housing.gcode.3mf', 'Base.gcode'] : ['daylight.mp4'] },
      },
    }),
  );
  await page.goto('/device');
  const main = page.getByRole('main');
  await main.getByRole('button', { name: 'Storage', exact: true }).click();
  await expect(main.getByText('Printer storage · Studio P2S')).toBeVisible();
  expect(reads).toEqual([]);
  await main.getByRole('button', { name: 'Print files' }).click();
  await expect(main.getByText('Housing.gcode.3mf')).toBeVisible();
  await main.getByRole('searchbox').fill('BASE');
  await expect(main.getByText('Housing.gcode.3mf')).toHaveCount(0);
  await expect(main.getByText('Base.gcode')).toBeVisible();
  await main.getByRole('button', { name: 'Timelapses' }).click();
  await expect(main.getByText('daylight.mp4')).toBeVisible();
  await main.getByRole('button', { name: 'Refresh' }).click();
  await expect(main.getByText('daylight.mp4')).toBeVisible();
  expect(reads).toEqual(['prints', 'timelapse', 'timelapse']);
});

test('checks LAN spools without printing and invalidates the result on a nozzle change', async ({ page }) => {
  const server = await fakeServer(page);
  server.project.objects.push(object('cube.stl', 125, 125, 0));
  server.finishSlice();
  const slots = [
    { slot: 0, type: 'PETG', color: '#FFFFFF' },
    { slot: 3, type: 'PLA', color: '#FFFFFF', remaining: 0 },
  ];
  const device = {
    id: 'lan',
    model_id: 'N7',
    name: 'Studio P2S',
    revision: 1,
    simulated: false,
    state: { slots, connection: 'online', nozzle_diameter: 0.4 },
  };
  const plan = {
    plate: 0,
    model_id: 'N7',
    printer: 'Bambu Lab P2S',
    queue: 'Workshop',
    storage: 'Studio P2S',
    revision: 1,
    items: [
      {
        plate: 0,
        slice_id: 'current',
        name: 'Cube',
        time: 120,
        nozzle_diameters: [0.4],
        materials: [{ filament: 0, type: 'PLA', color: '#FFFFFF' }],
      },
    ],
  };
  await page.route('**/api/v1/bambu/devices', (route) => route.fulfill({ json: [device] }));
  await page.route('**/api/v1/projects/1/print-plan', (route) => route.fulfill({ json: plan }));
  await page.route('**/api/v1/projects/1/bambu/check', (route) => {
    expect(route.request().postDataJSON().mapping).toEqual({ 0: 3 });
    return route.fulfill({ json: { simulated: false, plates: [{ plate: 0, ams_mapping: [3] }] } });
  });
  await page.goto('/');
  const group = page.getByRole('group', { name: 'Print plate' });
  await group.getByRole('button', { name: 'Options' }).click();
  await page.getByRole('menuitemradio', { name: 'Print plate', exact: true }).click();
  await group.getByRole('button', { name: 'Print plate', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('button', { name: /^(Send to printer|Queue print)$/ })).toHaveCount(0);
  const picker = dialog.getByRole('combobox', { name: 'Filament 1' });
  await expect(picker).toHaveValue('3');
  await expect(picker.locator('option[value="0"]')).toHaveJSProperty('disabled', true);
  await expect(picker.locator('option[value="3"]')).toHaveJSProperty('disabled', false);
  await picker.selectOption('');
  await picker.selectOption('3');
  await expect(dialog.getByText(/AMS estimates 0%/)).toBeVisible();
  await page.screenshot({ path: 'test-results/ams-zero.png' });
  await dialog.getByRole('button', { name: 'Check mapping' }).click();
  await expect(dialog.getByRole('status')).toContainText('Mapping matches the reported AMS slots');
  await server.emit({
    type: 'bambu.status',
    seq: 1,
    data: { id: 'lan', revision: 2, patch: { nozzle_diameter: 0.6 } },
  });
  await expect(dialog.getByRole('alert')).toContainText('Nozzle diameter differs');
  await expect(dialog.getByRole('status')).toHaveCount(0);
  await server.emit({
    type: 'bambu.status',
    seq: 2,
    data: { id: 'lan', revision: 3, replace: true, patch: { connection: 'offline' } },
  });
  await expect(dialog.getByRole('alert')).toContainText('Wait for a current printer report');
});

test('advanced editing previews a fill locally and submits the two cube triangles together', async ({
  page,
}) => {
  const server = await fakeServer(page);
  server.project.objects.push(object('cube.stl', 125, 125, 0));
  await page.goto('/');
  const open = page.getByRole('button', { name: 'Support painting', exact: true });
  await expect(open).toBeDisabled();
  await openMenuOnCube(page);
  await page.keyboard.press('Escape');
  const plate = page.locator('.plate-canvas');
  const original = await plate.elementHandle();
  await page.getByRole('button', { name: 'Measure', exact: true }).click();
  await expect(page.getByText('20.00 × 20.00 × 20.00')).toBeVisible();
  await open.click();
  const panel = page.getByRole('region', { name: 'Support painting' });
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.locator('.plate-area canvas')).toHaveCount(1);
  expect(await plate.evaluate((el, node) => el === node, original)).toBe(true);
  await panel.getByRole('combobox', { name: 'Tool' }).selectOption('1');
  await plate.click();
  await expect(panel.getByText('2 edited triangles')).toBeVisible();
  expect(server.ops).toHaveLength(0);
  await panel.getByRole('button', { name: 'Apply' }).click();
  await expect(panel).toBeHidden();
  expect(server.ops).toEqual([
    {
      op: 'object.edit',
      revision: 1,
      action: 'paint',
      channel: 'support',
      object: 0,
      volume: 0,
      faces: expect.arrayContaining([
        [expect.any(Number), 1],
        [expect.any(Number), 1],
      ]),
    },
  ]);
});

test('calibration creates a separate plate with the chosen tower settings', async ({ page }) => {
  const server = await fakeServer(page);
  await page.goto('/');
  await page
    .getByRole('toolbar', { name: 'Plate', exact: true })
    .getByRole('button', { name: 'Calibration' })
    .click();
  const dialog = page.getByRole('dialog', { name: 'Calibration' });
  await dialog.getByRole('combobox').selectOption('volumetric');
  await expect(dialog.getByRole('spinbutton', { name: /Step/ })).toHaveValue('0.5');
  await dialog.getByRole('combobox').selectOption('vfa');
  await dialog.getByRole('spinbutton', { name: /End/ }).fill('40');
  await expect(dialog.getByRole('button', { name: 'Create plate' })).toBeDisabled();
  await dialog.getByRole('combobox').selectOption('temperature');
  await dialog.getByRole('spinbutton', { name: /Start/ }).fill('220');
  await dialog.getByRole('button', { name: 'Create plate' }).click();
  await expect
    .poll(() => server.ops)
    .toEqual([{ op: 'plate.calibrate', kind: 'temperature', start: 220, end: 190, step: 5 }]);
});

test('plate editing switches tools in place and Escape restores the selection', async ({ page }) => {
  const server = await fakeServer(page);
  server.project.objects.push(object('cube.stl', 125, 125, 0));
  await page.goto('/');
  await openMenuOnCube(page);
  await page.keyboard.press('Escape');
  const button = (name: string) => page.getByRole('button', { name, exact: true });
  const panel = page.locator('.edit-panel');
  await page.keyboard.press('p');
  await expect(panel).toHaveAccessibleName('Seam painting');
  await page.keyboard.press('p');
  await expect(panel).toHaveCount(0);
  for (const name of [
    'Seam painting',
    'Fuzzy skin painting',
    'Color painting',
    'Text / SVG emboss',
    'Brim ears',
    'Mesh operations',
    'Variable layer height',
    'Cut',
  ]) {
    await button(name).click();
    await expect(panel).toHaveAccessibleName(name);
    await expect(button(name)).toHaveAttribute('aria-pressed', 'true');
  }
  const height = panel.getByRole('spinbutton', { name: 'Cut height (mm)' });
  await expect(panel.getByText('12 triangles')).toBeVisible();
  const bounds = (await page.locator('.plate-canvas').boundingBox())!;
  const x = bounds.x + bounds.width / 2,
    y = bounds.y + bounds.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x, y - 4, { steps: 2 });
  await page.mouse.up();
  await expect(height).not.toHaveValue('10');
  await panel.getByLabel('Tilt (°)').fill('35');
  await panel.getByLabel('Azimuth (°)').fill('20');
  await expect(height).not.toHaveValue('10');
  await page.screenshot({ path: 'test-results/angled.png' });
  await height.fill('8');
  await page.keyboard.press('Escape');
  await expect(panel).toBeHidden();
  await expect(page.locator('.plate-view')).toHaveAttribute('data-selected', '0');
  expect(server.ops).toHaveLength(0);
  await button('Cut').click();
  await panel.getByRole('button', { name: 'Raise cut plane by 0.1 mm' }).click();
  await expect(height).toHaveValue('10.1');
  await panel.getByRole('button', { name: 'Lower cut plane by 0.1 mm' }).click();
  await expect(height).toHaveValue('10');
  await panel.getByRole('button', { name: 'Perform cut' }).click();
  await expect
    .poll(() => server.ops)
    .toEqual([
      {
        op: 'object.edit',
        object: 0,
        volume: 0,
        revision: 1,
        action: 'cut',
        axis: 2,
        height: 10,
        pins: [],
        keep: 'both',
        orientation: 'auto',
        clearance: 0.15,
        recess: 0.2,
        square: false,
      },
    ]);
});

test('view cube, camera presets and orthographic picking share the plate', async ({ page }) => {
  const server = await fakeServer(page);
  server.project.objects.push(object('cube.stl', 125, 125, 0));
  await page.goto('/');
  const plate = page.getByRole('img', { name: /250 × 250 × 250 mm/ });
  await expect(plate).toHaveAttribute('data-objects', '1');
  const projection = page.getByRole('button', { name: 'Orthographic' });
  await page.locator('.view-cube button', { hasText: 'Top' }).click();
  await projection.click();
  await expect(projection).toHaveAttribute('aria-pressed', 'true');
  await openMenuOnCube(page);
  await page.keyboard.press('Escape');
  await page.getByLabel('Camera view', { exact: true }).selectOption('front');
  await page.keyboard.press('Control+0');
  await projection.click();
  await expect(projection).toHaveAttribute('aria-pressed', 'false');
  await page.locator('.job-notifications summary').click();
  await expect(page.getByText('No notifications')).toBeVisible();
});

test('Save Project uploads the rendered plate before downloading editable 3MF', async ({ page }) => {
  const server = await fakeServer(page);
  server.project.objects.push(object('cube.stl', 125, 125, 0));
  let rendered = false;
  await page.route('**/api/v1/projects/1/plates/1/thumbnail/1', (route) => {
    const pixels = route.request().postDataBuffer()!;
    rendered = pixels.length === 512 * 512 * 4 && pixels.some((byte, i) => i % 4 === 3 && byte === 255);
    return route.fulfill({ json: {} });
  });
  await page.route('**/api/v1/projects/1/project.3mf', (route) =>
    route.fulfill({ body: '3mf', contentType: 'model/3mf' }),
  );
  await page.goto('/');
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Save Project', exact: true }).click();
  expect((await download).suggestedFilename()).toMatch(/\.3mf$/);
  expect(rendered).toBe(true);
});

test.describe('Phone workspace', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 });

  test('model link dialog keeps the phone page at normal scale during a pinch', async ({ page }) => {
    await fakeServer(page);
    await page.goto('/project');
    await page.getByRole('button', { name: 'Import from link' }).click();
    const field = page.getByRole('dialog', { name: 'Import from link' }).getByRole('textbox');
    await expect(field).toBeVisible();
    await field.tap();
    await expect(field).toHaveCSS('font-size', '16px');
    const touch = await page.context().newCDPSession(page);
    await touch.send('Input.synthesizePinchGesture', {
      x: 190,
      y: 350,
      scaleFactor: 2,
      gestureSourceType: 'touch',
    });
    expect(await page.evaluate(() => window.visualViewport?.scale)).toBe(1);
  });

  test('labels the tools, moves history onto the plate and puts settings above the tabs', async ({
    page,
  }) => {
    const { project } = await fakeServer(page);
    project.undo = 'Move';
    await page.goto('/prepare');
    const header = page.getByRole('banner');
    const plate = page.locator('.plate-area');
    await expect(page.getByRole('contentinfo')).toHaveCount(0);
    await expect(page.getByRole('switch')).toHaveCount(0);
    await expect(header.getByRole('link')).toHaveCount(5);
    await expect(header.locator('button')).toHaveCount(0);
    expect((await header.boundingBox())!.y).toBeGreaterThan(780);
    const actions = page.locator('.plate-actions');
    const slice = actions.getByRole('button', { name: 'Slice' });
    await expect(slice.locator('svg')).toHaveCount(1);
    await expect(actions.getByRole('button', { name: 'Export' }).locator('svg')).toHaveCount(1);
    await expect(actions.getByRole('button')).toHaveText(['', '']);
    await expect(page.locator('.canvas-toolbar')).toBeVisible();
    expect((await page.locator('.canvas-toolbar').boundingBox())!.y).toBe(0);
    const tools = page.locator('.canvas-tool');
    const captions = await tools.locator('.mobile-caption').allTextContents();
    expect(captions).toHaveLength(await tools.count());
    expect(captions).toEqual(
      expect.arrayContaining(['Save', 'Add plate', 'Orient', 'Arrange', 'Cut', 'Delete']),
    );
    expect(captions.every((caption) => caption.trim())).toBe(true);
    await expect(tools.getByText('Arrange', { exact: true })).toBeInViewport({ ratio: 1 });
    const orca = page.getByRole('button', { name: 'OrcaSlicer' });
    expect((await orca.boundingBox())!.y).toBeLessThan(8);
    await slice.tap();
    const sheet = page.getByRole('dialog', { name: 'Slice' });
    await expect(sheet).toBeInViewport({ ratio: 1 });
    await page.keyboard.press('Escape');
    await expect(sheet).toBeHidden();
    await expect(plate.getByRole('button', { name: 'Undo' })).toBeEnabled();
    await plate.getByRole('button', { name: 'Undo' }).tap();
    await expect(plate.getByRole('button', { name: 'Redo' })).toBeEnabled();
    await plate.getByRole('button', { name: 'Redo' }).tap();
    await orca.tap();
    const menu = page.getByRole('dialog', { name: 'OrcaSlicer' });
    await menu.getByRole('switch').tap();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');
    await menu.locator('summary').tap();
    await expect(menu.getByText('No notifications')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(menu).toBeHidden();
    for (const [width, height] of [
      [320, 568],
      [844, 390],
      [768, 1024],
    ] as const) {
      await page.setViewportSize({ width, height });
      if (width === 320) {
        await expect(tools.getByText('Orient', { exact: true })).toBeInViewport({ ratio: 1 });
      }
      for (const control of ['.topbar-logo', '.topbar-undo-redo', '.plate-actions', '.settings-grip']) {
        await expect(page.locator(control)).toBeInViewport({ ratio: 1 });
      }
      const tabs = (await header.boundingBox())!;
      expect(tabs.y + tabs.height).toBeCloseTo(height);
      const pan = (await page.getByRole('button', { name: 'Pan camera' }).boundingBox())!;
      const icons = (await actions.boundingBox())!;
      expect(icons.y).toBeCloseTo(pan.y);
      expect(icons.x + icons.width).toBeLessThan(pan.x);
      expect(icons.x).toBeGreaterThan((await page.locator('.plate-view').boundingBox())!.x);
      const history = (await plate.locator('.topbar-undo-redo').boundingBox())!;
      expect(history.x + history.width).toBeLessThan(icons.x);
      expect(history.y).toBeCloseTo(pan.y);
      const grip = (await page.locator('.settings-grip').boundingBox())!;
      expect(grip.y + grip.height).toBeCloseTo(tabs.y);
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    }
    await page.getByRole('button', { name: 'Delete the selected object' }).scrollIntoViewIfNeeded();
    await expect(orca).toBeInViewport({ ratio: 1 });
  });

  test('pulls settings up and down without dragging the plate or toggling twice', async ({ page }) => {
    const server = await fakeServer(page);
    await fakeSettings(page, fakeConfigs());
    await page.goto('/prepare');
    const grip = page.getByRole('button', { name: 'Settings', exact: true });
    const slider = page.getByRole('slider', { name: 'Layer height slider', exact: true });
    const touch = await page.context().newCDPSession(page);
    const drag = async (dy: number, cancel = false) => {
      await grip.tap({ trial: true });
      const box = (await grip.boundingBox())!;
      const x = box.x + box.width / 2;
      const y = box.y + box.height / 2;
      await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
      for (let step = 1; step <= 5; step++) {
        await touch.send('Input.dispatchTouchEvent', {
          type: 'touchMove',
          touchPoints: [{ x, y: y + (dy * step) / 5 }],
        });
      }
      await expect.poll(async () => (await grip.boundingBox())!.y).toBeCloseTo(box.y + dy, 0);
      await touch.send('Input.dispatchTouchEvent', {
        type: cancel ? 'touchCancel' : 'touchEnd',
        touchPoints: [],
      });
    };
    await expect(grip).toBeVisible();
    await drag(-100, true);
    await expect(grip).toHaveAttribute('aria-expanded', 'false');
    await grip.tap();
    await expect(slider).toBeInViewport();
    await page.keyboard.press('Escape');
    await expect(slider).toBeHidden();
    await drag(-124);
    await expect(grip).toHaveAttribute('aria-expanded', 'true');
    await expect(slider).toBeInViewport();
    await page.getByRole('searchbox').fill('Layer height');
    await drag(114);
    await expect(grip).toHaveAttribute('aria-expanded', 'false');
    await expect(slider).toBeHidden();
    await page.getByRole('button', { name: 'Slice', exact: true }).tap();
    await expect(page.getByRole('dialog', { name: 'Slice' })).toBeVisible();
    await page.keyboard.press('Escape');
    await grip.press('Enter');
    await expect(page.getByRole('searchbox')).toHaveValue('Layer height');
    await page.locator('.sheet-done').tap();
    await expect(slider).toBeHidden();
    expect(server.ops).toHaveLength(0);
  });

  test('uses the live project and preset APIs from a narrow screen', async ({ page }) => {
    const server = await fakeServer(page);
    const configs = fakeConfigs();
    await fakeSettings(page, configs);
    await page.goto('/prepare');
    const button = (name: string) => page.getByRole('button', { name, exact: true });
    const chooser = page.waitForEvent('filechooser');
    await button('Add').tap();
    await (await chooser).setFiles({ name: 'cube.stl', mimeType: 'model/stl', buffer: Buffer.from('solid') });
    await expect(button('Slice')).toBeEnabled();
    await button('Settings').tap();
    const height = page.getByRole('slider', { name: 'Layer height slider', exact: true });
    await expect(height).toHaveAttribute('max', '0.4');
    await height.press('ArrowRight');
    await expect.poll(() => configs.print.values.layer_height).toBe('0.205');
    await page.getByRole('tab', { name: 'Strength' }).tap();
    const pattern = page.getByRole('combobox', { name: 'Sparse infill pattern' });
    await pattern.tap();
    const patterns = page.getByRole('listbox', { name: 'Sparse infill pattern' });
    await expect(patterns).toBeInViewport({ ratio: 0.99 });
    await pattern.press('Escape');
    await expect(patterns).toBeHidden();
    await expect(pattern).toBeVisible();
    await pattern.tap();
    await patterns.getByRole('option', { name: 'Rectilinear', exact: true }).tap();
    await expect.poll(() => configs.print.values.sparse_infill_pattern).toBe('rectilinear');
    await expect(pattern).toHaveText('Rectilinear');
    const infill = page.getByRole('slider', { name: /infill density slider/i });
    await infill.press('End');
    await expect.poll(() => configs.print.values.sparse_infill_density).toBe('100%');
    const exact = page.getByRole('textbox', { name: /infill density/i });
    await exact.fill('65%');
    await exact.blur();
    await expect.poll(() => configs.print.values.sparse_infill_density).toBe('65%');
    await page.locator('.sheet-done').tap();
    for (const width of [320, 390, 430]) {
      await page.setViewportSize({ width, height: 720 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
      await expect(button('Slice')).toBeInViewport({ ratio: 1 });
      await expect(button('Export')).toBeInViewport({ ratio: 1 });
    }
    await button('Slice').tap();
    await button('Slice all').tap();
    await expect.poll(() => server.sliceRequests()).toBe(1);
    await expect(page.locator('.preview-area')).toBeVisible();
    await button('Export').tap();
    await expect(page.getByRole('button', { name: 'Print plate', exact: true })).toBeInViewport({
      ratio: 1,
    });
  });

  test('pinching a grabber cancels the draft, then a one-finger turn commits a snapped transform', async ({
    page,
  }) => {
    const server = await fakeServer(page);
    server.project.objects.push(object('cube.stl', 125, 125, 0));
    await page.goto('/prepare');
    const plate = page.locator('.plate-view');
    await expect(plate).toHaveAttribute('data-objects', '1');
    await expect
      .poll(async () => {
        if (!(await plate.getAttribute('data-selected'))) await plate.tap();
        return plate.getAttribute('data-selected');
      })
      .toBe('0');
    await page.getByRole('button', { name: /^Rotate \[/ }).tap();
    await page.getByRole('button', { name: '90°', exact: true }).tap();
    const points = () =>
      plate.evaluate((el) => {
        const scene = el as HTMLElement & { gizmoAt(): number[]; rotateGrabber(axis: number): number[] };
        const { x, y } = el.getBoundingClientRect();
        const at = (p: number[]) => ({ x: x + p[0]!, y: y + p[1]!, id: 1 });
        return { center: at(scene.gizmoAt()), handle: at(scene.rotateGrabber(2)) };
      });
    const touch = await page.context().newCDPSession(page);
    const send = (
      type: 'touchStart' | 'touchMove' | 'touchEnd',
      ...touchPoints: { x: number; y: number; id: number }[]
    ) => touch.send('Input.dispatchTouchEvent', { type, touchPoints });
    const { center, handle } = await points();
    const moved = { ...handle, y: handle.y - 44 };
    await send('touchStart', handle);
    await send('touchMove', moved);
    await send('touchStart', moved, { ...center, id: 2 });
    await send('touchMove', { ...moved, x: moved.x - 24 }, { ...center, x: center.x - 52, id: 2 });
    await send('touchEnd');
    await expect.poll(async () => (await points()).center.x).toBeLessThan(center.x - 15);
    expect(server.ops).toHaveLength(0);
    await page.getByRole('button', { name: 'Reset view' }).tap();
    await expect.poll(async () => (await points()).center.x).toBeCloseTo(center.x);
    await send('touchStart', handle);
    await send('touchMove', { ...center, x: center.x + 16, y: center.y - 55 });
    await send('touchEnd');
    await expect.poll(() => server.ops).toHaveLength(1);
    expect(server.ops[0]).toMatchObject({ op: 'instances.transform', kind: 'rotate' });
    const matrix = (server.ops[0] as { instances: { matrix: number[] }[] }).instances[0]!.matrix;
    expect(matrix[0]).toBeCloseTo(0);
    expect(Math.abs(matrix[1]!)).toBeCloseTo(1);
  });
  test('keeps touch editing across rotation and uses the active printer limits', async ({ page }) => {
    const server = await fakeServer(page);
    server.project.objects.push(object('cube.stl', 125, 125, 0));
    const configs = fakeConfigs();
    Object.assign(configs.printer.values, { min_layer_height: '0.08', max_layer_height: '0.28' });
    await fakeSettings(page, configs);
    await page.goto('/prepare');
    const plate = page.locator('.plate-view');
    await expect(plate).toHaveAttribute('data-objects', '1');
    await expect
      .poll(async () => {
        if (!(await plate.getAttribute('data-selected'))) await plate.tap();
        return plate.getAttribute('data-selected');
      })
      .toBe('0');
    await page.getByRole('button', { name: /^Rotate \[/ }).tap();
    const snap = page.getByRole('button', { name: '30°', exact: true });
    await snap.tap();
    for (const [width, height] of [
      [568, 320],
      [844, 390],
      [1024, 768],
      [768, 1024],
      [390, 844],
    ] as const) {
      await page.setViewportSize({ width, height });
      await expect(snap).toHaveAttribute('aria-pressed', 'true');
      await expect(snap).toBeInViewport({ ratio: 1 });
      await expect(page.getByRole('button', { name: 'Reset view' })).toBeInViewport({ ratio: 1 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
      if (width > height) {
        const panel = (await page.locator('.manipulation-panel').boundingBox())!;
        const box = (await plate.boundingBox())!;
        expect(box.x + box.width).toBeLessThanOrEqual(panel.x + 1);
        // The camera buttons and the numeric sheet must leave every grabber reachable.
        await expect
          .poll(() =>
            plate.evaluate((el) => {
              const { x, y } = el.getBoundingClientRect();
              const scene = el as HTMLElement & { rotateGrabber(axis: number): number[] };
              return [0, 1, 2].every((axis) => {
                const [dx, dy] = scene.rotateGrabber(axis);
                return document.elementFromPoint(x + dx!, y + dy!)?.matches('canvas');
              });
            }),
          )
          .toBe(true);
      }
    }
    await page.setViewportSize({ width: 1024, height: 768 });
    await page.getByRole('button', { name: 'Settings', exact: true }).tap();
    const nav = page.locator('.sheet-pages');
    const slider = page.getByRole('slider', { name: 'Layer height slider', exact: true });
    await expect(slider).toHaveAttribute('min', '0.08');
    await expect(slider).toHaveAttribute('max', '0.28');
    await page.getByRole('searchbox').fill('Layer height');
    for (const name of ['Printer', 'Filament', 'Process']) await nav.getByRole('button', { name }).tap();
    await expect(page.getByRole('searchbox')).toHaveValue('Layer height');
    await slider.press('End');
    await expect.poll(() => configs.print.values.layer_height).toBe('0.28');
    await page.getByRole('button', { name: 'Slice', exact: true }).tap();
    await page.getByRole('button', { name: 'Slice plate', exact: true }).tap();
    await expect(page.locator('.sidebar')).toBeHidden();
    await expect.poll(() => server.sliceRequests()).toBe(1);
    server.finishSlice();
    await server.emit({ seq: 1, type: 'job.finished', data: job('done', 100, '', { result: RESULT }) });
    await page.getByRole('button', { name: 'Settings', exact: true }).tap();
    await expect(nav.getByRole('button', { name: 'Summary' })).toHaveAttribute('aria-pressed', 'true');
    await expect(page.getByRole('region', { name: 'Sliced Info' })).toContainText('Estimated time');
  });

  test('keeps phone LAN monitoring read-only and shows reported AMS slots', async ({ page }) => {
    await fakeServer(page);
    const device = {
      id: 'lan',
      model_id: 'N7',
      name: 'Studio P2S',
      revision: 1,
      simulated: false,
      state: {
        connection: 'online',
        gcode_state: 'RUNNING',
        percent: 42,
        nozzle_temper: 206,
        slots: [{ slot: 0, type: 'PLA', remaining: 61, color: '#dd5511' }],
      },
    };
    for (const [path, json] of Object.entries({ devices: [device], plugin: [], storage: {} })) {
      await page.route('**/api/v1/bambu/' + path, (route) => route.fulfill({ json }));
    }
    await page.route('**/api/v1/bambu/models/N7/image', (route) => route.fulfill({ status: 404 }));
    await page.goto('/device');
    await expect(page.getByText('LAN · Read only')).toBeVisible();
    await expect(page.getByText('42%')).toBeInViewport();
    await expect(page.getByText('61%')).toBeVisible();
    await expect(page.getByRole('button', { name: /^(Pause|Stop|Restart simulation)$/ })).toHaveCount(0);
    for (const width of [320, 390, 844]) {
      await page.setViewportSize({ width, height: 700 });
      expect(await page.locator('.device-page').evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
    }
  });
});

test('recovery keeps the last good autosave across reload and restores into a new project', async ({
  page,
}) => {
  const { project } = await fakeServer(page);
  const bytes = Buffer.from('PK\x03\x04first');
  let exports = 0;
  await page.route('**/api/v1/projects/1/project.3mf', (route) =>
    route.fulfill({ body: ++exports === 1 ? bytes : Buffer.from('invalid') }),
  );
  await page.goto('/');
  await page.locator('.plate-view').waitFor();
  await dropFiles(page, '.plate-area', [{ name: 'gear.stl', text: 'model' }]);
  await expect(page.locator('.save-status')).toHaveText('Autosaved');
  const copy = { ...project, id: '2', objects: [...project.objects] };
  await dropFiles(page, '.plate-area', [{ name: 'second.stl', text: 'model' }]);
  await expect(page.locator('.save-status')).toHaveText('Save failed');
  await page.setViewportSize({ width: 390, height: 844 });
  const failure = page.getByRole('alert').getByRole('button', { name: 'Save failed' });
  await expect(failure).toBeInViewport({ ratio: 1 });
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.route('**/api/v1/projects', (route) =>
    route.fulfill({ json: route.request().method() === 'POST' ? copy : { projects: [] } }),
  );
  await page.route('**/api/v1/projects/2', (route) => route.fulfill({ json: copy }));
  let received: Buffer | null = null;
  await page.route('**/api/v1/projects/2/import?*', (route) => {
    expect(new URL(route.request().url()).searchParams.get('settings')).toBe('project');
    received = route.request().postDataBuffer();
    return route.fulfill({ json: copy });
  });
  await page.goto('/home');
  await expect(page.getByText('No open projects')).toBeVisible();
  const copyDownload = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download 3MF' }).click();
  expect(await readFile(await (await copyDownload).path())).toEqual(bytes);
  page.once('dialog', (dialog) => dialog.accept());
  await page.getByRole('button', { name: 'Restore', exact: true }).click();
  await expect(page).toHaveURL(/\/prepare$/);
  expect(received).toEqual(bytes);
  await expect(page.locator('.plate-view')).toHaveAttribute('data-objects', '1');
  await page.getByRole('link', { name: 'Home' }).click();
  await page.getByRole('button', { name: /Remove gear/ }).click();
  await page.getByRole('button', { name: 'Delete copy' }).click();
  await expect(page.getByText('No autosaves yet')).toBeVisible();
});

test('phone Home exposes install and opens a fresh project', async ({ page }) => {
  const { project } = await fakeServer(page);
  await page.setViewportSize({ width: 320, height: 640 });
  await page.route('**/api/v1/projects', (route) =>
    route.fulfill({ json: route.request().method() === 'POST' ? project : { projects: [] } }),
  );
  await page.goto('/home');
  await expect(page.getByText('Install OrcaSlicer')).toBeVisible();
  await page.evaluate(() => {
    window.dispatchEvent(
      Object.assign(new Event('beforeinstallprompt'), {
        prompt: async () => window.dispatchEvent(new Event('appinstalled')),
      }),
    );
  });
  await page.getByRole('button', { name: 'Install app' }).click();
  await expect(page.getByText('Install OrcaSlicer')).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(320);
  await page.getByRole('button', { name: 'New project' }).click();
  await expect(page.locator('.plate-view')).toBeVisible();
});

test('binds LAN printers and asks before installing the optional network plugin', async ({ page }) => {
  await fakeServer(page);
  const devices: {
    id: string;
    name: string;
    model_id: string;
    transport: string;
    state: object;
    simulated: boolean;
    revision: number;
  }[] = [];
  let installs = 0;
  await page.route('**/api/v1/bambu/setup', (route) =>
    route.fulfill({ json: { enabled: true, plugin: true, installed: installs > 0 } }),
  );
  await page.route('**/api/v1/bambu/devices', (route) => route.fulfill({ json: devices }));
  await page.route('**/api/v1/bambu/storage', (route) => route.fulfill({ json: {} }));
  await page.route('**/api/v1/bambu/plugin', (route) => route.fulfill({ json: [] }));
  await page.route('**/api/v1/bambu/models/*/image', (route) => route.fulfill({ status: 404 }));
  await page.route('**/api/v1/bambu/install', (route) => {
    expect(route.request().postDataJSON()).toEqual({ consent: true });
    installs++;
    return route.fulfill({ json: true });
  });
  await page.route('**/api/v1/bambu/printers', (route) => {
    const body = route.request().postDataJSON();
    expect(body.access_code).toEqual('testonly');
    expect(body.serial).toEqual('');
    expect(body.transport).toEqual(installs ? 'plugin' : 'direct');
    const id = 'printer-' + devices.length;
    devices.push({
      id,
      name: body.name,
      model_id: 'N7',
      transport: body.transport,
      state: { connection: 'online' },
      simulated: false,
      revision: 1,
    });
    return route.fulfill({ status: 201, json: { id } });
  });
  await page.route('**/api/v1/bambu/printers/printer-1', (route) => {
    expect(route.request().method()).toBe('DELETE');
    devices.pop();
    return route.fulfill({ json: true });
  });
  await page.goto('/device');
  for (const name of ['Studio', 'Workshop']) {
    await page.getByRole('button', { name: 'Add printer' }).click();
    const modal = page.getByRole('dialog');
    await modal.getByLabel('IP address', { exact: true }).fill('192.168.1.20');
    await modal.getByLabel('Access Code', { exact: true }).fill('testonly');
    await modal.getByLabel('Printer name (optional)').fill(name);
    if (name === 'Workshop') {
      await modal.getByLabel('Connection method').selectOption('plugin');
      await modal.getByRole('button', { name: 'Install and connect' }).click();
      expect(installs).toBe(0);
      await modal.getByLabel(/I agree/).check();
    }
    await modal.getByRole('button', { name: /connect/i }).click();
    await expect(page.getByRole('heading', { name, exact: true })).toBeVisible();
  }
  expect(installs).toBe(1);
  page.once('dialog', (dialog) => dialog.accept());
  await page.locator('.printer-menu summary').click();
  await page.getByRole('button', { name: 'Remove printer' }).click();
  await expect(page.getByRole('heading', { name: 'Studio', exact: true })).toBeVisible();
});

test('sends typed commands only to the selected live printer and keeps the camera opt-in', async ({
  page,
}) => {
  await fakeServer(page);
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.route('**/api/v1/bambu/setup', (r) => r.fulfill({ json: { enabled: true } }));
  const calls: unknown[] = [];
  let frames = 0;
  const jpeg = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = 64;
    canvas.height = 36;
    return canvas.toDataURL('image/jpeg').split(',')[1];
  });
  const device = {
    id: 'printer-2',
    name: 'Workshop',
    model_id: 'N7',
    revision: 4,
    simulated: false,
    transport: 'direct',
    controls: {
      camera: true,
      bed: 110,
      nozzle: 300,
      aux: true,
      exhaust: true,
      ai: true,
      backup: true,
      history: true,
    },
    state: {
      connection: 'online',
      gcode_state: 'IDLE',
      ams_units: [{ id: 0, humidity_raw: 38, temp: 26 }],
      remote_dry: true,
      dryers: [{ id: 0, hours: -1, temperature: -1, minutes: 0, blocked: false, material: '' }],
      auto_refill: true,
      power_on_flag: false,
      insert_flag: true,
      calibrate_remain_flag: true,
      spaghetti_detector: true,
      spaghetti_detector_level: 'medium',
      first_layer_inspector: true,
      calibrations: [{ name: 'Matte', k: 0.018, diameter: 0.4 }],
      bed_temper: 24,
      nozzle_temper: 27,
      nozzle_diameter: 0.4,
      slots: [{ slot: 0, type: 'PLA', remaining: 70, color: '#26A69A' }],
    },
  };
  await page.route('**/api/v1/bambu/devices', (r) => r.fulfill({ json: [device] }));
  await page.route('**/api/v1/bambu/storage', (r) => r.fulfill({ json: {} }));
  await page.route('**/api/v1/bambu/plugin', (r) => r.fulfill({ json: [] }));
  await page.route('**/api/v1/bambu/models/N7/image', (r) => r.fulfill({ status: 404 }));
  await page.route('**/api/v1/bambu/printers/printer-2/command', (r) => {
    calls.push(r.request().postDataJSON());
    return r.fulfill({ json: true });
  });
  await page.route('**/api/v1/bambu/printers/printer-2/camera', async (r) => {
    expect(r.request().headers()['content-type']).toBe('application/json');
    frames++;
    if (frames === 1) return r.fulfill({ status: 503, json: {} });
    if (frames === 2) {
      // A slow P2S can still be negotiating TLS after the old 15-second cutoff.
      await page.clock.setFixedTime(new Date(Date.now() + 20000));
      return r.fulfill({ status: 202, json: null });
    }
    return r.fulfill({ contentType: 'image/jpeg', body: Buffer.from(jpeg, 'base64') });
  });
  await page.goto('/device');
  const nav = page.locator('.device-nav');
  await expect(nav.getByRole('button')).toHaveText(['Status', 'Storage', 'Update', 'Assistant(HMS)']);
  await nav.getByText('Update').click();
  await expect(page.getByText(/Use the printer screen/)).toBeVisible();
  await nav.getByText('Assistant(HMS)').click();
  await expect(page.getByText('No printer alerts reported.')).toBeVisible();
  await nav.getByText('Status').click();
  const controls = page.locator('.live-device');
  const jogZ = controls.getByRole('button', { name: '+Z', exact: true });
  await expect(jogZ).toBeVisible();
  await page.evaluate(() => document.fonts.ready);
  const position = await jogZ.boundingBox();
  await controls.getByRole('button', { name: 'On', exact: true }).click();
  await expect(jogZ).toBeEnabled();
  expect(await jogZ.boundingBox()).toEqual(position);
  expect(calls).toEqual([{ action: 'lamp', value: 1, revision: 4 }]);
  await controls.getByLabel('Nozzle (°C)').fill('301');
  await controls.getByRole('button', { name: 'Set', exact: true }).first().click();
  await controls.getByLabel('Nozzle (°C)').fill('');
  page.once('dialog', (d) => d.dismiss());
  await controls.getByRole('button', { name: 'Home all axes' }).click();
  expect(calls).toHaveLength(1);
  page.once('dialog', (d) => d.dismiss());
  await jogZ.click();
  expect(calls).toHaveLength(1);
  page.once('dialog', (d) => d.accept());
  await jogZ.click();
  await expect.poll(() => calls.length).toBe(2);
  await controls.getByRole('button', { name: '+X', exact: true }).press('Enter');
  await expect.poll(() => calls.length).toBe(3);
  await controls.getByRole('button', { name: '−Y', exact: true }).press('Enter');
  await expect
    .poll(() => calls.slice(1))
    .toEqual([
      { action: 'Z', value: 1, revision: 4 },
      { action: 'X', value: 1, revision: 4 },
      { action: 'Y', value: -1, revision: 4 },
    ]);
  await expect(jogZ).toBeEnabled();
  expect(await jogZ.boundingBox()).toEqual(position);
  expect(frames).toBe(0);
  for (let attempt = 0; attempt < 2; attempt++) {
    await controls.getByRole('button', { name: 'Open camera' }).click();
    const frame = controls.locator('.camera-frame');
    await expect.poll(() => frame.evaluate((img: HTMLImageElement) => img.naturalWidth)).toBe(64);
    const count = frames;
    await expect.poll(() => frames).toBeGreaterThan(count);
    await controls.getByRole('button', { name: 'Close camera' }).click();
    await expect(frame).toHaveCount(0);
  }
  await page.setViewportSize({ width: 1600, height: 940 });
  await page.evaluate(() => document.querySelector('.device-page')?.scrollTo(0, 0));
  await page.mouse.move(0, 0);
  await page.screenshot({ path: 'test-results/device-controls.png' });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(controls.getByRole('button', { name: 'Load', exact: true })).toBeDisabled();
  await controls.getByRole('combobox', { name: 'AMS slot' }).selectOption('0');
  await expect(controls.getByRole('button', { name: 'Load', exact: true })).toBeEnabled();
  expect(await controls.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBeTruthy();
  await page.screenshot({ path: 'test-results/device-controls-mobile.png' });
  await expect(controls.getByText(/Humidity 38%/)).toBeVisible();
  await expect(controls.getByText(/Set drying material/)).toBeVisible();
  await expect(controls.getByRole('button', { name: 'Stop drying' })).toBeDisabled();
  await expect(controls.getByRole('button', { name: 'Start drying' })).toBeDisabled();
  await controls.getByRole('button', { name: 'Select AMS slot A1' }).click();
  await controls.getByRole('button', { name: 'Read RFID' }).click();
  await controls.getByText('AMS settings').click();
  await controls.getByLabel('Automatic refill').click();
  await controls.getByLabel('Read RFID at startup').click();
  await controls.getByText('Print options', { exact: true }).click();
  await expect(controls.getByText('First layer inspection')).toHaveCount(0);
  await controls.getByLabel('Spaghetti detection sensitivity').selectOption('high');
  await controls.getByText('Flow dynamics calibration history').click();
  await expect(controls.getByText('0.018')).toBeVisible();
  await controls.getByRole('button', { name: 'Read from printer' }).click();
  await expect
    .poll(() => calls.slice(4))
    .toEqual([
      { action: 'rfid', revision: 4, value: 0 },
      { action: 'refill', revision: 4, value: 0 },
      { action: 'power_on_flag', revision: 4, value: 1 },
      { action: 'inspection', revision: 4, value: 1, module: 'spaghetti_detector', sensitivity: 'high' },
      { action: 'history', revision: 4 },
    ]);
  expect(await controls.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBeTruthy();
  await page.route('**/api/v1/bambu/printers/printer-2/command', (r) =>
    r.fulfill({ status: 409, json: { message: 'Printer busy' } }),
  );
  await controls.getByRole('button', { name: 'Off', exact: true }).click();
  await expect(controls.getByRole('alert')).toHaveText('Printer busy');
});

test('starts a single plate after an AMS check and opens Device on success', async ({ page }) => {
  const server = await fakeServer(page);
  server.project.objects.push(object('cube.stl', 125, 125, 0));
  server.finishSlice();
  const slots = [{ slot: 0, type: 'PLA', color: '#26A69A', remaining: 70 }];
  const materials = [{ filament: 0, type: 'PLA', color: '#26A69A' }];
  const plan = {
    plate: 0,
    printer: 'Bambu Lab P2S 0.4 nozzle',
    model_id: 'N7',
    revision: 1,
    items: [
      {
        plate: 0,
        name: 'cube.gcode',
        time: 16140,
        weight_g: 139.82,
        bed_type: 'hot_plate',
        has_thumbnail: true,
        slice_id: 'first',
        materials,
        nozzle_diameters: [0.4],
      },
    ],
  };
  const device = {
    id: 'printer-1',
    name: 'Workshop',
    model_id: 'N7',
    revision: 4,
    simulated: false,
    transport: 'direct',
    print_options: {
      bed_leveling: ['auto', 'on', 'off'],
      flow_calibration: ['auto', 'on', 'off'],
      timelapse: true,
    },
    controls: { bed: 110, nozzle: 300 },
    state: { connection: 'online', gcode_state: 'FAILED', print_error: 42, nozzle_diameter: 0.4, slots },
  };
  await page.route('**/api/v1/bambu/devices', (r) => r.fulfill({ json: [device] }));
  await page.route('**/api/v1/projects/1/print-plan', (r) => r.fulfill({ json: plan }));
  const calls: unknown[] = [];
  await page.route('**/api/v1/projects/1/bambu/check', (r) =>
    r.fulfill({ json: { simulated: false, plates: [{ plate: 0, ams_mapping: [0] }] } }),
  );
  await page.route('**/api/v1/projects/1/bambu/start', (r) => {
    calls.push(r.request().postDataJSON());
    return r.fulfill({ status: 202, json: { job: 'live-1' } });
  });
  await page.route('**/api/v1/jobs/live-1', (r) => r.fulfill({ json: { state: 'done' } }));
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.route('**/plates/1/sliced/first/thumbnail', (r) =>
    r.fulfill({
      contentType: 'image/svg+xml',
      body: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><path fill="#aaa" d="M10 28L50 8L90 28L50 48Z"/><path fill="#777" d="M10 28L50 48V92L10 72Z"/><path fill="#999" d="M50 48L90 28V72L50 92Z"/></svg>',
    }),
  );
  await page.goto('/');
  const group = page.getByRole('group', { name: 'Print plate' });
  await group.getByRole('button', { name: 'Options' }).click();
  await page.getByRole('menuitemradio', { name: 'Print plate', exact: true }).click();
  await group.getByRole('button', { name: 'Print plate', exact: true }).click();
  const dialog = page.getByRole('dialog');
  const start = dialog.getByRole('button', { name: 'Start print' });
  await expect(dialog.getByText('High Temp Plate')).toBeVisible();
  await expect(dialog.getByText('A1', { exact: false }).first()).toBeVisible();
  const queued: unknown[] = [];
  await page.route('**/api/v1/bambu/printers/printer-1/library', (r) => {
    queued.push(r.request().postDataJSON());
    return r.fulfill({ json: true });
  });
  await dialog.getByRole('button', { name: 'Add to queue' }).click();
  await expect.poll(() => queued).toMatchObject([{ action: 'queue', project: '1', plan }]);
  expect(calls).toHaveLength(0);
  const error = dialog.getByText('Clear the active error on the printer before starting a print.');
  await expect(error).toBeVisible();
  device.state.print_error = 0;
  await dialog.getByRole('button', { name: 'Refresh' }).click();
  await expect(error).toHaveCount(0);
  await page.screenshot({ path: 'test-results/send-job.png' });
  await page.setViewportSize({ width: 390, height: 780 });
  expect(await dialog.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  await page.screenshot({ path: 'test-results/send-mobile.png' });
  await expect(start).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Check mapping' }).click();
  expect(calls).toHaveLength(0);
  await start.click();
  await expect(dialog.getByRole('status').filter({ hasText: 'Print request sent' })).toBeVisible();
  await expect(page).toHaveURL(/\/device$/);
  await expect(dialog).toHaveCount(0);
  expect(await page.evaluate(() => history.state.device)).toBe('printer-1');
  expect(calls).toMatchObject([{ plan, device: 'printer-1', slots, mapping: { 0: 0 } }]);
});

test('Centauri Carbon 2 starts directly with the reviewed Canvas assignments', async ({ page }) => {
  const server = await fakeServer(page);
  server.project.objects.push(object('cube.stl', 125, 125, 0));
  server.finishSlice();
  const model_id = 'elegoo-elegoo-centauri-carbon-2';
  const plan = {
    plate: 0,
    printer: 'Elegoo Centauri Carbon 2 0.4 nozzle',
    model_id,
    revision: 1,
    items: [
      {
        plate: 0,
        name: 'cube.gcode',
        time: 120,
        slice_id: 'first',
        materials: [
          { filament: 0, type: 'PLA', color: '#118855' },
          { filament: 2, type: 'PLA', color: '#FF8800' },
        ],
        nozzle_diameters: [0.4],
      },
    ],
  };
  const device = {
    id: 'cc2',
    name: 'Workshop',
    model_id,
    revision: 1,
    simulated: false,
    transport: 'centauri',
    can_submit: true,
    state: {
      connection: 'online',
      gcode_state: 'IDLE',
      canvas: [
        { unit: 0, tray: 1, type: 'PLA', color: '#118855', loaded: true },
        { unit: 0, tray: 3, type: 'PLA', color: '#FF8800' },
        { unit: 0, tray: 2, type: 'PETG', color: '#AA8800' },
      ],
    },
  };
  await page.route('**/api/v1/bambu/devices', (r) => r.fulfill({ json: [device] }));
  await page.route('**/api/v1/projects/1/print-plan', (r) => r.fulfill({ json: plan }));
  const calls: unknown[] = [];
  await page.route('**/api/v1/projects/1/centauri/send', (r) => {
    calls.push(r.request().postDataJSON());
    return r.fulfill({ status: 202, json: { job: 'cc2-test' } });
  });
  await page.route('**/api/v1/jobs/cc2-test', (r) => r.fulfill({ json: { state: 'done' } }));
  await page.goto('/');
  const group = page.getByRole('group', { name: 'Print plate' });
  await group.getByRole('button', { name: 'Options' }).click();
  await page.getByRole('menuitemradio', { name: 'Print plate', exact: true }).click();
  await group.getByRole('button', { name: 'Print plate', exact: true }).click();
  const dialog = page.getByRole('dialog');
  const start = dialog.getByRole('button', { name: 'Start print' });
  await expect(dialog.getByRole('button', { name: 'Upload only' })).toBeVisible();
  const second = dialog.getByLabel('Filament 3');
  await expect(second.getByRole('option', { name: /PETG/ })).toBeDisabled();
  await second.selectOption('0');
  await expect(start).toBeDisabled();
  await second.selectOption('1');
  await dialog.getByLabel('Timelapse').check();
  await dialog.getByLabel('Build plate').selectOption('B');
  await page.screenshot({ path: 'test-results/centauri.png' });
  expect(calls).toHaveLength(0);
  await start.click();
  await expect
    .poll(() => calls)
    .toEqual([
      {
        plan,
        device: 'cc2',
        start: true,
        canvas: {
          bed: 'B',
          external: false,
          timelapse: true,
          leveling: true,
          mapping: [
            { unit: 0, tray: 1, tool: 0, color: '#118855' },
            { unit: 0, tray: 3, tool: 2, color: '#FF8800' },
          ],
        },
      },
    ]);
});

async function openCentauriSend(page: Page, bed_type?: string) {
  const server = await fakeServer(page);
  server.project.objects.push(object('cube.stl', 125, 125, 0));
  server.finishSlice();
  const model_id = 'elegoo-elegoo-centauri-carbon-2';
  const plan = {
    plate: 0,
    printer: 'Elegoo Centauri Carbon 2 0.4 nozzle',
    model_id,
    revision: 1,
    items: [
      {
        plate: 0,
        name: 'cube.gcode',
        time: 120,
        ...(bed_type ? { bed_type } : {}),
        slice_id: 'first',
        materials: [{ filament: 0, type: 'PLA', color: '#118855' }],
        nozzle_diameters: [0.4],
      },
    ],
  };
  const device = {
    id: 'cc2',
    name: 'Workshop',
    model_id,
    revision: 1,
    simulated: false,
    transport: 'centauri',
    can_submit: true,
    state: {
      connection: 'online',
      gcode_state: 'IDLE',
      canvas: [{ unit: 0, tray: 1, type: 'PLA', color: '#118855', loaded: true }],
    },
  };
  await page.route('**/api/v1/bambu/devices', (r) => r.fulfill({ json: [device] }));
  await page.route('**/api/v1/projects/1/print-plan', (r) => r.fulfill({ json: plan }));
  await page.goto('/');
  const group = page.getByRole('group', { name: 'Print plate' });
  await group.getByRole('button', { name: 'Options' }).click();
  await page.getByRole('menuitemradio', { name: 'Print plate', exact: true }).click();
  await group.getByRole('button', { name: 'Print plate', exact: true }).click();
  return { dialog: page.getByRole('dialog'), device };
}

for (const [bed_type, build] of [
  ['textured_plate', 'A'],
  ['hot_plate', 'B'],
  [undefined, 'A'],
  ['cool_plate', ''],
] as const) {
  test(`Centauri Carbon 2 send window preselects build plate ${build || 'none'} for a ${bed_type ?? 'missing'} slice`, async ({
    page,
  }) => {
    const { dialog } = await openCentauriSend(page, bed_type);
    const start = dialog.getByRole('button', { name: 'Start print' });
    await expect(dialog.getByLabel('Build plate')).toHaveValue(build);
    // A surface with no matching plate must be chosen by hand.
    if (build) await expect(start).toBeEnabled();
    else {
      await expect(start).toBeDisabled();
      await dialog.getByLabel('Build plate').selectOption('B');
      await expect(start).toBeEnabled();
    }
  });
}

test('Centauri Carbon 2 send window keeps its choices when the Canvas updates', async ({ page }) => {
  const { dialog, device } = await openCentauriSend(page, 'textured_plate');
  await dialog.getByLabel('Build plate').selectOption('B');
  await dialog.getByLabel('Bed leveling').uncheck();
  await dialog.getByLabel('Timelapse').check();
  device.state.canvas.push({ unit: 0, tray: 2, type: 'PETG', color: '#AA8800', loaded: false });
  device.revision++;
  await dialog.getByRole('button', { name: 'Refresh' }).click();
  await expect(dialog.getByRole('option', { name: /PETG/ }).first()).toBeAttached();
  await expect(dialog.getByLabel('Build plate')).toHaveValue('B');
  await expect(dialog.getByLabel('Bed leveling')).not.toBeChecked();
  await expect(dialog.getByLabel('Timelapse')).toBeChecked();
});

test('translated tabs fit beside print actions and adapt to mobile widths', async ({ page }) => {
  await fakeServer(page);
  await page.addInitScript(() => localStorage.setItem('orca.language', 'de'));
  await page.goto('/');
  await expect(page.locator('.topbar-tab[data-tab=prepare]')).toHaveText(/Vorbereiten/);
  for (const width of [1440, 1150, 960, 390]) {
    await page.setViewportSize({ width, height: 820 });
    expect(
      await page.locator('.topbar-tabs').evaluate((el) => el.scrollWidth - el.clientWidth),
    ).toBeLessThanOrEqual(1);
    expect(
      await page.locator('.topbar').evaluate((el) => el.scrollWidth - el.clientWidth),
    ).toBeLessThanOrEqual(1);
  }
});

test('workspace tabs switch preset context, rename, save, close and reopen without deleting', async ({
  page,
}) => {
  const { project } = await fakeServer(page);
  project.name = 'Housing';
  const second = { ...project, id: '2', name: 'Untitled' };
  const list = [project];
  await page.route('**/api/v1/projects', (route) => {
    if (route.request().method() === 'POST') {
      expect(route.request().headers()['x-orca-project']).toBe('1');
      list.push(second);
      return route.fulfill({ json: second });
    }
    return route.fulfill({ json: { projects: list } });
  });
  await page.route('**/api/v1/projects/2', (route) => {
    if (route.request().method() === 'PUT') {
      const { name } = route.request().postDataJSON();
      if (name) second.name = name;
    }
    return route.fulfill({ json: second });
  });
  const scopes: string[] = [];
  await page.route('**/api/v1/presets', (r) => {
    const id = r.request().headers()['x-orca-project'];
    if (id) scopes.push(id);
    return r.fulfill({ json: PRESETS });
  });
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.goto('/prepare');
  const tabs = page.getByRole('group', { name: 'Project tabs' });
  const tab = (name: string) => tabs.getByRole('button', { name, exact: true });
  await expect(tab('Housing')).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'New project' }).click();
  await expect(tab('Untitled')).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(() => scopes.at(-1)).toBe('2');
  page.once('dialog', (d) => d.accept('Cover'));
  await page.getByRole('button', { name: 'Rename project', exact: true }).click();
  await expect(tab('Cover')).toBeVisible();
  await tab('Housing').click();
  await expect.poll(() => scopes.at(-1)).toBe('1');
  await page.reload();
  await expect(tab('Housing')).toHaveAttribute('aria-pressed', 'true');
  await expect(tab('Cover')).toBeVisible();
  await page.locator('.plate-view').waitFor();
  await page.screenshot({ path: 'test-results/project-tabs.png' });
  const tabEdge = () => page.locator('.workspace-bar').evaluate((el) => el.getBoundingClientRect().left);
  const sidebar = (await page.locator('.sidebar').boundingBox())!;
  expect(await tabEdge()).toBe(sidebar.x + sidebar.width);
  await page.getByRole('button', { name: 'Collapse sidebar' }).click();
  expect(await tabEdge()).toBe(0);
  await page.getByRole('button', { name: 'Expand sidebar' }).click();
  expect(await tabEdge()).toBe(sidebar.x + sidebar.width);
  await tab('Close Cover').click();
  await expect(tab('Cover')).toHaveCount(0);
  await page.getByRole('link', { name: 'Project', exact: true }).click();
  await page.getByRole('article').filter({ hasText: 'Cover' }).getByRole('button', { name: 'Open' }).click();
  await expect(tab('Cover')).toHaveAttribute('aria-pressed', 'true');
  await page.setViewportSize({ width: 360, height: 720 });
  await expect(page.locator('.plate-view')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(360);
});

test('uploads selected Moonraker plates in order without auto-start and stops on a stale slice', async ({
  page,
}) => {
  const server = await fakeServer(page);
  server.project.objects.push(object('cube.stl', 125, 125, 0));
  server.finishSlice();
  const items = [0, 1, 2].map((plate) => ({
    plate,
    name: 'plate-' + plate + '.gcode',
    slice_id: 'slice-' + plate,
    time: 20,
    materials: [],
    nozzle_diameters: [0.4],
  }));
  const device = {
    id: 'klipper',
    name: 'Workshop',
    model_id: 'moonraker',
    transport: 'moonraker',
    simulated: false,
    revision: 1,
    can_submit: true,
    controls: { bed: 100, nozzle: 260 },
    state: { connection: 'online', gcode_state: 'IDLE' },
  };
  await page.route('**/api/v1/bambu/devices', (r) => r.fulfill({ json: [device] }));
  await page.route('**/api/v1/projects/1/print-plan', (r) => {
    const { plate } = r.request().postDataJSON();
    return r.fulfill({
      json: {
        plate,
        printer: 'Klipper',
        model_id: '',
        revision: 1,
        items: plate === null ? items : [plate === 2 ? { ...items[2], slice_id: 'changed' } : items[plate]],
      },
    });
  });
  const calls: unknown[] = [];
  await page.route('**/api/v1/projects/1/moonraker/send', (r) => {
    const { plan, device, start } = r.request().postDataJSON();
    calls.push([plan.plate, device, start]);
    return r.fulfill({ status: 202, json: { job: 'upload-' + plan.plate } });
  });
  await page.route('**/api/v1/jobs/upload-*', (r) =>
    r.fulfill({ json: { state: 'done', result: { name: 'saved.gcode' } } }),
  );
  await page.goto('/');
  const group = page.getByRole('group', { name: 'Print plate' });
  await group.getByRole('button', { name: 'Options' }).click();
  await page.getByRole('menuitemradio', { name: 'Print all', exact: true }).click();
  await group.getByRole('button', { name: 'Print all', exact: true }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByRole('button', { name: 'Upload selected plates' }).click();
  await expect(dialog.getByRole('alert')).toHaveText('Slice changed. Review the plates again.');
  expect(calls).toEqual([
    [0, 'klipper', false],
    [1, 'klipper', false],
  ]);
  await page.screenshot({ path: 'test-results/klipper-batch.png' });
});

test('managed storage requires confirmation for deletion and downloads bytes', async ({ page }) => {
  await fakeServer(page);
  const device = {
    id: 'managed',
    name: 'Workshop',
    model_id: 'N7',
    revision: 1,
    simulated: false,
    transport: 'direct',
    controls: { bed: 100 },
    state: { connection: 'online', gcode_state: 'IDLE' },
  };
  await page.route('**/api/v1/bambu/devices', (r) => r.fulfill({ json: [device] }));
  const calls: string[] = [];
  await page.route('**/api/v1/bambu/printers/managed/files', (r) => {
    const { action } = r.request().postDataJSON();
    calls.push(action);
    return action === 'download'
      ? r.fulfill({ body: 'test', contentType: 'application/octet-stream' })
      : r.fulfill({ json: action === 'list' ? ['cube.3mf'] : true });
  });
  await page.goto('/device');
  await page.getByText('Storage', { exact: true }).first().click();
  await expect(page.getByText('cube.3mf')).toBeVisible();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download', exact: true }).click();
  expect((await download).suggestedFilename()).toBe('cube.3mf');
  page.once('dialog', (d) => d.dismiss());
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  expect(calls).toEqual(['list', 'download']);
  page.once('dialog', (d) => d.accept());
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect.poll(() => calls).toEqual(['list', 'download', 'delete', 'list']);
});

test('desktop clipboard copies from the object menu and pastes by shortcut', async ({ page }) => {
  const server = await fakeServer(page);
  server.project.objects.push(object('cube.stl', 125, 125, 0));
  const calls: { key: string; action: string; plate: number; objects: number[] }[] = [];
  await page.route('**/api/v1/projects/1/clipboard', (route) => {
    const body = route.request().postDataJSON();
    calls.push(body);
    if (body.action === 'paste') server.project.objects.push(object('copy.stl', 80, 125, 10));
    return route.fulfill({ json: server.project });
  });
  await page.goto('/');
  const { menu, plate } = await openMenuOnCube(page);
  await menu.getByRole('menuitem', { name: /^Copy/ }).click();
  await expect.poll(() => calls.length).toBe(1);
  await page.getByRole('button', { name: 'OrcaSlicer', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Edit', exact: true }).hover();
  await expect(page.getByRole('menuitem', { name: /^Paste/ })).toBeEnabled();
  await page.screenshot({ path: 'test-results/edit-menu.png' });
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+v');
  await expect(plate).toHaveAttribute('data-selected', '1');
  expect(calls.map((c) => c.action)).toEqual(['copy', 'paste']);
  expect(calls[0]?.key).toBe(calls[1]?.key);
  expect(calls[0]?.objects).toEqual([0]);
});

test('desktop File menu imports only model entries from a ZIP and opens diagnostics', async ({ page }) => {
  const server = await fakeServer(page);
  await page.goto('/');
  const logo = page.getByRole('button', { name: 'OrcaSlicer', exact: true });
  await logo.click();
  await page.getByRole('menuitem', { name: 'File', exact: true }).hover();
  const item = page.getByRole('menuitem', { name: 'Import ZIP Archive' });
  await expect(item).toBeVisible();
  await page.screenshot({ path: 'test-results/file-menu.png' });
  const chooser = page.waitForEvent('filechooser');
  await item.click();
  await (
    await chooser
  ).setFiles({
    name: 'models.zip',
    mimeType: 'application/zip',
    buffer: Buffer.from(
      zipSync({
        'nested/test.obj': strToU8('mesh'),
        'two.stl': strToU8('mesh'),
        '../other.stl': strToU8('skip'),
        'readme.txt': strToU8('skip'),
      }),
    ),
  });
  await expect.poll(() => server.imported).toEqual(['test.obj', 'two.stl']);
  await logo.click();
  await page.getByRole('menuitem', { name: 'Help', exact: true }).hover();
  await page.getByRole('menuitem', { name: 'Troubleshoot Center' }).click();
  await expect(page.getByRole('dialog')).toContainText('1a2b3c4d5e');
  await page.screenshot({ path: 'test-results/diagnostics.png' });
});

test('desktop Send excludes print starts and all-plate export packages each archive', async ({ page }) => {
  const server = await fakeServer(page);
  server.project.objects.push(object('cube.stl', 125, 125, 0));
  server.finishSlice();
  const items = [0, 1].map((plate) => ({ plate, slice_id: 's' + plate, time: 60, name: 'cube.gcode' }));
  await page.route('**/api/v1/projects/1/print-plan', (r) => {
    const { plate } = r.request().postDataJSON();
    return r.fulfill({
      json: {
        plate,
        items: plate === null ? items : [items[0]],
        model_id: '',
        revision: 1,
        printer: 'Klipper',
        queue: 'queue',
      },
    });
  });
  await page.route('**/api/v1/bambu/devices', (r) =>
    r.fulfill({
      json: [
        {
          id: 'dev',
          transport: 'moonraker',
          model_id: 'moonraker',
          revision: 1,
          simulated: false,
          can_submit: true,
          controls: { bed: 100 },
          state: { connection: 'online', gcode_state: 'IDLE' },
        },
      ],
    }),
  );
  await page.route('**/api/v1/projects/1/plates/*/sliced/*', (r) =>
    r.request().method() === 'POST'
      ? r.fulfill({ json: { job: 'export' } })
      : r.fulfill({ contentType: 'model/3mf', body: 'PK' + r.request().url().slice(-1) }),
  );
  await page.route('**/api/v1/jobs/export', (r) => r.fulfill({ json: { state: 'done' } }));
  await page.goto('/');
  const group = page.getByRole('group', { name: 'Print plate' });
  const choose = async (name: string) => {
    await group.getByRole('button', { name: 'Options' }).click();
    await page.getByRole('menuitemradio', { name, exact: true }).click();
    await group.getByRole('button', { name, exact: true }).click();
  };
  for (const name of ['Send', 'Send all']) {
    await choose(name);
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('button', { name: /Upload/ })).toBeVisible();
    await expect(dialog.getByRole('button', { name: /Start print|Queue print/ })).toHaveCount(0);
    await dialog.getByRole('button', { name: 'Close' }).click();
  }
  const download = page.waitForEvent('download');
  await choose('Export all sliced file');
  const zip = await download;
  expect(zip.suggestedFilename()).toBe('plates.zip');
  const entries = unzipSync(await readFile(await zip.path()));
  expect(Object.keys(entries)).toEqual(['plate_1.gcode.3mf', 'plate_2.gcode.3mf']);
  expect(new TextDecoder().decode(entries['plate_2.gcode.3mf'])).toBe('PK1');
});

test('desktop profile picker exports printer and filament bundles with Orca manifests', async ({ page }) => {
  await fakeServer(page);
  const archive = zipSync({
    'bundle_structure.json': strToU8(
      JSON.stringify({
        printer_asset: { 'machine/Bench.json': { bed_custom_texture: 'bed/2/texture.svg' } },
      }),
    ),
    'bed/2/texture.svg': strToU8('<svg/>'),
    'machine/Spare.json': strToU8(JSON.stringify({ name: 'Spare', printer_settings_id: 'Spare' })),
    'machine/Bench.json': strToU8(JSON.stringify({ name: 'Bench', printer_settings_id: 'Bench' })),
    'filament/PLA.json': strToU8(JSON.stringify({ name: 'PLA Blue', filament_settings_id: ['PLA Blue'] })),
    'process/Draft.json': strToU8(JSON.stringify({ name: 'Draft', print_settings_id: 'Draft' })),
  });
  await page.route('**/api/v1/presets/bundle', (r) =>
    r.fulfill({ contentType: 'application/zip', body: Buffer.from(archive) }),
  );
  await page.goto('/');
  await page.getByRole('button', { name: 'User presets', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'User presets' });
  await dialog.getByRole('button', { name: 'Export printer and filament profiles' }).click();
  const check = async (ext: string) => {
    const download = page.waitForEvent('download');
    await dialog.getByRole('button', { name: /Export selected/ }).click();
    const result = await download;
    expect(result.suggestedFilename()).toMatch(new RegExp(ext + '$'));
    const files = unzipSync(await readFile(await result.path()));
    const metadata = JSON.parse(new TextDecoder().decode(files['bundle_structure.json']));
    return { metadata, files };
  };
  await dialog.getByLabel('Bench').check();
  await dialog.getByLabel('PLA Blue').check();
  await page.screenshot({ path: 'test-results/profile-picker.png' });
  const printer = await check('orca_printer');
  expect(printer.metadata.printer_config).toEqual(['printer/Bench.json']);
  expect(printer.metadata.printer_asset['printer/Bench.json'].bed_custom_texture).toBe('bed/0/texture.svg');
  expect(new TextDecoder().decode(printer.files['bed/0/texture.svg'])).toBe('<svg/>');
  expect(printer.metadata.filament_config).toEqual(['filament/PLA Blue.json']);
  expect(printer.files['process/Draft.json']).toBeUndefined();
  await dialog.getByLabel('Spare').check();
  const pair = await check('orca_printer');
  expect(pair.metadata.printer_config.sort()).toEqual(['printer/Bench.json', 'printer/Spare.json']);
  expect(Object.keys(pair.metadata.printer_asset)).toEqual(['printer/Bench.json']);
  await dialog.getByLabel('Export format').selectOption('orca_filament');
  await dialog.getByLabel('Printer vendor').fill('BBL');
  await dialog.getByLabel('PLA Blue').check();
  const filament = await check('orca_filament');
  expect(filament.metadata.printer_vendor).toEqual([{ vendor: 'BBL', filament_path: ['BBL/PLA Blue.json'] }]);
  expect(Object.keys(filament.files)).toHaveLength(2);
});

test('desktop geometry tools expose assembly and height map controls', async ({ page }) => {
  const server = await fakeServer(page);
  server.project.objects.push(object('cube.stl', 125, 125, 0));
  await page.route('**/texture-preview', (r) =>
    r.fulfill({ body: Buffer.from(CUBE), contentType: 'application/octet-stream' }),
  );
  await page.goto('/');
  await openMenuOnCube(page);
  await page.keyboard.press('Escape');
  await page.keyboard.press('y');
  await expect(page.locator('.edit-panel')).toContainText('Add a second part');
  await page.getByRole('button', { name: 'Texture displacement', exact: true }).click();
  const panel = page.locator('.edit-panel');
  const png = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 8;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = 'white';
    ctx.fillRect(0, 0, 4, 8);
    return canvas.toDataURL().split(',')[1]!;
  });
  await panel
    .locator('input[type=file]')
    .setInputFiles({ name: 'height.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') });
  await expect(panel.getByRole('button', { name: 'Apply' })).toBeEnabled();
  await expect(panel.getByText('Preview ready')).toBeVisible();
  expect(server.ops).toHaveLength(0);
  await panel.getByRole('button', { name: 'Add layer' }).click();
  await panel
    .locator('input[type=file]')
    .setInputFiles({ name: 'second.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') });
  await panel.getByLabel('Depth (mm)').fill('0.4');
  await panel.getByLabel('Texture layer').selectOption('0');
  await expect(panel.getByLabel('Depth (mm)')).toHaveValue('1');
  await page.screenshot({ path: 'test-results/texture.png' });
  await panel.getByRole('button', { name: 'Apply' }).click();
  await expect.poll(() => server.ops.at(-1)?.action).toBe('displace');
  expect(server.ops.at(-1)?.textures).toMatchObject([{ depth: 1 }, { depth: 0.4 }]);
});

test('Centauri Canvas and storage use the selected printer', async ({ page }) => {
  await fakeServer(page);
  await page.emulateMedia({ colorScheme: 'dark' });
  const device = {
    id: 'cc-test',
    name: 'Centauri workshop',
    model_id: 'elegoo-elegoo-centauri-carbon-2',
    simulated: false,
    transport: 'centauri',
    revision: 4,
    controls: { bed: 110, nozzle: 300, aux: true, exhaust: true },
    state: {
      connection: 'online',
      gcode_state: 'IDLE',
      nozzle_temper: 24,
      bed_temper: 22,
      part_fan: 50,
      canvas: [{ unit: 0, tray: 1, type: 'PLA', color: '#008870', loaded: true }],
    },
  };
  await page.route('**/api/v1/bambu/devices', (r) => r.fulfill({ json: [device] }));
  await page.route('**/api/v1/bambu/setup', (r) => r.fulfill({ json: { enabled: true } }));
  await page.route('**/api/v1/bambu/plugin', (r) => r.fulfill({ json: [] }));
  const calls: unknown[] = [];
  await page.route('**/bambu/printers/cc-test/command', (r) => {
    calls.push(r.request().postDataJSON());
    return r.fulfill({ json: true });
  });
  await page.route('**/centauri/printers/cc-test/library', (r) => {
    const body = r.request().postDataJSON();
    calls.push(body);
    return r.fulfill({
      json:
        body.action === 'history'
          ? [{ name: 'Previous job', task_status: 1 }]
          : [{ name: 'cube.gcode', size: 1024 }],
    });
  });
  await page.goto('/device');
  await page.getByRole('button', { name: /PLA.*Loaded/ }).click();
  await expect(page.getByLabel('Canvas tray')).toHaveValue('1');
  await page.screenshot({ path: 'test-results/centauri-device.png' });
  page.once('dialog', (d) => d.accept());
  await page.getByRole('button', { name: 'Load', exact: true }).click();
  await expect.poll(() => calls).toEqual([{ action: 'load', revision: 4, value: 1 }]);
  await page.getByRole('button', { name: 'Storage', exact: true }).click();
  await expect(page.getByText('cube.gcode')).toBeVisible();
  await page.getByRole('button', { name: 'Print history' }).click();
  await expect(page.getByText('Previous job')).toBeVisible();
  await page.screenshot({ path: 'test-results/centauri-history.png' });
  expect(calls.slice(1)).toEqual([
    { action: 'list', medium: 'local', offset: 0 },
    { action: 'history', medium: 'local', offset: 0 },
  ]);
});

test('Elegoo signs in once and serves the same account to ordinary browsers', async ({
  page,
  browser,
  baseURL,
}, info) => {
  let cancel = true;
  let connected = false;
  let expired = false;
  let offline = false;
  const printers = [
    { serial: 'CC201', name: 'Studio' },
    { serial: 'CC202', name: 'Workshop' },
  ];
  const launcher = '../scripts/elegoo-cloud.mjs';
  await page
    .context()
    .addCookies([{ name: 'orca_session', value: 'test-session', url: baseURL!, httpOnly: true }]);
  const { enableLogin } = await import(launcher);
  await enableLogin(
    page,
    baseURL,
    async (url: URL, options: RequestInit) => {
      expect(url.href).toBe(baseURL + '/api/v1/elegoo/cloud');
      expect(new Headers(options.headers).get('Cookie')).toBe('orca_session=test-session');
      expect(options.redirect).toBe('error');
      expect(JSON.parse(String(options.body))).toEqual({
        action: 'login',
        accessToken: 'secret-A',
        refreshToken: 'secret-R',
      });
      connected = true;
      return Response.json({ job: 'login' }, { status: 202 });
    },
    async () => {
      const context = await browser.newContext();
      await context.route('**/*', (route) =>
        route.fulfill({
          contentType: 'text/html',
          body: `<script>window.nativeIpc.request("${cancel ? 'report.skipLogin' : 'report.userInfo'}",{accessToken:'secret-A',refreshToken:'secret-R'})</script>`,
        }),
      );
      return context;
    },
  );
  async function open(p: Page) {
    await fakeServer(p);
    for (const [key, value] of Object.entries({
      devices: [],
      plugin: [],
      setup: { enabled: true, plugin: false, installed: false },
    }))
      await p.route('**/api/v1/bambu/' + key, (route) => route.fulfill({ json: value }));
    let result: unknown;
    await p.route('**/api/v1/elegoo/cloud', (route) => {
      const body = route.request().postDataJSON();
      expect(JSON.stringify(body)).not.toContain('secret');
      if (body.action === 'disconnect') connected = false;
      if (offline && body.action === 'list') result = { error: 'unavailable' };
      else if (body.action === 'files') {
        expect(body.serial).toBe('CC202');
        result = {
          printers,
          files: [body.page === 1 ? 'Bracket.gcode' : 'Clip.gcode'],
          more: body.page === 1,
        };
      } else result = expired ? { error: 'expired' } : { printers: connected ? printers : null };
      return route.fulfill({ status: 202, json: { job: 'cloud' } });
    });
    await p.route('**/api/v1/jobs/*', (route) =>
      route.fulfill({
        json: { state: 'done', result: route.request().url().endsWith('/login') ? { printers } : result },
      }),
    );
    await p.goto('/device');
    await expect(p.getByRole('button', { name: 'Elegoo Cloud' })).toHaveCount(0);
    await p.getByRole('button', { name: 'Add printer' }).click();
    const modal = p.getByRole('dialog', { name: 'Add printer' });
    const method = modal.getByLabel('Connection method');
    await method.selectOption('centauri');
    await expect(modal.getByLabel('IP address', { exact: true })).toBeVisible();
    await method.selectOption('cloud');
    await expect(modal.getByLabel('IP address', { exact: true })).toHaveCount(0);
    await expect(modal.getByLabel('Access Code', { exact: true })).toHaveCount(0);
    return modal;
  }
  const loginDialog = await open(page);
  const login = loginDialog.getByRole('button', { name: 'Sign in with Elegoo' });
  await login.click();
  await expect(login).toBeEnabled();
  expect(connected).toBe(false);
  cancel = false;
  await login.click();
  await expect(loginDialog.getByLabel('Cloud printer')).toBeVisible();
  await page.route('https://unrelated.invalid/**', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<p>Other site</p>' }),
  );
  await page.goto('https://unrelated.invalid/');
  expect(await page.evaluate('window.orcaElegooLogin()')).toEqual({ error: 'unavailable' });
  await page.close();

  const regular = await browser.newPage({ deviceScaleFactor: 2 });
  try {
    await regular.route('**/api/v1/auth', (route) => route.fulfill({ json: { state: 'authenticated' } }));
    const dialog = await open(regular);
    expect(await regular.evaluate('typeof window.orcaElegooLogin')).toBe('undefined');
    await dialog.getByLabel('Cloud printer').selectOption('CC202');
    await dialog.getByText('Browse files').click();
    await expect(dialog.getByText('Bracket.gcode')).toBeVisible();
    await dialog.getByRole('button', { name: 'Next' }).click();
    await expect(dialog.getByText('Clip.gcode')).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Next' })).toBeDisabled();
    await dialog.getByRole('button', { name: 'Previous' }).click();
    await expect(dialog.getByText('Bracket.gcode')).toBeVisible();
    await regular.screenshot({ path: info.outputPath('elegoo-cloud.png') });
    offline = true;
    await dialog.getByRole('button', { name: 'Refresh' }).click();
    await expect(dialog.getByRole('alert')).toContainText('Could not load');
    await expect(dialog.getByLabel('Cloud printer')).toHaveCount(0);
    await dialog.getByText('Disconnect').click();
    await expect(dialog.getByText('Connect your Elegoo account')).toBeVisible();
    expect(connected).toBe(false);
    offline = false;
    expired = true;
    await dialog.getByRole('button', { name: 'Refresh' }).click();
    await expect(dialog.getByRole('alert')).toContainText('expired');
  } finally {
    await regular.close();
  }
});

test.describe('Elegoo beds', () => {
  test.use({ deviceScaleFactor: 2, colorScheme: 'dark' });
  for (const [name, asset, width, side] of [
    ['Centauri Carbon 2', 'centuri_carbon', 256, 'A'],
    ['Centauri Carbon', 'centuri_carbon', 256, 'B'],
    ['Neptune 4', 'neptune4', 230, ''],
  ] as const) {
    test('loads the model and texture for ' + name, async ({ page }) => {
      const model = { vendor: 'Elegoo', id: 'Elegoo ' + name, name: 'Elegoo ' + name, cover: false };
      const server = await fakeServer(page, {
        ...PRESETS,
        printer: { ...PRESETS.printer, model, selected: model.name + ' 0.4 nozzle' },
        bed: {
          ...PRESETS.bed,
          area: [
            [0, 0],
            [width, 0],
            [width, width],
            [0, width],
          ],
          height: 256,
        },
      });
      Object.assign(server.project.plates[0]!, { bed_type: side === 'B' ? 'hot_plate' : 'textured_plate' });
      const base = '**/beds/Elegoo/elegoo_' + asset + '_buildplate_';
      const responses = Promise.all(
        [
          base + 'model.stl',
          base + 'texture.svg',
          ...(side ? ['**/beds/Elegoo/centauri-' + side + '.svg'] : []),
        ].map((url) => page.waitForResponse(url)),
      );
      await page.goto(side === 'B' ? '/preview' : '/prepare');
      for (const response of await responses) {
        expect(response.ok()).toBe(true);
        expect(await response.finished()).toBeNull();
        if (response.url().endsWith('.svg')) expect(await response.text()).toMatch(/<svg[^>]+width="\d+"/);
      }
      await page.evaluate(() => document.fonts.ready);
      await page.locator('.plate-canvas').screenshot({ path: 'test-results/' + asset + side + '.png' });
    });
  }
});

test('Bambu plate stays uniform above the vendor mesh as the camera tilts', async ({ page }) => {
  await page.emulateMedia({ colorScheme: 'dark' });
  await fakeServer(page, {
    ...PRESETS,
    printer: { ...PRESETS.printer, model: { vendor: 'BBL', id: 'P2S', name: 'Bambu Lab P2S', cover: false } },
    bed: {
      ...PRESETS.bed,
      area: [
        [0, 0],
        [256, 0],
        [256, 256],
        [0, 256],
      ],
      height: 256,
    },
  });
  const model = page.waitForResponse('**/beds/BBL/bbl-3dp-X1.stl');
  await page.goto('/');
  const response = await model;
  expect(response.ok()).toBe(true);
  expect(await response.finished()).toBeNull();
  const canvas = page.locator('.plate-canvas');
  await canvas.waitFor();
  const box = (await canvas.boundingBox())!;
  const x = box.x + box.width / 2,
    y = box.y + box.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 6, y + box.height * 0.07, { steps: 5 });
  await page.mouse.up();
  await canvas.screenshot({ path: 'test-results/bambu.png' });
  // Only surface (red 65) and grid (76) belong in the centre. The lit STL
  // is brighter and used to break through in camera-dependent bands.
  const check = () =>
    canvas.evaluate((el: HTMLCanvasElement) => {
      const ctx = document.createElement('canvas').getContext('2d')!;
      const size = Math.floor(Math.min(el.width, el.height) * 0.32);
      ctx.canvas.width = ctx.canvas.height = size;
      ctx.drawImage(el, (size - el.width) / 2, (size - el.height) / 2);
      const pixels = ctx.getImageData(0, 0, size, size).data;
      let bright = 0;
      for (let i = 0; i < pixels.length; i += 4) if (pixels[i]! > 80) bright++;
      return bright / (size * size);
    });
  expect(await check()).toBeLessThan(0.001);
  await page.getByRole('button', { name: 'Orthographic' }).click();
  expect(await check()).toBeLessThan(0.001);
});

test.describe('Wide mobile viewport', () => {
  test.use({
    viewport: { width: 390, height: 812 },
    colorScheme: 'dark',
    hasTouch: true,
    isMobile: true,
    deviceScaleFactor: 2,
  });
  test('keeps phone-sized controls when the browser reports a tablet width', async ({ page }) => {
    // Simulate a browser ignoring width=device-width on a 390px phone.
    await page.route('**/prepare', async (route) => {
      const response = await route.fetch();
      await route.fulfill({
        response,
        body: (await response.text()).replace(/<meta\s+name="viewport"[^>]*>/, ''),
      });
    });
    const server = await fakeServer(page);
    server.project.objects.push(object('cube.stl', 125, 125, 0));
    await page.goto('/prepare');
    const plate = page.locator('.plate-view');
    await expect(plate).toHaveAttribute('data-objects', '1');
    const reset = page.getByRole('button', { name: 'Reset view' });
    await reset.tap();
    const tabs = (await page.getByRole('banner').boundingBox())!;
    expect(tabs.y + tabs.height).toBeCloseTo(await page.evaluate(() => innerHeight), 0);
    await page.screenshot({ path: 'test-results/wide-phone.png' });
    await page.getByRole('button', { name: 'OrcaSlicer', exact: true }).tap();
    const menu = page.getByRole('dialog', { name: 'OrcaSlicer' });
    await expect(menu).toBeInViewport({ ratio: 1 });
    const language = menu.getByRole('combobox');
    await expect(language).toHaveAccessibleName('Language');
    await expect(language).toBeEnabled();
    await language.selectOption({ label: 'Deutsch' });
    await expect(page.getByRole('link', { name: 'Vorbereiten' })).toBeVisible();
    await language.selectOption({ label: 'English' });
    await expect(page.getByRole('link', { name: 'Prepare' })).toBeVisible();
    await page.keyboard.press('Escape');
    const settings = page.getByRole('button', { name: 'Settings', exact: true });
    await expect(settings).toBeInViewport({ ratio: 1 });
    expect((await settings.boundingBox())!.height).toBeGreaterThan(94);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(980);
    await settings.tap();
    await expect(page.getByRole('slider', { name: 'Layer height slider', exact: true })).toBeInViewport();
    await page.locator('.settings-grip').tap();
    await expect
      .poll(async () => {
        if (!(await plate.getAttribute('data-selected'))) await plate.tap();
        return plate.getAttribute('data-selected');
      })
      .toBe('0');
    await page.getByRole('button', { name: /^Rotate \[/ }).tap();
    await expect(page.getByRole('button', { name: '30°', exact: true })).toBeInViewport({ ratio: 1 });
  });
});

test('Elegoo Cloud connects, controls and starts a reviewed Canvas print in one tab', async ({ page }) => {
  const server = await fakeServer(page);
  server.project.objects.push(object('cube.stl', 125, 125, 0));
  server.finishSlice();
  await page.addInitScript(() => {
    const append = Node.prototype.appendChild;
    Node.prototype.appendChild = function <T extends Node>(child: T): T {
      if (child instanceof HTMLScriptElement && child.src.startsWith('https://cdn.jsdelivr.net/npm/agora-')) {
        queueMicrotask(() => child.dispatchEvent(new Event('load')));
        return child;
      }
      return append.call(this, child) as T;
    };
    Object.assign(window, {
      AgoraRTM: {
        RTM: class {
          receive!: (event: unknown) => void;
          addEventListener(name: string, cb: (event: unknown) => void) {
            if (name === 'message') this.receive = cb;
          }
          async login() {}
          async subscribe() {}
          async logout() {}
          async publish(publisher: string, text: string) {
            const { id, method, params } = JSON.parse(text);
            document.body.dataset['sent' + method] = 'yes';
            const replies: Record<number, unknown> = {
              1001: { machine_model: 'Elegoo Centauri Carbon 2' },
              1002: {
                machine_status: { status: 1, exception_status: [] },
                print_status: { progress: 0 },
                nozzle_diameter: 0.4,
              },
              2005: {
                canvas_info: {
                  canvas_list: [
                    {
                      connected: 1,
                      canvas_id: 0,
                      tray_list: [{ tray_id: 1, status: 2, filament_type: 'PLA', filament_color: '118855' }],
                    },
                  ],
                },
              },
            };
            this.receive({ publisher: 'wrong', message: JSON.stringify({ id, method, error: true }) });
            this.receive({
              publisher,
              message: JSON.stringify({ id, method, result: replies[method] ?? {} }),
            });
            if (method === 1057)
              this.receive({
                publisher,
                message: JSON.stringify({
                  method: 6006,
                  result: { taskID: params.taskID, progress: 100, status: 0 },
                }),
              });
          }
        },
      },
      AgoraRTC: {
        setLogLevel() {},
        createClient() {
          return {
            on() {},
            remoteUsers: [],
            async join() {
              document.body.dataset.joined = 'yes';
            },
            async leave() {
              document.body.dataset.left = 'yes';
            },
            removeAllListeners() {},
            async setClientRole() {},
          };
        },
      },
    });
  });
  for (const [key, value] of Object.entries({
    devices: [],
    plugin: [],
    setup: { enabled: true, plugin: false, installed: false },
  }))
    await page.route('**/api/v1/bambu/' + key, (r) => r.fulfill({ json: value }));
  await page.route('**/api/v1/projects/1/print-plan', (r) =>
    r.fulfill({
      json: {
        plate: 0,
        printer: 'Elegoo Centauri Carbon 2 0.4 nozzle',
        model_id: 'elegoo-elegoo-centauri-carbon-2',
        revision: 1,
        items: [
          {
            plate: 0,
            name: 'cube.gcode',
            time: 120,
            slice_id: 'first',
            materials: [{ filament: 0, type: 'PLA', color: '#118855' }],
            nozzle_diameters: [0.4],
          },
        ],
      },
    }),
  );
  await page.route('**/api/v1/elegoo/cloud', (r) =>
    r.fulfill({ status: 202, json: { job: r.request().postDataJSON().action } }),
  );
  const results: Record<string, unknown> = {
    list: { printers: [{ name: 'Cloud CC2', serial: 'CC2' }], live: true },
    connect: { ready: true },
    upload: { name: 'cube.gcode' },
  };
  await page.route('**/api/v1/jobs/*', (r) =>
    r.fulfill({ json: { state: 'done', result: results[r.request().url().split('/').pop()!] } }),
  );
  await page.route('**/api/v1/elegoo/live', (r) => {
    const body = r.request().postDataJSON();
    const replies: Record<string, unknown> = {
      credentials: { user: 1, id: 'rtm', token: 'mock', video: 'mock', uid: 1 },
      heartbeat: {},
      release: {},
      upload: { job: 'upload', name: 'cube.gcode' },
      download: { filename: 'cube.gcode' },
      prepare: { method: body.control ? 1029 : 1020, params: {} },
    };
    return r.fulfill({ json: replies[body.action] });
  });
  await page.goto('/device');
  await page.getByRole('button', { name: 'Add printer' }).click();
  await page.getByLabel('Connection method').selectOption('cloud');
  await page.getByRole('button', { name: 'Connect cloud printer' }).click();
  const controls = page.locator('.live-device');
  await controls.getByRole('button', { name: 'On', exact: true }).click();
  const body = page.locator('body');
  await expect(body).toHaveAttribute('data-sent1029', 'yes');
  await page.getByRole('button', { name: 'Open camera' }).click();
  await expect(body).toHaveAttribute('data-joined', 'yes');
  await page.locator('.topbar-tab[data-tab=prepare]').click();
  await expect(body).toHaveAttribute('data-left', 'yes');
  const group = page.getByRole('group', { name: 'Print plate' });
  await group.getByRole('button', { name: 'Options' }).click();
  await page.getByRole('menuitemradio', { name: 'Print plate', exact: true }).click();
  await group.getByRole('button', { name: 'Print plate', exact: true }).click();
  const confirmations: string[] = [];
  page.on('dialog', async (dialog) => {
    confirmations.push(dialog.message());
    await dialog.accept();
  });
  await page.getByRole('button', { name: 'Start print' }).click();
  await expect(body).toHaveAttribute('data-sent1057', 'yes');
  await expect(body).toHaveAttribute('data-sent1020', 'yes');
  expect(confirmations).toHaveLength(2);
  await expect(controls).toBeVisible({ timeout: 10000 });
});

test('Bambu saved jobs, discovery, mapping and object skipping', async ({ page }) => {
  await fakeServer(page);
  const slots = [
    { slot: 0, type: 'PLA', color: '#118855', remaining: 3 },
    { slot: 1, type: 'PLA', color: '#FF8800', remaining: 4 },
  ];
  const device = {
    id: 'p2s',
    name: 'Workshop',
    model_id: 'N7',
    transport: 'direct',
    revision: 4,
    simulated: false,
    controls: { bed: 100, nozzle: 300 },
    state: {
      connection: 'online',
      gcode_state: 'RUNNING',
      uploaded_name: 'Orca_test.gcode.3mf',
      nozzle_diameter: 0.4,
      print_error: 0,
      slots,
    },
  };
  const plan = {
    plate: 0,
    printer: 'Bambu Lab P2S 0.4 nozzle',
    model_id: 'N7',
    revision: 1,
    items: [
      {
        plate: 0,
        name: 'Part.gcode',
        weight_g: 24,
        cost: 1.75,
        time: 120,
        materials: [{ filament: 0, type: 'PLA', color: '#118855' }],
        nozzle_diameters: [0.4],
      },
    ],
  };
  const row = {
    id: 'running',
    name: device.state.uploaded_name,
    status: 'running',
    objects: { 22: 'Cube', 44: 'Ring' },
    created: 1000,
    plan,
  };
  const jobs = [
    row,
    { ...row, id: 'first', status: 'queued' },
    { ...row, id: 'next', status: 'queued' },
    { ...row, id: 'past', status: 'finished' },
  ];
  const calls: Record<string, unknown>[] = [];
  for (const [key, value] of Object.entries({
    devices: [device],
    plugin: [],
    setup: { enabled: true, plugin: false, installed: false },
    discover: ['192.168.10.8'],
  }))
    await page.route('**/api/v1/bambu/' + key, (r) => r.fulfill({ json: value }));
  await page.route('**/api/v1/bambu/printers/p2s/library', (r) => {
    if (r.request().method() === 'GET') return r.fulfill({ json: jobs });
    const body = r.request().postDataJSON();
    calls.push(body);
    return r.fulfill({
      json: body.action === 'check' ? { simulated: false, plates: [{ plate: 0, ams_mapping: [1] }] } : true,
    });
  });
  await page.goto('about:blank');
  const png = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 8;
    const c = canvas.getContext('2d')!;
    c.fillStyle = 'rgb(22,0,0)';
    c.fillRect(0, 0, 8, 8);
    return canvas.toDataURL().split(',')[1]!;
  });
  await page.route('**/library/*/*', (r) =>
    r.fulfill({ contentType: 'image/png', body: Buffer.from(png, 'base64') }),
  );
  page.on('dialog', (d) => d.accept());
  await page.goto('/device');
  const progress = page.locator('.progress-panel');
  await expect(progress.getByText(device.state.uploaded_name)).toBeVisible();
  await expect(progress.getByRole('button', { name: 'Pause' })).toBeEnabled();
  await expect(progress.getByRole('button', { name: 'Stop', exact: true })).toBeEnabled();
  await expect(page.locator('.device-spool').first()).toHaveText('PLA');
  await page.getByRole('button', { name: 'Add printer' }).click();
  await page.getByRole('button', { name: '192.168.10.8' }).click();
  await expect(page.getByLabel('IP address', { exact: true })).toHaveValue('192.168.10.8');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Skip objects', exact: true }).click();
  const cube = page.getByLabel('Cube #22');
  await expect(async () => {
    await page.getByLabel('Select objects on plate').click();
    await expect(cube).toBeChecked({ timeout: 300 });
  }).toPass({ timeout: 5000 });
  await page.screenshot({ path: 'test-results/skip-objects.png' });
  await page.getByLabel('Ring #44').check();
  const skip = page.getByRole('button', { name: 'Skip selected objects' });
  await expect(skip).toBeDisabled();
  await page.getByLabel('Ring #44').uncheck();
  await skip.click();
  await expect.poll(() => calls[0]).toMatchObject({ action: 'skip', key: 'running', ids: [22] });
  await page.getByRole('button', { name: 'Print jobs' }).click();
  await expect(page.getByText(/Estimated cost 1.75/)).toBeVisible();
  await page.screenshot({ path: 'test-results/print-jobs.png' });
  await page.getByLabel('Move up').last().click();
  await expect.poll(() => calls[1]).toMatchObject({ action: 'move', key: 'next', before: 'first' });
  await page.getByRole('button', { name: 'Reprint' }).last().click();
  await page.getByRole('button', { name: 'Check mapping' }).click();
  await expect.poll(() => calls[2]).toMatchObject({ action: 'check', key: 'past' });
  await expect(page.getByRole('button', { name: 'Start print' })).toHaveCount(0);
});

test('large indexed meshes remain selectable and share one download across selections', async ({ page }) => {
  const server = await fakeServer(page);
  server.project.objects.push(object('cube.stl', 125, 125, 0));
  const positions = new Float32Array(180000 * 3);
  positions.set(new Float32Array(CUBE, 16, 24));
  const mesh = encodeMesh({ positions, indices: new Uint32Array(CUBE, 16 + 24 * 4) });
  let requests = 0;
  await page.route('**/api/v1/blobs/cube', (r) => {
    requests++;
    return r.fulfill({ body: Buffer.from(mesh), contentType: 'application/octet-stream' });
  });
  await page.goto('/');
  await openMenuOnCube(page);
  await page.keyboard.press('Escape');
  await openMenuOnCube(page);
  expect(requests).toBe(1);
});

test('reload linked files rereads the file after confirmation without another picker', async ({ page }) => {
  const { project } = await fakeServer(page);
  project.objects.push(object('cube.stl', 125, 125, 0));
  await page.addInitScript(() => {
    let opens = 0,
      reads = 0;
    Object.defineProperty(window, 'showOpenFilePicker', {
      value: async () => {
        opens++;
        return [{ getFile: async () => new File([opens + '-' + ++reads], 'cube.stl') }];
      },
    });
  });
  const sent: string[] = [];
  await page.route('**/api/v1/projects/1/import?*', (route) => {
    sent.push(route.request().postDataBuffer()!.toString());
    project.revision++;
    return route.fulfill({ json: project });
  });
  page.on('dialog', (d) => d.accept());
  await page.goto('/');
  const plate = page.locator('.plate-view');
  await expect(plate).toHaveAttribute('data-objects', '1');
  const box = (await plate.boundingBox())!;
  for (const [index, name] of ['Reload All', 'Reload linked files'].entries()) {
    await page.mouse.click(box.x + box.width - 30, box.y + box.height / 2, { button: 'right' });
    await page.getByRole('menuitem', { name, exact: true }).click();
    await expect.poll(() => sent.length).toBe(index + 1);
  }
  expect(sent).toEqual(['1-1', '1-2']);
});

test('recovery retains the latest three successful revisions of an edited project', async ({ page }) => {
  await fakeServer(page);
  await page.route('**/api/v1/projects/1/project.3mf', (r) =>
    r.fulfill({ body: Buffer.from('PK\x03\x04model') }),
  );
  await page.goto('/');
  await page.locator('.plate-view').waitFor();
  for (let i = 0; i < 4; i++) {
    await dropFiles(page, '.plate-area', [{ name: 'version' + i + '.stl', text: 'model' }]);
    await expect(page.locator('.plate-view')).toHaveAttribute('data-objects', String(i + 1));
    await expect(page.locator('.save-status')).toHaveText('Saving…');
    await expect(page.locator('.save-status')).toHaveText('Autosaved');
  }
  await page.goto('/home');
  await expect(page.getByRole('button', { name: 'Download 3MF' })).toHaveCount(3);
  await expect(page.getByText('Revision 5 ·', { exact: false })).toBeVisible();
  await expect(page.getByText('Revision 2 ·', { exact: false })).toHaveCount(0);
  await page.screenshot({ path: 'test-results/recovery-history.png' });
});

test('Bonjour fills Moonraker settings without reusing a key or connecting', async ({ page }) => {
  await fakeServer(page);
  await page.route('**/api/v1/bambu/setup', (r) => r.fulfill({ json: { enabled: true } }));
  await page.route('**/api/v1/bambu/devices', (r) => r.fulfill({ json: [] }));
  await page.route('**/api/v1/printers/discover', (r) =>
    r.fulfill({ json: [{ ip: '192.168.3.8', name: 'Workshop', port: 7126 }] }),
  );
  await page.goto('/device');
  await page.getByRole('button', { name: 'Add printer' }).click();
  await page.getByLabel('Connection method').selectOption('moonraker');
  const dialog = page.getByRole('dialog', { name: 'Add printer' });
  await dialog.locator('[name=code]').fill('previous');
  await dialog.getByRole('button', { name: /Workshop/ }).click();
  await expect(dialog.locator('[name=code]')).toHaveValue('');
  await expect(dialog.locator('[name=ip]')).toHaveValue('192.168.3.8');
  await expect(dialog.locator('[name=port]')).toHaveValue('7126');
  await page.screenshot({ path: 'test-results/bonjour.png' });
});

test('printer interfaces open only on distinct proxy hosts', async ({ page }) => {
  await fakeServer(page);
  await page.route('**/printer-interfaces.json', (r) =>
    r.fulfill({
      json: [
        { name: 'Unsafe', origin: 'http://127.0.0.1:8000' },
        { name: 'Mainsail', origin: 'https://printer.example' },
      ],
    }),
  );
  await page.route('https://printer.example/**', (r) =>
    r.fulfill({ contentType: 'text/html', body: '<p>Ready</p>' }),
  );
  await page.goto('/device');
  await expect(page.getByRole('button', { name: 'Unsafe' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Mainsail' }).click();
  await expect(page.frameLocator('iframe[title=Mainsail]').getByText('Ready')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('.printer-window')).toHaveCount(0);
});

test('plugin pages exchange JSON in an opaque sandbox', async ({ page }) => {
  await fakeServer(page);
  await page.route('**/api/v1/pages', (r) => {
    if (r.request().method() === 'POST') {
      expect(r.request().postDataJSON()).toEqual({ name: 'Demo', data: { n: 2 } });
      return r.fulfill({ json: [4] });
    }
    return r.fulfill({
      json: [
        {
          name: 'Demo',
          html: '<button onclick="orca.postMessage({n:2})">Double</button><output></output><script>orca.onMessage(v=>document.querySelector("output").textContent=v)</script>',
        },
      ],
    });
  });
  await page.goto('/home');
  await page.getByRole('button', { name: 'OrcaSlicer', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Plugin pages' }).click();
  const frame = page.frameLocator('iframe[title=Demo]');
  await frame.getByText('Double').click();
  await expect(frame.locator('output')).toHaveText('4');
  expect(await frame.locator('body').evaluate(() => window.origin)).toBe('null');
});

test('updating the installed plugin requires separate consent', async ({ page }) => {
  await fakeServer(page);
  await page.route('**/api/v1/bambu/setup', (r) =>
    r.fulfill({ json: { enabled: true, plugin: true, installed: true } }),
  );
  await page.route('**/api/v1/bambu/devices', (r) => r.fulfill({ json: [] }));
  let calls = 0;
  await page.route('**/api/v1/bambu/install', (r) => {
    expect(r.request().postDataJSON()).toEqual({ consent: true, update: true });
    calls++;
    return r.fulfill({ json: true });
  });
  await page.goto('/device');
  await page.getByRole('button', { name: 'Add printer' }).click();
  await page.getByLabel('Connection method').selectOption('plugin');
  const button = page.getByRole('button', { name: 'Update plug-in' });
  page.once('dialog', (d) => d.dismiss());
  await button.click();
  expect(calls).toBe(0);
  page.once('dialog', (d) => d.accept());
  await button.click();
  await expect(page.getByText(/Plug-in updated/)).toBeVisible();
  expect(calls).toBe(1);
});

test('desktop Moonraker connection submits only the trusted preset name', async ({ page }) => {
  await fakeServer(page);
  await page.route('**/api/v1/bambu/setup', (r) => r.fulfill({ json: { enabled: true } }));
  await page.route('**/api/v1/bambu/devices', (r) => r.fulfill({ json: [] }));
  await page.route('**/api/v1/printers/physical', (r) =>
    r.fulfill({ json: [{ name: 'Bench', ip: '192.168.3.8', port: 7126, https: true }] }),
  );
  await page.route('**/api/v1/bambu/printers', (r) => {
    expect(r.request().postDataJSON()).toEqual({ physical: 'Bench' });
    return r.fulfill({ status: 201, json: { id: 'saved' } });
  });
  await page.goto('/device');
  await page.getByRole('button', { name: 'Add printer' }).click();
  await page.getByLabel('Connection method').selectOption('moonraker');
  await page.getByRole('button', { name: /Connect.*Bench.*https/ }).click();
  await expect(page.getByRole('dialog', { name: 'Add printer' })).toHaveCount(0);
});

test('editing a Moonraker connection retains its ID and uses the selected preset', async ({ page }) => {
  await fakeServer(page);
  await page.route('**/api/v1/bambu/setup', (r) => r.fulfill({ json: { enabled: true } }));
  await page.route('**/api/v1/bambu/devices', (r) =>
    r.fulfill({
      json: [
        {
          id: 'saved',
          name: 'Lab',
          transport: 'moonraker',
          model_id: 'moonraker',
          revision: 1,
          simulated: false,
          state: { connection: 'online', gcode_state: 'IDLE' },
        },
      ],
    }),
  );
  await page.route('**/api/v1/printers/physical', (r) =>
    r.fulfill({ json: [{ name: 'Bench', ip: '192.168.3.8', port: 7126, https: true }] }),
  );
  await page.route('**/api/v1/bambu/printers', (r) => {
    expect(r.request().postDataJSON()).toEqual({ physical: 'Bench', replace: 'saved' });
    return r.fulfill({ status: 201, json: { id: 'saved' } });
  });
  await page.goto('/device');
  await page.locator('summary').filter({ hasText: 'Lab' }).click();
  await page.getByRole('button', { name: 'Edit · Lab' }).click();
  await expect(page.getByLabel('Connection method')).toBeDisabled();
  await page.getByRole('button', { name: /Connect.*Bench.*https/ }).click();
  await expect(page.getByRole('dialog', { name: 'Edit' })).toHaveCount(0);
});

test('installed scripts require a deliberate run and show the result as text', async ({ page }) => {
  await fakeServer(page);
  let runs = 0;
  await page.route('**/api/v1/pages', (r) => {
    if (r.request().method() === 'POST') {
      expect(r.request().postDataJSON()).toEqual({ name: 'Report', data: { action: 'execute' } });
      runs++;
      return r.fulfill({ json: [{ status: 'Success', message: '<b>Complete</b>' }] });
    }
    return r.fulfill({ json: [{ name: 'Report', script: true, html: '' }] });
  });
  await page.goto('/home');
  await page.getByRole('button', { name: 'OrcaSlicer', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Plugin pages' }).click();
  const button = page.getByRole('button', { name: 'Run script' });
  await expect(button).toBeVisible();
  expect(runs).toBe(0);
  await button.click();
  await expect(page.getByText('<b>Complete</b>')).toBeVisible();
  expect(runs).toBe(1);
  await page.screenshot({ path: 'test-results/scripts.png' });
});

test('global plate type offers supported surfaces and updates the current workspace', async ({ page }) => {
  await fakeServer(page);
  const bed = { ...PRESETS.bed, selected: 'Cool Plate' };
  await page.route('**/api/v1/presets', (route) => route.fulfill({ json: { ...PRESETS, bed } }));
  await page.route('**/api/v1/presets/bed', (route) => {
    expect(route.request().headers()['x-orca-project']).toBe('1');
    expect(route.request().postDataJSON()).toEqual({
      printer: PRESETS.printer.selected,
      surface: 'Textured PEI Plate',
    });
    bed.selected = 'Textured PEI Plate';
    return route.fulfill({ json: { ...PRESETS, bed } });
  });
  await page.goto('/');
  const type = page.getByRole('combobox', { name: 'Plate type', exact: true });
  await expect(type).toHaveValue('Cool Plate');
  await expect(type.locator('option')).toHaveCount(2);
  await type.selectOption('Textured PEI Plate');
  await expect(type).toHaveValue('Textured PEI Plate');
});

test('browser preferences persist shortcuts and convert inch edits to millimetres', async ({ page }) => {
  const server = await fakeServer(page);
  server.project.undo = 'Delete Object';
  server.project.objects.push(object('cube.stl', 125, 125, 0));
  await page.goto('/');
  await page.getByRole('button', { name: 'OrcaSlicer', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Preferences' }).click();
  const prefs = page.getByRole('dialog', { name: 'Preferences' });
  await prefs.getByLabel('Units').selectOption('in');
  await prefs.getByText('Keyboard shortcuts', { exact: true }).click();
  const key = prefs.getByLabel('undo', { exact: true });
  await key.press('Control+y');
  await expect(prefs.getByRole('alert')).toBeVisible();
  await key.press('Control+;');
  await prefs.getByLabel('gizmo move', { exact: true }).press('7');
  await expect(key).toHaveValue('Ctrl+;');
  await page.reload();
  await expect(page.getByRole('button', { name: /^Undo/ })).toBeEnabled({ timeout: 15000 });
  const search = page.getByRole('searchbox').first();
  await search.press('Control+;');
  expect(server.ops).toEqual([]);
  await search.blur();
  await page.keyboard.press('Control+;');
  await expect.poll(() => server.ops).toEqual([{ op: 'undo' }]);
  await openMenuOnCube(page);
  await page.keyboard.press('Escape');
  await page.keyboard.press('7');
  const position = page.getByRole('textbox', { name: 'Position X' });
  await expect(position).toHaveValue('4.92');
  await position.fill('1');
  await position.press('Enter');
  await expect.poll(() => server.ops.at(-1)).toMatchObject({ position: [25.4, 125, 10] });
  const instance = server.project.objects[0]!.instances[0]!;
  instance.offset = [25.4, 125, 10];
  instance.transform = at(25.4, 125);
  instance.bbox = { min: [15.4, 115, 0], max: [35.4, 135, 20] };
  const before = server.project.revision;
  await page.getByRole('button', { name: 'OrcaSlicer', exact: true }).click();
  await page.getByRole('menuitem', { name: 'Preferences' }).click();
  await prefs.getByLabel('Units').selectOption('mm');
  await page.goto('/prepare');
  await expect(page.getByRole('img', { name: /250 × 250 × 250 mm/ })).toHaveAttribute('data-objects', '1', {
    timeout: 15000,
  });
  await page.keyboard.press('Control+a');
  await page.keyboard.press('7');
  await expect(position).toHaveValue('25.40');
  expect(server.project.revision).toBe(before);
  expect(server.sliceRequests()).toBe(0);
});

test('File Plugins lists worker failures without hiding available scripts', async ({ page }) => {
  await fakeServer(page);
  await page.route('**/api/v1/pages', (r) =>
    r.fulfill({
      json: [
        { name: 'broken.py', html: '', failed: true, source: 'broken.py' },
        { name: 'Report', version: '2.0', source: 'report.py', script: true, html: '' },
      ],
    }),
  );
  await page.goto('/home');
  await page.getByRole('button', { name: 'OrcaSlicer', exact: true }).click();
  await page.getByRole('menuitem', { name: 'File', exact: true }).hover();
  await page.getByRole('menuitem', { name: 'Plugins', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Plugin pages' });
  await expect(dialog.getByRole('alert')).toHaveText('Load failed');
  await expect(dialog.getByRole('link')).toHaveAttribute(
    'href',
    'https://cloud.orcaslicer.com/app/plugins/plugin-hub',
  );
  await dialog.getByRole('combobox').selectOption('1');
  await expect(dialog).toContainText('report.py');
  await expect(dialog).toContainText('2.0');
  await expect(dialog.getByRole('button', { name: 'Run script' })).toBeVisible();
});

test('exports individual object meshes at a single project revision', async ({ page }) => {
  const server = await fakeServer(page);
  server.project.objects.push(object('a.stl', 125, 125, 0), object('b.stl', 85, 85, 1));
  const requests: unknown[] = [];
  await page.route('**/mesh-export', (route) => {
    requests.push(route.request().postDataJSON());
    return route.fulfill({ body: 'mesh', contentType: 'application/octet-stream' });
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'OrcaSlicer', exact: true }).click();
  await page.getByRole('menuitem', { name: 'File', exact: true }).hover();
  await page.getByRole('menuitem', { name: /Export STL/ }).click();
  const dialog = page.getByRole('dialog', { name: 'Export' });
  await dialog.getByRole('combobox').selectOption({ label: 'Export as DRCs' });
  const pending = page.waitForEvent('download');
  await dialog.getByRole('button', { name: 'Export' }).click();
  expect((await pending).suggestedFilename()).toMatch(/\.zip$/);
  expect(requests).toEqual(
    [0, 1].map((object) => ({ object, format: 'drc', revision: server.project.revision })),
  );
});

test('reviews a filament migration before confirming the displayed profiles', async ({ page }) => {
  await fakeServer(page);
  const profiles = [{ preset: 'Legacy', parent: 'Generic PETG', printers: ['MyKlipper 0.6 nozzle'] }];
  const calls: unknown[] = [];
  await page.route('**/presets/migrate-filaments', (r) => {
    const body = r.request().postDataJSON();
    calls.push(body);
    return r.fulfill({ json: { profiles, failed: [], backup: body.confirm ? 'migration.zip' : undefined } });
  });
  await page.goto('/home');
  await page.getByRole('button', { name: 'OrcaSlicer', exact: true }).click();
  await page.getByRole('menuitem', { name: 'File', exact: true }).hover();
  await page.getByRole('menuitem', { name: 'Migrate Filament Presets' }).click();
  const dialog = page.getByRole('dialog', { name: 'Migrate Filament Presets' });
  await expect(dialog).toContainText('Legacy (based on Generic PETG)');
  await expect(dialog).toContainText('MyKlipper 0.6 nozzle');
  expect(calls).toEqual([{}]);
  await dialog.getByRole('button', { name: 'Migrate Filament Presets' }).click();
  await expect(dialog.getByRole('status')).toContainText('migration.zip');
  expect(calls).toEqual([{}, { confirm: profiles }]);
});

test('model link paste downloads only checked files into one new project', async ({ page }) => {
  const server = await fakeServer(page);
  const downloads: string[] = [];
  const creates: string[] = [];
  const imports: string[] = [];
  await page.route('**/api/v1/model-links', (r) => {
    const data = r.request().postDataJSON();
    expect(data.site).toBe('printables');
    expect(data.id).toBe('123');
    if (data.action === 'list')
      return r.fulfill({
        json: {
          title: 'Parts',
          files: ['base.stl', 'cap.obj', 'notes.txt', 'lid.3mf'].map((name, i) => ({
            id: String(i + 1),
            name,
          })),
        },
      });
    downloads.push(data.file);
    return r.fulfill({ body: 'mesh', contentType: 'application/octet-stream' });
  });
  const next = { ...server.project, id: '2', name: 'Parts' };
  await page.route('**/api/v1/projects', (r) => {
    if (r.request().method() !== 'POST') return r.fallback();
    creates.push(r.request().postDataJSON().name);
    return r.fulfill({ json: next });
  });
  await page.route('**/api/v1/projects/2', (r) => r.fulfill({ json: next }));
  await page.route('**/api/v1/projects/2/import?*', (r) => {
    imports.push(new URL(r.request().url()).searchParams.get('filename')!);
    return r.fulfill({ json: next });
  });
  await page.goto('/home');
  await expect(page.getByRole('button', { name: 'OrcaSlicer', exact: true })).toBeVisible();
  await page.evaluate(() => {
    const clipboardData = new DataTransfer();
    clipboardData.setData('text/plain', 'https://www.printables.com/model/123-test/files');
    window.dispatchEvent(new ClipboardEvent('paste', { clipboardData }));
  });
  const dialog = page.getByRole('dialog', { name: 'Import from link' });
  await dialog.getByLabel('cap.obj').uncheck();
  await expect(dialog.getByText('notes.txt')).toHaveCount(0);
  await dialog.getByRole('button', { name: 'Import (2)' }).click();
  await expect(page).toHaveURL(/\/prepare$/);
  expect(creates).toEqual(['Parts']);
  expect(downloads).toEqual(['1', '4']);
  expect(imports).toEqual(['base.stl', 'lid.3mf']);
  expect(server.imported).toEqual([]);
});

test('model link shows public plate images without downloading protected profiles', async ({ page }) => {
  await fakeServer(page);
  const actions: string[] = [];
  const files = ['4373116', '4380864'].map((id) => ({
    id,
    name: id + '.3mf',
    preview: 'https://makerworld.bblmw.com/makerworld/' + id + '.png',
  }));
  await page.route('**/api/v1/model-links', (r) => {
    actions.push(r.request().postDataJSON().action);
    return r.fulfill({ json: { files } });
  });
  await page.route('https://makerworld.bblmw.com/**', (r) => {
    expect(r.request().headers().referer).toBeUndefined();
    return r.fulfill({
      contentType: 'image/png',
      body: Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M/wHwAF/gL+X2NDWQAAAABJRU5ErkJggg==',
        'base64',
      ),
    });
  });
  await page.goto('/project');
  await page.getByRole('button', { name: 'Import from link' }).click();
  const dialog = page.locator('dialog.model-link');
  await dialog.getByRole('textbox').fill('https://makerworld.com/en/models/3794082-train#profileId-4373116');
  await expect(dialog.locator('.link-preview img')).toHaveCount(2);
  await dialog.locator('.link-preview').last().click();
  await expect(dialog.locator('.link-preview').last()).toHaveAttribute('aria-expanded', 'true');
  await expect(dialog.getByLabel('4373116.3mf')).toBeChecked();
  await expect(dialog.getByLabel('4380864.3mf')).not.toBeChecked();
  expect(actions).toEqual(['list']);
});

test('model link preview enlarges independently of selection and reuses the download', async ({ page }) => {
  await fakeServer(page);
  await page.setViewportSize({ width: 390, height: 844 });
  let downloads = 0;
  await page.route('**/api/v1/model-links', (r) => {
    if (r.request().postDataJSON().action === 'list')
      return r.fulfill({ json: { title: 'Parts', files: [{ id: '1', name: 'base.stl' }] } });
    downloads++;
    return r.fulfill({ body: 'model', contentType: 'application/octet-stream' });
  });
  await page.route('**/api/v1/model-preview/stl', (r) => {
    expect(r.request().postData()).toBe('model');
    return r.fulfill({ body: Buffer.from(CUBE), contentType: 'application/octet-stream' });
  });
  await page.goto('/project');
  await page.getByRole('button', { name: 'Import from link' }).click();
  const dialog = page.locator('dialog.model-link');
  await dialog.getByRole('textbox').fill('https://www.printables.com/model/123-test/files');
  const box = dialog.getByLabel('base.stl');
  await box.uncheck();
  expect(downloads).toBe(0);
  const preview = dialog.locator('.link-preview');
  await preview.click();
  await expect(preview.locator('img')).toBeVisible();
  await preview.click();
  await expect(preview).toHaveAttribute('aria-expanded', 'true');
  await expect(box).not.toBeChecked();
  await preview.click();
  await box.check();
  await page.route('**/api/v1/projects', (r) =>
    r.request().method() === 'POST' ? r.fulfill({ status: 422, json: { message: 'Stopped' } }) : r.fallback(),
  );
  await dialog.getByRole('button', { name: 'Import (1)' }).click();
  await expect(dialog.getByRole('alert')).toBeVisible();
  expect(downloads).toBe(1);
});

test('model link sign-in verifies a code and scopes the session to MakerWorld', async ({ page }) => {
  await fakeServer(page);
  const calls: Record<string, string>[] = [];
  await page.route('**/api/v1/model-links', (r) => {
    const data = r.request().postDataJSON();
    calls.push(data);
    if (data.action === 'connect')
      return r.fulfill({
        json: data.code
          ? { state: 'connected', session: 'handle' }
          : { state: 'email', session: 'challenge' },
      });
    return r.fulfill({
      json: {
        title: 'Box',
        files: [
          { id: '45', name: 'Default.3mf' },
          { id: '46', name: 'Fine.3mf' },
        ],
      },
    });
  });
  await page.goto('/project');
  await page.getByRole('button', { name: 'Import from link' }).click();
  const dialog = page.getByRole('dialog', { name: 'Import from link' });
  await dialog.getByRole('textbox').fill('https://makerworld.com/en/models/123-box#profileId-46');
  await expect(dialog.getByLabel('Fine.3mf')).toBeChecked();
  await expect(dialog.getByLabel('Default.3mf')).not.toBeChecked();
  await dialog.locator('summary').click();
  await dialog.getByLabel('Email', { exact: true }).fill('owner@example.com');
  await dialog.getByLabel('Password', { exact: true }).fill('test-password');
  await dialog.getByRole('button', { name: 'Sign in' }).click();
  await dialog.getByLabel(/Verification code/).fill('001234');
  await dialog.getByRole('button', { name: 'Sign in' }).click();
  await expect
    .poll(() => calls.at(-1))
    .toMatchObject({ site: 'makerworld', action: 'list', session: 'handle' });
  expect(calls.filter((c) => c.password)).toHaveLength(1);
  expect(calls.find((c) => c.code)).toMatchObject({ session: 'challenge', code: '001234' });
  expect(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))).not.toContain(
    'test-password',
  );
  await dialog.locator('summary').click();
  await dialog.getByRole('button', { name: 'Disconnect' }).click();
  await expect.poll(() => calls.some((c) => c.action === 'disconnect' && c.session === 'handle')).toBe(true);
});

test('model link resumes the chosen MakerWorld download after Bambu verification', async ({ page }) => {
  const { project } = await fakeServer(page);
  const downloads: string[] = [];
  await page.route('**/api/v1/model-links', (r) => {
    const data = r.request().postDataJSON();
    if (data.action === 'connect')
      return r.fulfill({
        json: data.code ? { state: 'connected', session: 'active' } : { state: 'email', session: 'pending' },
      });
    if (data.action === 'download') {
      expect(data.session).toBe('active');
      downloads.push(data.file);
      return r.fulfill({ body: 'mesh', contentType: 'application/octet-stream' });
    }
    return r.fulfill({
      json: {
        title: 'Train',
        files: [
          { id: '1', name: 'Five.3mf' },
          { id: '2', name: 'Four.3mf' },
        ],
      },
    });
  });
  const next = { ...project, id: '2' };
  await page.route('**/api/v1/projects', (r) =>
    r.request().method() === 'POST' ? r.fulfill({ json: next }) : r.fallback(),
  );
  await page.route('**/api/v1/projects/2', (r) => r.fulfill({ json: next }));
  await page.route('**/api/v1/projects/2/import?*', (r) => r.fulfill({ json: next }));
  await page.goto('/project');
  await page.getByRole('button', { name: 'Import from link' }).click();
  const dialog = page.locator('dialog.model-link');
  await dialog.getByRole('textbox').fill('https://makerworld.com/en/models/3794082-train#profileId-1');
  await dialog.getByLabel('Five.3mf').uncheck();
  await dialog.getByLabel('Four.3mf').check();
  await dialog.getByRole('button', { name: 'Import (1)' }).click();
  await dialog.getByLabel('Email', { exact: true }).fill('test@example.com');
  await dialog.getByLabel('Password', { exact: true }).fill('test-password');
  await dialog.locator('form button[type=submit]').click();
  await dialog.getByLabel(/Verification code/).fill('001234');
  expect(downloads).toEqual([]);
  await dialog.locator('form button[type=submit]').click();
  await expect(page).toHaveURL(/\/prepare$/);
  expect(downloads).toEqual(['2']);
});

test('model link handles a site challenge and rolls back a failed ZIP import', async ({ page }) => {
  const { project } = await fakeServer(page);
  await page.route('**/api/v1/model-links', (r) =>
    r.fulfill({ status: 502, json: { error: 'provider', message: 'unavailable' } }),
  );
  await page.route('**/api/v1/projects', (r) =>
    r.request().method() === 'POST' ? r.fulfill({ json: { ...project, id: '2' } }) : r.fallback(),
  );
  const ops: string[] = [];
  await page.route('**/api/v1/projects/2/import?*', (r) => {
    ops.push('import');
    return ops.length === 1
      ? r.fulfill({ json: { ...project, id: '2' } })
      : r.fulfill({ status: 422, json: { message: 'Bad mesh' } });
  });
  await page.route('**/api/v1/projects/2', (r) => {
    ops.push(r.request().method());
    return r.fulfill({ json: {} });
  });
  await page.goto('/home');
  await page.getByRole('button', { name: 'OrcaSlicer', exact: true }).click();
  await page.getByRole('menuitem', { name: 'File', exact: true }).hover();
  await page.getByRole('menuitem', { name: 'Import from link' }).click();
  const dialog = page.getByRole('dialog', { name: 'Import from link' });
  await dialog.getByRole('textbox').fill('https://www.thingiverse.com/thing:763622');
  await expect(dialog.getByRole('alert')).toBeVisible();
  const zip = zipSync({
    'files/a.stl': strToU8('a'),
    'files/b.stl': strToU8('b'),
    'readme.txt': strToU8('note'),
  });
  await dialog
    .locator('input[type=file]')
    .setInputFiles({ name: 'parts.zip', mimeType: 'application/zip', buffer: Buffer.from(zip) });
  await dialog.getByRole('button', { name: 'Import (2)' }).click();
  await expect(dialog.getByRole('alert')).toContainText('Bad mesh');
  expect(ops).toEqual(['import', 'import', 'DELETE']);
  await expect(page).toHaveURL(/\/home$/);
});

test('Orca Cloud preview leaves local profiles alone until import and expires cleanly', async ({ page }) => {
  await fakeServer(page);
  let imports = 0;
  let pulls = 0;
  await page.route('**/api/v1/presets/bundle', (r) => {
    imports++;
    return r.fulfill({ json: { imported: 1, skipped: 0 } });
  });
  await page.route('**/api/v1/extensions', (r) => {
    const body = r.request().postDataJSON();
    const json =
      body.action === 'list'
        ? { plugins: [] }
        : body.action === 'connect'
          ? { session: 'test' }
          : body.action === 'subscriptions'
            ? { subscriptions: [{ id: 'p', name: 'Example extension', version: '1' }] }
            : body.action === 'pull'
              ? ++pulls === 1
                ? { profiles: [{ name: 'Cloud PLA' }] }
                : { error: 'expired' }
              : {};
    return r.fulfill({ json });
  });
  await page.goto('/home');
  await page.getByRole('button', { name: 'OrcaSlicer', exact: true }).click();
  await page.getByRole('menuitem', { name: 'File', exact: true }).hover();
  await page.getByRole('menuitem', { name: 'Plugins', exact: true }).click();
  const modal = page.getByRole('dialog', { name: 'Plugin pages' });
  await modal.getByText(/Manage plugins/).click();
  await modal.getByLabel(/Access token/).fill('example');
  await modal.getByRole('button', { name: 'Sign in' }).click();
  await expect(modal.getByText(/Example extension/)).toBeVisible();
  await modal.getByRole('button', { name: 'Sync Presets' }).click();
  await modal.getByLabel('Cloud PLA').check();
  await modal.locator('fieldset fieldset').getByRole('button', { name: 'Close' }).click();
  expect(imports).toBe(0);
  await modal.getByRole('button', { name: 'Sync Presets' }).click();
  await expect(modal.getByText('Sign in again.')).toBeVisible();
  await expect(modal.getByLabel(/Access token/)).toHaveValue('');
  expect(imports).toBe(0);
});

test('advanced editing exposes dovetail fit and adaptive layer quality', async ({ page }) => {
  const server = await fakeServer(page);
  server.project.objects.push(object('cube.stl', 125, 125, 0));
  await page.goto('/');
  await openMenuOnCube(page);
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Cut', exact: true }).click();
  await page.getByRole('combobox', { name: 'Cut mode' }).selectOption('1');
  await expect(page.getByText(/plane marks the center/)).toBeVisible();
  await page.screenshot({ path: 'test-results/dovetail.png' });
  await page.getByRole('button', { name: 'Variable layer height', exact: true }).click();
  const panel = page.getByRole('region', { name: 'Variable layer height' });
  await panel.getByRole('combobox').selectOption('adaptive');
  await panel.getByRole('spinbutton', { name: 'Quality' }).fill('0.8');
  await panel.getByRole('button', { name: 'Apply' }).click();
  expect(server.ops).toEqual([
    expect.objectContaining({ op: 'object.edit', action: 'adaptive', quality: 0.8 }),
  ]);
});
