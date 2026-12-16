import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';

import { expect, type Page } from '@playwright/test';

import { encodeMesh } from '../src/prepare/meshBlob';
import { fakeConfigs, fakeSettings, KLIPPER_CARD } from './fakeSettings';

/** The toolpaths of a slice of tests/data/20mm_cube.obj (fixtures/README.md). */
export const CUBE_TOOLPATHS = gunzipSync(
  readFileSync(new URL('./fixtures/20mm_cube.toolpaths.gz', import.meta.url)),
);

const preset = (name: string) => ({ name, label: name, vendor: 'Custom Printer', kind: 'system' });

export const PRESETS = {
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
      [200, 0],
      [200, 200],
      [0, 200],
    ],
    exclude: [],
    types: ['Cool Plate', 'Textured PEI Plate'],
    types_selectable: true,
    height: 250,
  },
};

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

/** The cube of the toolpaths, where they put it. */
const CUBE_OBJECT = {
  id: 1,
  name: '20mm_cube.obj',
  volumes: [{ id: 2, name: '20mm_cube.obj', type: 'part', mesh: 'cube', transform: IDENTITY, extruder: 1 }],
  instances: [
    {
      id: 3,
      transform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 100, 100, 10, 1],
      plate: 0,
      inside: true,
      printable: true,
      bbox: { min: [90, 90, 0], max: [110, 110, 20] },
    },
  ],
};

/** How many lines the fake G-code has: more than the toolpaths' G-code ids. */
export const GCODE_LINES = 100000;

/** Line n of the fake G-code, from 1: a move with a comment every tenth line, a long one every 25th. */
export function gcodeLine(n: number): string {
  if (n % 25 === 0)
    return `; a comment longer than the G-code window shows, at line ${n}, cut at 55 characters`;
  return `G1 X${(n % 200) / 10} Y20.5 E.0123${n % 10 === 0 ? ' ; line ' + n : ''}`;
}

export const SLICE_RESULT = {
  state: 'done',
  stale: false,
  project: '1',
  plate: 0,
  revision: 1,
  gcode_name: '20mm_cube_plate_1.gcode',
  gcode_size: 400000,
  gcode_lines: GCODE_LINES,
  toolpaths_size: CUBE_TOOLPATHS.length,
  print_time: 1563,
  // The printer has a stealth mode, which takes longer.
  time_modes: [
    { time: 1563, prepare_time: 0.79 },
    { time: 1876, prepare_time: 0.79 },
  ],
  layers: 100,
  gcode_warnings: [] as { kind: string; layer?: number; height?: number; objects?: string[] }[],
  printable: true,
  filament_used_mm: 3612,
  filament_weight_g: 10.77,
  filament_cost: 0.27,
  // The legend's statistics, consistent with the totals above (the server's SliceService::legend_statistics).
  legend: {
    roles: [
      { role: 1, used_m: 1.08, used_g: 3.22 },
      { role: 2, used_m: 0.72, used_g: 2.15 },
      { role: 4, used_m: 1.21, used_g: 3.61 },
      { role: 5, used_m: 0.21, used_g: 0.63 },
      { role: 6, used_m: 0.17, used_g: 0.51 },
      { role: 10, used_m: 0.06, used_g: 0.18 },
      { role: 15, used_m: 0.12, used_g: 0.36 },
      { role: 16, used_m: 0.04, used_g: 0.11 },
    ],
    travel_distance_mm: 3473.75,
    travel_moves: 1250,
    prepare_time: 0.79,
    filament_changes: 0,
    extruder_changes: 0,
    filaments: [{ filament: 0, model: [3.612, 10.77], support: null, flushed: null, tower: null }],
  },
  layer_codes: { pause_gcode: 'PAUSE', template_gcode: '', by_object: false },
};

type CustomGCodes = {
  mode?: string;
  gcodes: { print_z: number; type: string; extruder: number; color?: string; extra?: string }[];
};

/**
 * A fake orca-server with one project. `objects`: whether the plate has the cube on it; `sliced`:
 * whether the plate has a current slice at first.
 */
export async function fakePreviewServer(page: Page, { objects = true, sliced = true } = {}) {
  const state = {
    sliced,
    sliceRequests: 0,
    toolpathRequests: 0,
    lineRequests: 0,
    result: { ...SLICE_RESULT },
    /** The bodies of PUT …/custom_gcodes, in order. */
    codePuts: [] as CustomGCodes[],
  };
  const project = {
    id: '1',
    name: 'Untitled',
    revision: 1,
    plates: [{ index: 0, offset: [0, 0], custom_gcodes: { mode: '', gcodes: [] } as CustomGCodes }],
    objects: objects ? [CUBE_OBJECT] : [],
  };

  await page.route('**/api/v1/health', (route) =>
    route.fulfill({ json: { status: 'ok', app: 'OrcaSlicer', version: '2.6.0-dev', api: 'v1' } }),
  );
  await page.route('**/api/v1/presets', (route) => route.fulfill({ json: PRESETS }));
  await fakeSettings(page, fakeConfigs());
  await page.route('**/api/v1/jobs', (route) => route.fulfill({ json: { jobs: [] } }));
  await page.route('**/api/v1/projects', (route) =>
    route.fulfill({ json: { projects: [{ id: '1', name: project.name, revision: project.revision }] } }),
  );
  await page.route('**/api/v1/projects/1', (route) => route.fulfill({ json: project }));
  await page.route('**/api/v1/blobs/cube', (route) =>
    route.fulfill({ body: Buffer.from(CUBE), contentType: 'application/octet-stream' }),
  );
  // A change of the layer codes makes the slice stale, as the server's SliceService::result() says.
  await page.route('**/api/v1/projects/1/plates/1/custom_gcodes', (route) => {
    const codes = route.request().postDataJSON() as CustomGCodes;
    state.codePuts.push(codes);
    project.plates[0]!.custom_gcodes = codes;
    project.revision += 1;
    state.result = { ...state.result, stale: true };
    return route.fulfill({ json: project });
  });
  await page.route('**/api/v1/projects/1/plates/1/slice', (route) => {
    if (route.request().method() === 'POST') {
      state.sliceRequests += 1;
      return route.fulfill({ status: 202, json: { job: '7' } });
    }
    return route.fulfill({ json: state.sliced ? state.result : { state: 'none' } });
  });
  await page.route('**/api/v1/projects/1/plates/1/toolpaths', (route) => {
    state.toolpathRequests += 1;
    return state.sliced
      ? route.fulfill({ body: CUBE_TOOLPATHS, contentType: 'application/octet-stream' })
      : route.fulfill({
          status: 404,
          json: { error: 'not_sliced', message: 'The plate has not been sliced.' },
        });
  });

  await page.route('**/api/v1/projects/1/plates/1/gcode/lines?*', (route) => {
    state.lineRequests += 1;
    const query = new URL(route.request().url()).searchParams;
    const from = Number(query.get('from') ?? 1);
    const count = Math.min(Number(query.get('count') ?? 1000), 1000);
    const lines = [];
    for (let n = from; n < from + count && n <= GCODE_LINES; ++n) lines.push(gcodeLine(n));
    return route.fulfill({ json: { total: GCODE_LINES, from, lines } });
  });

  let send: ((message: object) => void) | null = null;
  await page.routeWebSocket('**/api/v1/events', (ws) => {
    send = (message) => ws.send(JSON.stringify(message));
    send({ seq: 0, type: 'hello', data: { resync: false } });
  });
  let seq = 0;
  const emit = async (type: string, data: object) => {
    await expect.poll(() => send !== null).toBe(true);
    send!({ seq: ++seq, type, data });
  };
  const job = (jobState: string, percent: number) => ({
    id: '7',
    kind: 'slice',
    info: { project: '1', plate: 0 },
    state: jobState,
    percent,
    message: '',
    warnings: [],
    created: 1,
  });

  return {
    state,
    project,
    /** The slice job runs, at `percent`. */
    progress: (percent: number) => emit('job.started', job('running', percent)),
    /** The slice job ends: the plate is sliced. */
    finish: async () => {
      state.sliced = true;
      await emit('job.finished', job('done', 100));
    },
  };
}

/** The canvas of the Preview tab, once its viewer is ready. */
export async function toolpathCanvas(page: Page) {
  const canvas = page.locator('.toolpath-view');
  await expect(canvas).toHaveAttribute('data-ready', 'true', { timeout: 30000 });
  return canvas;
}

/**
 * The share of the canvas's pixels that are coloured (not the greys of the background and the bed),
 * read from the drawn frame.
 */
export function colouredShare(page: Page): Promise<number> {
  return page.evaluate(async () => {
    const host = document.querySelector('.toolpath-view, .plate-view') as HTMLElement & {
      snapshot(): string;
    };
    const image = new Image();
    image.src = host.snapshot();
    await image.decode();
    const canvas = new OffscreenCanvas(image.width, image.height);
    const ctx = canvas.getContext('2d')!;
    ctx.drawImage(image, 0, 0);
    const data = ctx.getImageData(0, 0, image.width, image.height).data;
    let coloured = 0;
    for (let i = 0; i < data.length; i += 4) {
      const max = Math.max(data[i]!, data[i + 1]!, data[i + 2]!);
      const min = Math.min(data[i]!, data[i + 1]!, data[i + 2]!);
      if (max - min > 60) coloured += 1;
    }
    return coloured / (data.length / 4);
  });
}
