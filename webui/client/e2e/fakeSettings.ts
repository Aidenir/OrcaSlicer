import { readFileSync } from 'node:fs';

import type { Page } from '@playwright/test';

import schema from './config-schema.fixture.json' with { type: 'json' };

/** A printer card as the server reports it for the generic Klipper printer. */
export const KLIPPER_CARD = {
  model: { vendor: 'Custom', id: 'Generic Klipper Printer', name: 'Generic Klipper Printer', cover: true },
  variant: '0.4',
  variants: ['0.2', '0.4', '0.6', '0.8'],
  nozzle_type: 'brass',
  dirty: false,
};

const COVER = new URL(
  '../../../resources/profiles/Custom/Generic Klipper Printer_cover.png',
  import.meta.url,
);

/** The settings of the edited presets, as GET /api/v1/presets/{type}/config reports them. */
export interface FakeConfigs {
  print: { preset: string; values: Record<string, string>; modified: string[] };
  printer: { preset: string; values: Record<string, string>; modified: string[] };
}

export function fakeConfigs(): FakeConfigs {
  return {
    print: {
      preset: '0.20mm Standard @MyKlipper',
      values: {
        layer_height: '0.2',
        initial_layer_print_height: '0.2',
        line_width: '0.42',
        seam_position: 'aligned',
        wall_loops: '2',
        top_shell_layers: '5',
        sparse_infill_density: '15%',
        sparse_infill_pattern: 'grid',
        enable_support: '0',
        support_type: 'normal(auto)',
        brim_type: 'auto_brim',
        skirt_loops: '1',
        wall_generator: 'arachne',
        precise_outer_wall: '0',
      },
      modified: [],
    },
    printer: {
      preset: 'MyKlipper 0.4 nozzle',
      values: {
        nozzle_diameter: '0.4,0.6',
        printable_area: '0x0,250x0,250x250,0x250',
        printable_height: '250',
        retraction_length: '0.8',
        gcode_flavor: 'klipper',
        machine_start_gcode: 'PRINT_START BED=[bed_temperature_initial_layer_single]\\nG92 E0',
      },
      modified: [],
    },
  };
}

/**
 * Serves the config schema, the edited settings (changed by PATCH as the server changes them) and the
 * printer pictures. `onEdit` sees each change, for the preset state's dirty marks.
 */
export async function fakeSettings(
  page: Page,
  configs: FakeConfigs,
  onEdit?: (type: 'print' | 'printer') => void,
) {
  await page.route('**/api/v1/schema/config', (route) => route.fulfill({ json: schema }));
  await page.route('**/api/v1/presets/*/config', async (route) => {
    const type = new URL(route.request().url()).pathname.split('/')[4] as 'print' | 'printer';
    const config = configs[type];
    if (route.request().method() === 'PATCH') {
      const { changes } = route.request().postDataJSON() as {
        changes: { key: string; value: string; index?: number }[];
      };
      for (const { key, value, index } of changes) {
        if (index === undefined) config.values[key] = value;
        else {
          const items = (config.values[key] ?? '').split(',');
          items[index] = value;
          config.values[key] = items.join(',');
        }
        if (!config.modified.includes(key)) config.modified.push(key);
      }
      onEdit?.(type);
    }
    await route.fulfill({ json: { type, ...config } });
  });
  await page.route('**/api/v1/printers/cover/**', (route) =>
    route.fulfill({ contentType: 'image/png', body: readFileSync(COVER) }),
  );
}
