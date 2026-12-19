import { expect, test, type Page } from './session';

import { strToU8, zipSync } from 'fflate';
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

const preset = (name: string, vendor: string, label = name) => ({
  name,
  label,
  vendor,
  kind: 'system' as 'system' | 'user',
});

const PRINTERS = [
  preset('MyKlipper 0.4 nozzle', 'Custom Printer'),
  preset('MyKlipper 0.6 nozzle', 'Custom Printer'),
];
const AQUILA = preset('Voxelab Aquila X2 0.4 nozzle', 'Voxelab');

const BAMBU = [preset('Bambu Lab X1 Carbon 0.4 nozzle', 'BBL'), preset('Bambu Lab P1S 0.4 nozzle', 'BBL')];

/** A fake orca-server holding the preset state the way the real one changes it. */
async function fakeServer(page: Page) {
  const configs = fakeConfigs();
  const state = {
    printer: { ...KLIPPER_CARD, selected: 'MyKlipper 0.4 nozzle', presets: [...PRINTERS] },
    print: {
      dirty: false,
      selected: '0.20mm Standard @MyKlipper',
      presets: [
        preset('0.20mm Standard @MyKlipper', 'Custom Printer'),
        preset('0.16mm Optimal @MyKlipper', 'Custom Printer'),
      ],
    },
    filament: {
      dirty: false,
      selected: ['Generic PLA @System'],
      colors: ['#F2754E'],
      presets: [
        preset('Generic PLA @System', 'Generic', 'Generic PLA'),
        preset('Generic PETG @System', 'Generic', 'Generic PETG'),
      ],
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
  const installed: string[] = [];
  await fakeSettings(page, configs, (type) => {
    state[type].dirty = true;
  });
  await page.route('**/api/v1/presets/variant', async (route) => {
    const { variant, unsaved } = route.request().postDataJSON() as { variant: string; unsaved?: string };
    if (state.printer.dirty && !unsaved)
      return route.fulfill({
        status: 409,
        json: { error: 'unsaved_changes', message: 'unsaved', modified: configs.printer.modified },
      });
    state.printer.dirty = false;
    configs.printer.modified = [];
    state.printer.selected = `MyKlipper ${variant} nozzle`;
    state.printer.variant = variant;
    configs.printer.values.nozzle_diameter = variant;
    await route.fulfill({ json: state });
  });
  await page.route('**/api/v1/health', (route) => route.fulfill({ json: HEALTH }));
  await page.route('**/api/v1/presets', (route) => route.fulfill({ json: state }));
  await page.route('**/api/v1/presets/select', async (route) => {
    const { type, name, slot, unsaved } = route.request().postDataJSON() as {
      type: string;
      name: string;
      slot?: number;
      unsaved?: 'discard' | 'transfer';
    };
    // As the server does: over unsaved changes only when told what becomes of them.
    if (type === 'print' || type === 'printer') {
      if (state[type].dirty && !unsaved && name !== state[type].selected)
        return route.fulfill({
          status: 409,
          json: { error: 'unsaved_changes', message: 'unsaved', modified: configs[type].modified },
        });
      if (unsaved !== 'transfer') {
        state[type].dirty = false;
        configs[type].modified = [];
      }
      configs[type].preset = name;
    }
    if (type === 'printer') {
      state.printer.selected = name;
      state.printer.variant = name.split(' ')[1] ?? '';
    }
    if (type === 'print') state.print.selected = name;
    if (type === 'filament') {
      state.filament.selected[slot ?? 0] = name;
      state.filament.colors[slot ?? 0] = name.includes('PETG') ? '#2850E0' : '#F2754E';
    }
    await route.fulfill({ json: state });
  });
  const editable = (url: string) => new URL(url).pathname.split('/')[4] as 'print' | 'printer';
  await page.route('**/api/v1/presets/*/check-name', async (route) => {
    const type = editable(route.request().url());
    const { name } = route.request().postDataJSON() as { name: string };
    const existing = state[type].presets.find((p) => p.name === name);
    const check = (status: string, reason: string) => ({ status, reason, message: reason });
    await route.fulfill({
      json: !name
        ? check('invalid', 'empty')
        : /[<>[\]:/\\|?*"]/.test(name)
          ? check('invalid', 'illegal_characters')
          : existing?.kind === 'system'
            ? check('invalid', 'system_overwrite')
            : existing && name !== state[type].selected
              ? check('warning', 'exists')
              : check('valid', ''),
    });
  });
  await page.route('**/api/v1/presets/*/save', async (route) => {
    const type = editable(route.request().url());
    const { name } = route.request().postDataJSON() as { name: string };
    if (!state[type].presets.some((p) => p.name === name))
      state[type].presets.push({ name, label: name, vendor: '', kind: 'user' });
    state[type].selected = name;
    state[type].dirty = false;
    configs[type].preset = name;
    configs[type].modified = [];
    await route.fulfill({ json: state });
  });
  await page.route('**/api/v1/presets/*/discard', async (route) => {
    const type = editable(route.request().url());
    state[type].dirty = false;
    configs[type].modified = [];
    await route.fulfill({ json: state });
  });
  await page.route('**/api/v1/presets/*/delete', async (route) => {
    const type = editable(route.request().url());
    const { name } = route.request().postDataJSON() as { name: string };
    state[type].presets = state[type].presets.filter((p) => p.name !== name);
    state[type].selected = state[type].presets[0]!.name;
    state[type].dirty = false;
    await route.fulfill({ json: state });
  });
  await page.route('**/api/v1/printers/catalog', (route) =>
    route.fulfill({
      json: {
        vendors: [
          {
            id: 'Custom',
            name: 'Custom Printer',
            models: [
              {
                id: 'MyKlipper',
                name: 'Generic Klipper Printer',
                family: '',
                variants: ['0.4', '0.6'],
                installed: ['0.4', '0.6'],
              },
            ],
          },
          {
            id: 'Voxelab',
            name: 'Voxelab',
            models: [
              {
                id: 'Voxelab Aquila X2',
                name: 'Voxelab Aquila X2',
                family: 'Voxelab',
                variants: ['0.4'],
                installed,
              },
            ],
          },
        ],
      },
    }),
  );
  await page.route('**/api/v1/printers/catalog/*/*', async (route) => {
    const body = route.request().postDataJSON() as { installed: string[] };
    installed.splice(0, installed.length, ...body.installed);
    state.printer.presets = body.installed.length ? [...PRINTERS, AQUILA, ...BAMBU] : [...PRINTERS, ...BAMBU];
    if (body.installed.length) {
      state.printer.selected = AQUILA.name;
      state.printer.model = {
        vendor: 'Voxelab',
        id: 'Voxelab Aquila X2',
        name: 'Voxelab Aquila X2',
        cover: true,
      };
      state.printer.variants = ['0.4'];
      state.bed = {
        area: [
          [0, 0],
          [220, 0],
          [220, 220],
          [0, 220],
        ],
        exclude: [],
        types: ['Cool Plate', 'Textured PEI Plate'],
        types_selectable: true,
        height: 250,
      };
    }
    await route.fulfill({ json: state });
  });
  return state;
}

const combo = (page: Page, name: string) => page.getByRole('combobox', { name, exact: true });

async function pick(page: Page, box: string, option: string) {
  await combo(page, box).click();
  await page.getByRole('option', { name: option, exact: true }).click();
}

test.describe('prepare', () => {
  test.use({ locale: 'en-US', colorScheme: 'light', viewport: { width: 1280, height: 860 } });

  test('shows the printer card, the presets and the bed', async ({ page }) => {
    await fakeServer(page);
    await page.goto('/');
    await expect(combo(page, 'Printer')).toHaveText('MyKlipper 0.4 nozzle');
    await expect(combo(page, 'Filament 1')).toContainText('Generic PLA');
    await expect(combo(page, 'Process')).toHaveText('0.20mm Standard @MyKlipper');
    await expect(page.getByRole('img', { name: 'Generic Klipper Printer' })).toBeVisible();
    await expect(page.getByRole('combobox', { name: 'Variant' })).toHaveValue('0.4');
    await expect(page.getByText('Brass')).toBeVisible();
    await expect(page.getByRole('img', { name: /250 × 250 × 250 mm/ })).toBeVisible();
    await page.screenshot({ path: 'test-results/prepare.png' });
  });

  test("lists presets under headings, with the desktop's entries", async ({ page }) => {
    await fakeServer(page);
    await page.goto('/');
    await combo(page, 'Printer').click();
    const list = page.getByRole('listbox', { name: 'Printer' });
    await expect(list.getByText('System presets', { exact: true })).toBeVisible();
    await expect(list.getByRole('option', { name: 'MyKlipper 0.4 nozzle' })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    await expect(
      list.getByRole('option', { name: '-- Select/Remove printers (system presets) --' }),
    ).toBeVisible();
    await page.screenshot({ path: 'test-results/prepare-printer-list.png' });
    await page.keyboard.press('Escape');
    await expect(list).toBeHidden();
  });

  test('selects a filament, a printer and a variant', async ({ page }) => {
    await fakeServer(page);
    await page.goto('/');
    await pick(page, 'Filament 1', 'Generic PETG');
    await expect(combo(page, 'Filament 1')).toContainText('Generic PETG');
    await pick(page, 'Printer', 'MyKlipper 0.6 nozzle');
    await expect(combo(page, 'Printer')).toHaveText('MyKlipper 0.6 nozzle');
    await expect(page.getByRole('combobox', { name: 'Variant' })).toHaveValue('0.6');
    await page.getByRole('combobox', { name: 'Variant' }).selectOption('0.4');
    await expect(combo(page, 'Printer')).toHaveText('MyKlipper 0.4 nozzle');
  });

  test('installs a printer from the catalog', async ({ page }) => {
    await fakeServer(page);
    await page.goto('/');
    await pick(page, 'Printer', '-- Select/Remove printers (system presets) --');
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('searchbox').fill('aquila');
    await expect(dialog.getByText('Generic Klipper Printer')).toBeHidden();
    await page.screenshot({ path: 'test-results/prepare-printers.png' });
    await dialog.getByRole('checkbox', { name: '0.4 mm' }).check();
    await expect(dialog.getByRole('checkbox', { name: '0.4 mm' })).toBeChecked();
    await dialog.getByRole('button', { name: 'Close' }).click();
    await expect(combo(page, 'Printer')).toHaveText(AQUILA.name);
    await expect(page.getByRole('img', { name: /220 × 220 × 250 mm/ })).toBeVisible();
    // Printers of several vendors: the system presets are listed by vendor.
    await combo(page, 'Printer').click();
    await expect(page.getByRole('option', { name: 'BBL' })).toHaveAttribute('aria-expanded', 'false');
    await expect(page.getByRole('option', { name: AQUILA.name })).toBeVisible();
    await page.getByRole('option', { name: 'BBL' }).click();
    await expect(page.getByRole('option', { name: 'Bambu Lab P1S 0.4 nozzle' })).toBeVisible();
  });

  test('applies process rules and resubmits the pending change with the answer', async ({ page }) => {
    await fakeServer(page);
    await page.route('**/api/v1/presets/print/config', async (route) => {
      const config = {
        type: 'print',
        preset: 'Standard',
        modified: [],
        values: { layer_height: '0.2', initial_layer_print_height: '0.2', line_width: '0.42' },
        hidden: { line_width: 'Hidden' },
        disabled: { initial_layer_print_height: 'Unavailable' },
      };
      if (route.request().method() === 'PATCH') {
        const body = route.request().postDataJSON();
        if (!body.answers)
          return route.fulfill({
            status: 409,
            json: {
              error: 'config_question',
              id: 'height_limit',
              generation: 7,
              message: 'Layer height is outside the limits',
              detail: 'Adjust it to the limit (%g mm) automatically?',
              limit: 0.3,
            },
          });
        expect(body).toEqual({
          changes: [{ key: 'layer_height', value: '0.5' }],
          answers: { height_limit: true },
          generation: 7,
        });
        config.values.layer_height = '0.3';
      }
      await route.fulfill({ json: config });
    });
    await page.goto('/');
    const layer = page.getByRole('textbox', { name: 'Layer height', exact: true });
    await expect(
      page.locator('.setting-field').filter({ hasText: 'First layer height' }).locator('input'),
    ).toBeDisabled();
    await expect(page.locator('.setting-field')).toHaveCount(2);
    await layer.fill('0.5');
    await layer.press('Enter');
    const dialog = page.getByRole('dialog', { name: 'Process' });
    await expect(dialog).toContainText('0.3 mm');
    await page.screenshot({ path: 'test-results/process-question.png' });
    await dialog.getByRole('button', { name: 'Adjust' }).click();
    await expect(layer).toHaveValue('0.3');
  });

  test('finds settings on other pages and restores the current page', async ({ page }) => {
    await fakeServer(page);
    await page.goto('/');
    const search = page.getByRole('searchbox');
    await search.fill('wall_loops');
    await expect(page.getByRole('textbox', { name: 'Wall loops' })).toHaveValue('2');
    await search.fill('missing_option');
    await expect(page.getByText('No results found')).toBeVisible();
    await search.clear();
    await expect(page.getByRole('textbox', { name: 'Layer height', exact: true })).toHaveValue('0.2');
  });

  test('edits a filament vector element', async ({ page }) => {
    await fakeServer(page);
    await page.route('**/api/v1/schema/config', (route) =>
      route.fulfill({
        json: {
          options: {
            filament_density: { type: 'floats', label: 'Density', mode: 'simple', sidetext: 'g/cm³' },
          },
        },
      }),
    );
    await page.route('**/api/v1/presets/filament/config', (route) =>
      route.fulfill({
        json: {
          preset: 'Generic PLA @System',
          values: { filament_density: route.request().method() === 'PATCH' ? '1.3' : '1.24' },
          modified: [],
        },
      }),
    );
    await page.goto('/');
    await page.getByRole('button', { name: 'Filament settings 1' }).click();
    const dialog = page.getByRole('dialog', { name: 'Filament settings' });
    const density = dialog.getByRole('textbox', { name: 'Density' });
    await expect(density).toHaveValue('1.24');
    const request = page.waitForRequest((r) => r.method() === 'PATCH');
    await density.fill('1.3');
    await density.press('Enter');
    expect((await request).postDataJSON().changes).toEqual([
      { key: 'filament_density', index: 0, value: '1.3' },
    ]);
    await expect(density).toHaveValue('1.3');
    await page.screenshot({ path: 'test-results/filament-settings.png' });
  });

  test('custom build plate stores a selected texture on the printer preset', async ({ page }) => {
    await fakeServer(page);
    const name = 'a'.repeat(64) + '.svg';
    await page.route('**/api/v1/presets/bed-assets/svg', (route) => route.fulfill({ json: { name } }));
    await page.goto('/');
    await combo(page, 'Printer').hover();
    await page.getByRole('button', { name: 'Click to edit preset' }).click();
    const dialog = page.getByRole('dialog', { name: 'Printer settings' });
    await dialog.getByText('Custom build plate').click();
    const patch = page.waitForRequest((r) => r.method() === 'PATCH');
    await dialog
      .getByLabel('Texture (PNG or SVG)')
      .setInputFiles({ name: 'logo.svg', mimeType: 'image/svg+xml', buffer: Buffer.from('<svg/>') });
    expect((await patch).postDataJSON().changes).toEqual([{ key: 'bed_custom_texture', value: name }]);
    await page.screenshot({ path: 'test-results/custom-bed.png' });
  });

  test('uses the active nozzle variant for second extruder retraction', async ({ page }) => {
    await fakeServer(page);
    const configs = fakeConfigs();
    Object.assign(configs.printer, { variant_keys: ['retraction_length'], variant_indices: [0, 3] });
    configs.printer.values.retraction_length = '0.8,0.7,0.6,1.3';
    await fakeSettings(page, configs);
    await page.goto('/');
    await combo(page, 'Printer').hover();
    await page.getByRole('button', { name: 'Click to edit preset' }).click();
    const dialog = page.getByRole('dialog', { name: 'Printer settings' });
    await dialog.getByRole('tab', { name: 'Extruder 2' }).click();
    const length = dialog.getByRole('textbox', { name: 'Length', exact: true });
    await expect(length).toHaveValue('1.3');
    const patch = page.waitForRequest((r) => r.method() === 'PATCH');
    await length.fill('1.1');
    await length.press('Enter');
    expect((await patch).postDataJSON().changes[0]).toMatchObject({
      key: 'retraction_length',
      index: 3,
      value: '1.1',
    });
  });

  test('edits bed dimensions, the second extruder and a G-code placeholder', async ({ page }) => {
    await fakeServer(page);
    await page.goto('/');
    await combo(page, 'Printer').hover();
    await page.getByRole('button', { name: 'Click to edit preset' }).click();
    const dialog = page.getByRole('dialog', { name: 'Printer settings' });
    await dialog.getByRole('button', { name: 'Printable area' }).click();
    const bed = page.getByRole('dialog', { name: 'Bed shape' });
    await bed.getByRole('combobox').selectOption('rectangle');
    await bed.getByRole('spinbutton', { name: 'Width' }).fill('300');
    const update = page.waitForRequest((r) => r.method() === 'PATCH');
    await page.screenshot({ path: 'test-results/bed-shape.png' });
    await bed.getByRole('button', { name: 'OK' }).click();
    expect((await update).postDataJSON().changes[0].value).toBe('0x0,300x0,300x250,0x250');
    await dialog.getByRole('tab', { name: 'Extruder 2' }).click();
    const nozzle = dialog.getByRole('textbox', { name: 'Nozzle diameter' });
    await expect(nozzle).toHaveValue('0.6');
    const patch = page.waitForRequest((r) => r.method() === 'PATCH');
    await nozzle.fill('0.8');
    await nozzle.press('Enter');
    expect((await patch).postDataJSON().changes[0].index).toBe(1);
    await dialog.getByRole('tab', { name: 'Machine G-code' }).click();
    const code = dialog.locator('textarea').first();
    await code.fill('G28 ');
    await dialog.getByRole('combobox', { name: 'Insert placeholder' }).selectOption('layer_height');
    await expect(code).toHaveValue('G28 [layer_height]');
    const write = page.waitForRequest((r) => r.method() === 'PATCH');
    await code.blur();
    expect((await write).postDataJSON().changes[0].value).toBe('G28 [layer_height]');
  });

  test('changes a process setting on its page', async ({ page }) => {
    await fakeServer(page);
    await page.goto('/');
    const pages = page.getByRole('tablist', { name: 'Process' });
    await expect(pages.getByRole('tab', { name: 'Quality' })).toHaveAttribute('aria-selected', 'true');
    const layer = page.getByRole('textbox', { name: 'Layer height', exact: true });
    await expect(layer).toHaveValue('0.2');
    const patch = page.waitForRequest((r) => r.method() === 'PATCH');
    await layer.fill('0.12');
    await layer.press('Enter');
    expect((await patch).postDataJSON()).toEqual({ changes: [{ key: 'layer_height', value: '0.12' }] });
    await expect(page.locator('label', { hasText: 'Layer height' }).first()).toHaveClass(
      /setting-label-modified/,
    );
    await expect(combo(page, 'Process')).toHaveText('0.20mm Standard @MyKlipper*');

    await pages.getByRole('tab', { name: 'Strength' }).click();
    const pattern = combo(page, 'Sparse infill pattern');
    await pattern.click();
    const patterns = page.getByRole('listbox', { name: 'Sparse infill pattern' });
    await expect(patterns.locator('img')).toHaveCount(7);
    await expect(patterns.getByRole('option', { selected: true })).toHaveText(/grid/i);
    await pattern.press('z');
    await expect(patterns.getByRole('option', { name: 'Zig Zag' })).toHaveAttribute('data-active', 'true');
    await pattern.press('End');
    await pattern.press('Escape');
    await expect(patterns).toBeHidden();
    await expect(pattern).toHaveText(/grid/i);
    await pattern.click();
    const editPattern = page.waitForRequest((r) => r.method() === 'PATCH');
    await patterns.getByRole('option', { name: 'Rectilinear', exact: true }).click();
    expect((await editPattern).postDataJSON().changes).toEqual([
      { key: 'sparse_infill_pattern', value: 'rectilinear' },
    ]);
    await expect(pattern).toHaveText('Rectilinear');
    await expect(pattern.locator('img')).toHaveCount(2);
    await pattern.press('ArrowDown');
    await pattern.press('Enter');
    await expect(pattern).toHaveText(/Aligned Rectilinear/i);
    // The advanced settings show in the advanced mode only.
    await pages.getByRole('tab', { name: 'Quality' }).click();
    await expect(page.getByRole('textbox', { name: 'Default', exact: true })).toHaveCount(0);
    await page.getByRole('radio', { name: 'Advanced settings' }).click();
    await expect(page.getByRole('textbox', { name: 'Default', exact: true })).toBeVisible();
    await page.screenshot({ path: 'test-results/prepare-process.png' });
  });

  test("opens the printer's settings from the card", async ({ page }) => {
    await fakeServer(page);
    await page.goto('/');
    // As on the desktop, the edit button shows while the card is hovered.
    await combo(page, 'Printer').hover();
    await page.getByRole('button', { name: 'Click to edit preset' }).click();
    const dialog = page.getByRole('dialog', { name: 'Printer settings' });
    await expect(dialog.getByRole('textbox', { name: 'Printable height' })).toHaveValue('250');
    await expect(dialog.getByRole('tab', { name: 'Machine G-code' })).toBeVisible();
    await page.screenshot({ path: 'test-results/prepare-printer-settings.png' });
  });

  async function editLayerHeight(page: Page, value = '0.12') {
    const layer = page.getByRole('textbox', { name: 'Layer height', exact: true });
    await layer.fill(value);
    await layer.press('Enter');
    await expect(combo(page, 'Process')).toHaveText('0.20mm Standard @MyKlipper*');
  }

  test('transfers one checked extruder value and preserves other edits', async ({ page }) => {
    await fakeServer(page);
    const configs = fakeConfigs();
    configs.print.values.retraction_length = '1,2';
    await fakeSettings(page, configs);
    await page.route('**/api/v1/presets/print/compare', (route) =>
      route.fulfill({ json: [{ key: 'retraction_length', saved: '3,4', edited: '1,2' }] }),
    );
    await page.goto('/');
    const open = page.getByRole('button', { name: 'Compare presets' });
    const dialog = page.getByRole('dialog', { name: 'Compare presets' });
    await open.click();
    await dialog.getByRole('checkbox').last().check();
    await dialog.getByRole('button', { name: 'Close' }).click();
    expect(configs.print.values.retraction_length).toBe('1,2');
    await open.click();
    await dialog.getByRole('checkbox').last().check();
    await dialog.getByRole('button', { name: 'Transfer' }).click();
    await expect.poll(() => configs.print.values.retraction_length).toBe('1,4');
    expect(configs.print.values.layer_height).toBe('0.2');
  });

  test('edits flow compensation with validated rows', async ({ page }) => {
    await fakeServer(page);
    const configs = fakeConfigs();
    const key = 'small_area_infill_flow_compensation_model';
    configs.print.values[key] = '0,0;1,1';
    await fakeSettings(page, configs);
    const schema = (await import('./config-schema.fixture.json', { with: { type: 'json' } })).default;
    await page.route('**/api/v1/schema/config', (route) =>
      route.fulfill({
        json: {
          ...schema,
          options: {
            ...schema.options,
            [key]: { ...schema.options.wall_loops, label: 'Flow curve', type: 'strings', default: '0,0;1,1' },
          },
        },
      }),
    );
    await page.goto('/');
    await page.getByRole('searchbox').fill(key);
    await page.getByRole('button', { name: 'Flow curve' }).first().click();
    const dialog = page.getByRole('dialog', { name: 'Flow curve' });
    await dialog.getByLabel('Length 2').fill('0');
    await expect(dialog.getByRole('button', { name: 'OK' })).toBeDisabled();
    await dialog.getByRole('button', { name: 'Reset' }).click();
    await dialog.getByRole('button', { name: 'Add' }).click();
    await dialog.getByRole('button', { name: 'OK' }).click();
    await expect.poll(() => configs.print.values[key]).toContain('2,1');
  });

  test('compares edited values without changing selection and renames a user preset', async ({ page }) => {
    await fakeServer(page);
    await page.route('**/api/v1/presets/print/compare', (route) =>
      route.fulfill({ json: [{ key: 'layer_height', saved: '0.2', edited: '0.12' }] }),
    );
    await page.goto('/');
    await editLayerHeight(page);
    await page.getByRole('button', { name: 'Compare presets' }).click();
    const compare = page.getByRole('dialog', { name: 'Compare presets' });
    await expect(compare.getByRole('cell', { name: '0.12' })).toBeVisible();
    await page.screenshot({ path: 'test-results/compare.png' });
    await compare.getByRole('button', { name: 'Close' }).click();
    await expect(combo(page, 'Process')).toHaveText('0.20mm Standard @MyKlipper*');
    await page.getByRole('button', { name: 'Save current Process' }).click();
    const save = page.getByRole('dialog', { name: 'Save preset' });
    await save.getByRole('textbox').fill('Fine');
    await save.getByRole('button', { name: 'Save' }).click();
    await page.getByRole('button', { name: 'Rename' }).click();
    const rename = page.getByRole('dialog', { name: 'Rename' });
    await rename.getByRole('textbox').fill('Finer');
    const req = page.waitForRequest((r) => r.url().endsWith('/presets/print/save'));
    await rename.getByRole('button', { name: 'Rename' }).click();
    expect((await req).postDataJSON()).toEqual({ name: 'Finer', rename_from: 'Fine' });
    await expect(combo(page, 'Process')).toHaveText('Finer');
  });

  test('saves an edited process as a new user preset, then deletes it', async ({ page }) => {
    await fakeServer(page);
    await page.goto('/');
    await editLayerHeight(page);

    await page.getByRole('button', { name: 'Save current Process' }).click();
    const dialog = page.getByRole('dialog', { name: 'Save preset' });
    const name = dialog.getByRole('textbox', { name: 'Save Process as' });
    // A system preset is proposed as a copy.
    await expect(name).toHaveValue('0.20mm Standard @MyKlipper - Copy');
    await name.fill('0.20mm Standard @MyKlipper');
    await expect(dialog.getByText('Overwriting a system profile is not allowed.')).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Save' })).toBeDisabled();
    await name.fill('My/process');
    await expect(dialog.getByText('illegal characters:', { exact: false })).toBeVisible();
    await name.fill('My process');
    await expect(dialog.getByRole('status')).toHaveCount(0);
    await page.screenshot({ path: 'test-results/prepare-save-preset.png' });
    const save = page.waitForRequest((r) => r.url().endsWith('/presets/print/save'));
    await dialog.getByRole('button', { name: 'Save' }).click();
    expect((await save).postDataJSON()).toEqual({ name: 'My process' });
    await expect(dialog).toBeHidden();
    await expect(combo(page, 'Process')).toHaveText('My process');

    // A user preset can be deleted, after a question.
    await page.getByRole('button', { name: 'Delete this preset' }).click();
    const confirm = page.getByRole('dialog', { name: 'Delete Preset' });
    await expect(confirm.getByText('Are you sure you want to delete the selected preset?')).toBeVisible();
    await confirm.getByRole('button', { name: 'Yes' }).click();
    await expect(confirm).toBeHidden();
    await expect(combo(page, 'Process')).toHaveText('0.20mm Standard @MyKlipper');
    await expect(page.getByRole('button', { name: 'Delete this preset' })).toHaveCount(0);
  });

  test('discards the changes of the process', async ({ page }) => {
    await fakeServer(page);
    await page.goto('/');
    await expect(page.getByRole('button', { name: 'Discard' })).toHaveCount(0);
    await editLayerHeight(page);
    await page.getByRole('button', { name: 'Discard' }).click();
    await expect(combo(page, 'Process')).toHaveText('0.20mm Standard @MyKlipper');
    await expect(page.getByRole('button', { name: 'Discard' })).toHaveCount(0);
  });

  test('asks what becomes of unsaved changes when another process is selected', async ({ page }) => {
    await fakeServer(page);
    await page.goto('/');
    await editLayerHeight(page);

    await pick(page, 'Process', '0.16mm Optimal @MyKlipper');
    const dialog = page.getByRole('dialog', { name: 'Transfer or discard changes' });
    await expect(
      dialog.getByText('You have changed some settings of preset "0.20mm Standard @MyKlipper".'),
    ).toBeVisible();
    await expect(dialog.getByRole('row', { name: 'Layer height 0.12' })).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Transfer' })).toBeVisible();
    await page.screenshot({ path: 'test-results/prepare-unsaved-changes.png' });
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toBeHidden();
    await expect(combo(page, 'Process')).toHaveText('0.20mm Standard @MyKlipper*');

    await pick(page, 'Process', '0.16mm Optimal @MyKlipper');
    const select = page.waitForRequest(
      (r) => r.url().endsWith('/presets/select') && r.postDataJSON().unsaved === 'discard',
    );
    await dialog.getByRole('button', { name: 'Discard' }).click();
    expect((await select).postDataJSON()).toEqual({
      type: 'print',
      name: '0.16mm Optimal @MyKlipper',
      unsaved: 'discard',
    });
    await expect(dialog).toBeHidden();
    await expect(combo(page, 'Process')).toHaveText('0.16mm Optimal @MyKlipper');
  });

  test('saves unsaved changes as a new preset before another process is selected', async ({ page }) => {
    await fakeServer(page);
    await page.goto('/');
    await editLayerHeight(page);
    await pick(page, 'Process', '0.16mm Optimal @MyKlipper');
    await page
      .getByRole('dialog', { name: 'Transfer or discard changes' })
      .getByRole('button', { name: 'Save' })
      .click();
    const save = page.getByRole('dialog', { name: 'Save preset' });
    await save.getByRole('textbox').fill('Fine');
    await save.getByRole('button', { name: 'Save' }).click();
    await expect(combo(page, 'Process')).toHaveText('0.16mm Optimal @MyKlipper');
    await combo(page, 'Process').click();
    await expect(page.getByRole('option', { name: 'Fine' })).toBeVisible();
  });

  test('offers no transfer of printer changes, and saves the printer from its settings', async ({ page }) => {
    await fakeServer(page);
    await page.goto('/');
    await combo(page, 'Printer').hover();
    await page.getByRole('button', { name: 'Click to edit preset' }).click();
    const settings = page.getByRole('dialog', { name: 'Printer settings' });
    const height = settings.getByRole('textbox', { name: 'Printable height' });
    await height.fill('300');
    await height.press('Enter');
    await expect(settings.getByText('MyKlipper 0.4 nozzle*')).toBeVisible();
    await settings.getByRole('button', { name: 'Save current Printer' }).click();
    const save = page.getByRole('dialog', { name: 'Save preset' });
    await expect(save.getByRole('textbox', { name: 'Save Printer as' })).toHaveValue(
      'MyKlipper 0.4 nozzle - Copy',
    );
    await page.screenshot({ path: 'test-results/prepare-save-printer.png' });
    await save.getByRole('button', { name: 'Cancel' }).click();
    await settings.getByRole('button', { name: 'Close' }).click();

    await page.getByRole('combobox', { name: 'Variant' }).selectOption('0.6');
    const dialog = page.getByRole('dialog', { name: 'Transfer or discard changes' });
    await expect(dialog.getByRole('row', { name: 'Printable height 300' })).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Transfer' })).toHaveCount(0);
    await dialog.getByRole('button', { name: 'Discard' }).click();
    await expect(combo(page, 'Printer')).toHaveText('MyKlipper 0.6 nozzle');
  });
});

test('uploads the original preset and downloads a ZIP', async ({ page }) => {
  await fakeServer(page);
  let uploaded: Buffer | null = null;
  await page.route('**/api/v1/presets/bundle', (route) => {
    if (route.request().method() === 'GET')
      return route.fulfill({ body: 'PKarchive', contentType: 'application/zip' });
    uploaded = route.request().postDataBuffer();
    return route.fulfill({ json: { imported: 1, skipped: 2 } });
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'User presets', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'User presets' });
  await dialog
    .locator('input')
    .setInputFiles({ name: 'one.json', mimeType: 'application/json', buffer: Buffer.from('{"name":"one"}') });
  await expect(dialog.getByRole('status')).toHaveText('Imported 1, skipped 2');
  expect(uploaded).toEqual(Buffer.from('{"name":"one"}'));
  await dialog.locator('input').setInputFiles([
    { name: 'printer.orca_printer', mimeType: 'application/zip', buffer: Buffer.from('printer') },
    { name: 'filament.orca_filament', mimeType: 'application/zip', buffer: Buffer.from('filament') },
  ]);
  await expect(dialog.getByRole('status')).toHaveText('Imported 2, skipped 4');
  expect(uploaded).toEqual(Buffer.from('filament'));
  const input = dialog.locator('input');
  const accepted = (await input.getAttribute('accept'))?.split(',');
  for (const [extension, folder, key] of [
    ['bbscfg', 'printer', 'printer_settings_id'],
    ['bbsflmt', 'BBL', 'filament_settings_id'],
  ]) {
    expect(accepted).toContain('.' + extension);
    const buffer = Buffer.from(
      zipSync({
        'bundle_structure.json': strToU8(
          JSON.stringify({
            bundle_type: extension === 'bbscfg' ? 'printer config bundle' : 'filament config bundle',
          }),
        ),
        [folder + '/Bench.json']: strToU8(JSON.stringify({ name: 'Bench', [key]: 'Bench' })),
      }),
    );
    await input.setInputFiles({ name: 'Bench.' + extension, mimeType: 'application/octet-stream', buffer });
    await expect.poll(() => uploaded).toEqual(buffer);
    await expect(dialog.getByRole('status')).toHaveText('Imported 1, skipped 2');
  }
  const download = page.waitForEvent('download');
  await dialog.getByRole('button', { name: 'Export presets' }).click();
  expect((await download).suggestedFilename()).toBe('orca-presets.zip');
});

test('sets up a printer and selects compatible process and filament presets', async ({ page }) => {
  await fakeServer(page);
  await page.goto('/');
  await page.getByRole('button', { name: 'Setup wizard' }).click();
  const dialog = page.getByRole('dialog', { name: 'Setup wizard' });
  await dialog.getByRole('searchbox').fill('aquila');
  await dialog.getByRole('listbox').selectOption({ index: 0 });
  await page.screenshot({ path: 'test-results/setup.png' });
  await dialog.getByRole('button', { name: '0.4 mm' }).click();
  await expect(dialog.getByRole('heading', { name: AQUILA.name })).toBeVisible();
  await dialog.getByLabel('Process').selectOption({ index: 1 });
  await dialog.getByLabel('Filament 1').selectOption({ index: 1 });
  await dialog.getByRole('button', { name: 'Finish' }).click();
  await expect(combo(page, 'Printer')).toHaveText(AQUILA.name);
  await expect(combo(page, 'Filament 1')).toContainText('Generic PETG');
  await expect(combo(page, 'Process')).toContainText('0.16mm');
});

test('edits and resets local settings without changing the global process', async ({ page }) => {
  await fakeServer(page);
  const project = {
    id: '1',
    name: 'Test',
    revision: 1,
    plates: [{ index: 0, offset: [0, 0] }],
    objects: [{ id: 7, name: 'Cube', instances: [], volumes: [] }],
  };
  let override: string | undefined;
  await page.route('**/api/v1/projects', (route) => route.fulfill({ json: { projects: [project] } }));
  await page.route('**/api/v1/projects/1', (route) => route.fulfill({ json: project }));
  await page.route('**/api/v1/projects/1/settings', (route) => {
    const body = route.request().postDataJSON() as { object: number; key?: string; value?: string };
    if (body.object === undefined)
      return route.fulfill({ json: { revision: project.revision, values: {}, modified: [] } });
    expect(body.object).toBe(7);
    if (body.key) {
      override = body.value;
      project.revision++;
    }
    return route.fulfill({
      json: {
        revision: project.revision,
        values: { wall_loops: override ?? '2', layer_height: '0.2' },
        modified: override ? ['wall_loops'] : [],
      },
    });
  });
  await page.goto('/');
  await page.getByRole('radio', { name: 'Objects' }).click();
  await page.getByRole('treeitem', { name: /Cube/ }).click();
  const walls = page.getByRole('textbox', { name: 'Wall loops' });
  await walls.fill('5');
  await walls.press('Enter');
  const reset = page.getByRole('button', { name: 'Reset Wall loops' });
  await expect(reset).toBeEnabled();
  await page.screenshot({ path: 'test-results/local.png' });
  await reset.click();
  await expect(walls).toHaveValue('2');
  await page.getByRole('radio', { name: 'Global' }).click();
  await expect(combo(page, 'Process')).toHaveText('0.20mm Standard @MyKlipper');
});

test('sets and resets plate filament order across layer ranges', async ({ page }) => {
  const state = await fakeServer(page);
  const project = { id: '1', name: 'Test', revision: 1, plates: [{ index: 0, offset: [0, 0] }], objects: [] };
  const auto = { first: [], other: [] };
  let sequences = auto;
  await page.route('**/api/v1/presets/filaments', (route) => {
    const { count } = route.request().postDataJSON() as { count: number };
    state.filament.selected = Array<string>(count).fill('Generic PLA @System');
    state.filament.colors = Array<string>(count).fill('#F2754E');
    return route.fulfill({ json: state });
  });
  await page.route('**/api/v1/projects/1/remove-filament', (route) => {
    expect(route.request().postDataJSON()).toEqual({ revision: project.revision, slot: 2, replacement: 1 });
    state.filament.selected.pop();
    state.filament.colors.pop();
    return route.fulfill({ json: state });
  });
  await page.route('**/api/v1/projects', (route) => route.fulfill({ json: { projects: [project] } }));
  await page.route('**/api/v1/projects/1', (route) => route.fulfill({ json: project }));
  await page.route('**/api/v1/projects/1/settings', (route) => {
    const body = route.request().postDataJSON() as { plate: number; sequences?: typeof auto };
    expect(body.plate).toBe(0);
    if (body.sequences) {
      sequences = body.sequences;
      project.revision++;
    }
    return route.fulfill({ json: { revision: project.revision, values: {}, modified: [], sequences } });
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'Add filament', exact: true }).click();
  await expect(combo(page, 'Filament 2')).toBeVisible();
  await page.getByRole('radio', { name: 'Objects' }).click();
  const open = page.getByRole('button', { name: /Filament sequence/ });
  await open.click();
  const dialog = page.getByRole('dialog', { name: 'Filament sequence' });
  await dialog.getByLabel('Customize').check();
  await dialog.getByLabel('Position 1').selectOption('2');
  await expect(dialog.getByLabel('Position 2')).toHaveValue('1');
  const add = dialog.getByRole('button', { name: 'Add layer range' });
  await add.click();
  await dialog.getByLabel('To', { exact: true }).fill('8');
  await add.click();
  const from = dialog.getByLabel('From', { exact: true }).last();
  await from.fill('8');
  const ok = dialog.getByRole('button', { name: 'OK', exact: true });
  await expect(ok).toBeDisabled();
  await from.fill('9');
  await page.screenshot({ path: 'test-results/plate-order.png' });
  await ok.click();
  await expect(dialog).toBeHidden();
  expect(sequences).toEqual({
    first: [2, 1],
    other: [
      { from: 2, to: 8, order: [1, 2] },
      { from: 9, order: [1, 2] },
    ],
  });
  await open.click();
  await dialog.getByRole('button', { name: 'Reset' }).click();
  await ok.click();
  await expect(dialog).toBeHidden();
  expect(sequences).toEqual(auto);
  await page.getByRole('button', { name: 'Remove last filament' }).click();
  await expect(combo(page, 'Filament 2')).toBeHidden();
});

test('removing an in-use filament requires choosing a replacement and supports cancel', async ({ page }) => {
  const state = await fakeServer(page);
  state.filament.selected.push('Generic PETG @System', 'Generic PLA @System');
  state.filament.colors.push('#123456', '#AE96D4');
  const project = {
    id: '1',
    name: 'Test',
    revision: 1,
    plates: [{ index: 0, offset: [0, 0] }],
    objects: [
      {
        id: 7,
        name: 'Cube',
        filament: 1,
        instances: [],
        volumes: [{ id: 8, name: 'Part', filament: 3, type: 'part' }],
      },
    ],
  };
  await page.route('**/api/v1/projects', (route) => route.fulfill({ json: { projects: [project] } }));
  await page.route('**/api/v1/projects/1', (route) => route.fulfill({ json: project }));
  let request: unknown;
  await page.route('**/api/v1/projects/1/remove-filament', (route) => {
    request = route.request().postDataJSON();
    state.filament.selected.pop();
    state.filament.colors.pop();
    project.objects[0]!.volumes[0]!.filament = 2;
    return route.fulfill({ json: state });
  });
  await page.goto('/');
  const remove = page.getByRole('button', { name: 'Remove last filament' });
  await remove.click();
  const dialog = page.getByRole('dialog', { name: 'Remove filament 3' });
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  expect(request).toBeUndefined();
  await expect(combo(page, 'Filament 3')).toBeVisible();
  await remove.click();
  await dialog.getByRole('radio', { name: /Generic PETG/ }).check();
  await page.screenshot({ path: 'test-results/remove-filament.png' });
  await dialog.getByRole('button', { name: 'Remove', exact: true }).click();
  await expect(combo(page, 'Filament 3')).toBeHidden();
  await expect(combo(page, 'Filament 2')).toBeVisible();
  expect(request).toEqual({ revision: 1, slot: 3, replacement: 2 });
});

for (const colorScheme of ['light', 'dark'] as const) {
  test('desktop dialog window keeps edits in ' + colorScheme, async ({ page }) => {
    await page.emulateMedia({ colorScheme });
    await fakeServer(page);
    await page.goto('/');
    await pick(page, 'Printer', '-- Select/Remove printers (system presets) --');
    const dialog = page.getByRole('dialog');
    const bar = dialog.locator('.window-title');
    await dialog.getByRole('searchbox').fill('aquila');
    await page.screenshot({ path: 'test-results/window-' + colorScheme + '.png' });
    const before = (await bar.boundingBox())!;
    await page.mouse.move(before.x + 110, before.y + 14);
    await page.mouse.down();
    await page.mouse.move(before.x + 210, before.y + 34);
    await page.mouse.up();
    await expect.poll(async () => (await bar.boundingBox())!.x).toBeCloseTo(before.x + 100);
    await dialog.getByRole('button', { name: 'Collapse', exact: true }).click();
    await expect(dialog.getByRole('searchbox')).toBeHidden();
    await dialog.getByRole('button', { name: 'Restore', exact: true }).click();
    await bar.dblclick();
    expect((await dialog.boundingBox())!.width).toBeGreaterThan(1200);
    await dialog.getByRole('button', { name: 'Restore', exact: true }).click();
    await expect(dialog.getByRole('searchbox')).toHaveValue('aquila');
    await page.setViewportSize({ width: 390, height: 700 });
    await expect(bar.getByRole('button', { name: 'Close' })).toBeInViewport();
    await bar.getByRole('button', { name: 'Close' }).click();
    await expect(dialog).toBeHidden();
  });
}

test('flushing volumes keep directions distinct and preview the multiplier', async ({ page }) => {
  const state = await fakeServer(page);
  state.filament.selected = ['Generic PLA @System', 'Generic PLA @System'];
  state.filament.colors = ['#fff000', '#000000'];
  let saved;
  await page.route('**/api/v1/presets/flush', (r) => {
    if (r.request().method() === 'PUT') {
      saved = r.request().postDataJSON();
      return r.fulfill({ json: state });
    }
    return r.fulfill({
      json: {
        project: 'a',
        version: 2,
        slots: [0, 1],
        colors: state.filament.colors,
        matrix: [0, 220, 350, 0],
        calculated: [0, 230, 370, 0],
        multipliers: [1],
        fast: false,
      },
    });
  });
  await page.goto('/');
  const header = page.locator('.filament-section header');
  await expect(combo(page, 'Filament 1')).toBeVisible();
  const first = await combo(page, 'Filament 1').boundingBox();
  const second = combo(page, 'Filament 2');
  await expect(second).toBeVisible();
  expect((await second.boundingBox())!.y).toBe(first!.y);
  await second.click();
  const list = page.getByRole('listbox', { name: 'Filament 2' });
  await expect(list).toBeInViewport();
  expect((await list.boundingBox())!.width).toBeGreaterThan(first!.width * 2);
  await second.press('Escape');
  const flush = header.getByRole('button', { name: 'Flushing volumes' });
  await expect(flush).toBeVisible();
  await page.screenshot({ path: 'test-results/filament-header.png' });
  await flush.click();
  const dialog = page.getByRole('dialog', { name: 'Flushing volumes' });
  await dialog.getByText('Recalculate').click();
  await dialog.getByLabel('From filament 1 to filament 2').fill('320');
  await dialog.getByLabel('Multiplier').fill('0.5');
  await expect(dialog.getByText('160', { exact: true })).toBeVisible();
  await page.screenshot({ path: 'test-results/flush.png' });
  await dialog.getByText('Apply', { exact: true }).click();
  await expect(dialog).toHaveCount(0);
  expect(saved).toEqual({ project: 'a', version: 2, matrix: [0, 320, 370, 0], multipliers: [0.5] });

  await page.setViewportSize({ width: 375, height: 750 });
  await page.getByRole('button', { name: 'Settings', exact: true }).click();
  await page.locator('.sheet-pages').getByRole('button', { name: 'Filament' }).click();
  await expect(flush).toBeInViewport();
  await expect(header.getByRole('button', { name: 'Remove last filament' })).toBeInViewport();
  await page.screenshot({ path: 'test-results/filament-header-mobile.png' });
});
