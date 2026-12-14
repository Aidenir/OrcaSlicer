import { expect, test, type Page } from '@playwright/test';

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

/** A fake orca-server holding the preset state the way the real one changes it. */
async function fakeServer(page: Page) {
  const state = {
    printer: { selected: 'MyKlipper 0.4 nozzle', presets: [...PRINTERS] },
    print: {
      selected: '0.20mm Standard @MyKlipper',
      presets: [
        preset('0.20mm Standard @MyKlipper', 'Custom Printer'),
        preset('0.16mm Optimal @MyKlipper', 'Custom Printer'),
      ],
    },
    filament: {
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
  await page.route('**/api/v1/health', (route) => route.fulfill({ json: HEALTH }));
  await page.route('**/api/v1/presets', (route) => route.fulfill({ json: state }));
  await page.route('**/api/v1/presets/select', async (route) => {
    const { type, name, slot } = route.request().postDataJSON() as {
      type: string;
      name: string;
      slot?: number;
    };
    if (type === 'printer') state.printer.selected = name;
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
    state.printer.presets = body.installed.length ? [...PRINTERS, AQUILA] : [...PRINTERS];
    if (body.installed.length) {
      state.printer.selected = AQUILA.name;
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

test.describe('prepare', () => {
  test.use({ locale: 'en-US', colorScheme: 'light', viewport: { width: 1280, height: 760 } });

  test('shows the selected presets and the bed', async ({ page }) => {
    await fakeServer(page);
    await page.goto('/');
    await expect(page.getByRole('combobox', { name: 'Printer' })).toHaveValue('MyKlipper 0.4 nozzle');
    await expect(page.getByRole('combobox', { name: 'Filament 1' })).toHaveValue('Generic PLA @System');
    await expect(page.getByRole('combobox', { name: 'Process' })).toHaveValue('0.20mm Standard @MyKlipper');
    await expect(page.getByRole('img', { name: /250 × 250 × 250 mm/ })).toBeVisible();
    await page.screenshot({ path: 'test-results/prepare.png' });
  });

  test('selects a filament and a printer', async ({ page }) => {
    await fakeServer(page);
    await page.goto('/');
    await page.getByRole('combobox', { name: 'Filament 1' }).selectOption({ label: 'Generic PETG' });
    await expect(page.getByRole('combobox', { name: 'Filament 1' })).toHaveValue('Generic PETG @System');
    await page.getByRole('combobox', { name: 'Printer' }).selectOption('MyKlipper 0.6 nozzle');
    await expect(page.getByRole('combobox', { name: 'Printer' })).toHaveValue('MyKlipper 0.6 nozzle');
  });

  test('installs a printer from the catalog', async ({ page }) => {
    await fakeServer(page);
    await page.goto('/');
    await page.getByRole('button', { name: 'Add/Remove printers' }).click();
    const dialog = page.getByRole('dialog');
    await dialog.getByRole('searchbox').fill('aquila');
    await expect(dialog.getByText('Generic Klipper Printer')).toBeHidden();
    await page.screenshot({ path: 'test-results/prepare-printers.png' });
    await dialog.getByRole('checkbox', { name: '0.4 mm' }).check();
    await expect(dialog.getByRole('checkbox', { name: '0.4 mm' })).toBeChecked();
    await dialog.getByRole('button', { name: 'Close' }).click();
    await expect(page.getByRole('combobox', { name: 'Printer' })).toHaveValue(AQUILA.name);
    await expect(page.getByRole('img', { name: /220 × 220 × 250 mm/ })).toBeVisible();
  });
});
