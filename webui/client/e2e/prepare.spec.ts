import { expect, test, type Page } from '@playwright/test';

import { fakeConfigs, fakeSettings, KLIPPER_CARD } from './fakeSettings';

const HEALTH = {
  status: 'ok',
  app: 'OrcaSlicer',
  version: '2.6.0-dev',
  build_id: 'test',
  api: 'v1',
  config_options: 1200,
};

const preset = (name: string, vendor: string, label = name) => ({ name, label, vendor, kind: 'system' });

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
      height: 250,
    },
  };
  const installed: string[] = [];
  await fakeSettings(page, configs, (type) => {
    state[type].dirty = true;
  });
  await page.route('**/api/v1/presets/variant', async (route) => {
    const { variant } = route.request().postDataJSON() as { variant: string };
    state.printer.selected = `MyKlipper ${variant} nozzle`;
    state.printer.variant = variant;
    configs.printer.values.nozzle_diameter = variant;
    await route.fulfill({ json: state });
  });
  await page.route('**/api/v1/health', (route) => route.fulfill({ json: HEALTH }));
  await page.route('**/api/v1/presets', (route) => route.fulfill({ json: state }));
  await page.route('**/api/v1/presets/select', async (route) => {
    const { type, name, slot } = route.request().postDataJSON() as {
      type: string;
      name: string;
      slot?: number;
    };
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
        height: 250,
      };
    }
    await route.fulfill({ json: state });
  });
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
    await page
      .getByRole('combobox', { name: 'Sparse infill pattern' })
      .selectOption({ label: 'Rectilinear' });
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
});
