import { expect, it } from 'vitest';
import { sliderFor } from './slider';
it('keeps solid infill one step above 40% without treating intermediate values as solid', () => {
  const option = { type: 'percent', sidetext: '%', max: 100 } as const;
  const slider = sliderFor('sparse_infill_density', option, '78%')!;
  expect(slider.position).toBe(40);
  expect(slider.format(41)).toBe('100%');
  expect(sliderFor('sparse_infill_density', option, '100%')?.position).toBe(41);
  expect(sliderFor('sparse_infill_density', { ...option, max: 80 }, '15%')?.max).toBe(40);
});
it('clips layer stops to the live limits and skips non-numeric settings', () => {
  const option = { type: 'float', sidetext: 'mm', min: 0.082, max: 0.323 } as const;
  expect(sliderFor('layer_height', option, '0.2')).toMatchObject({ min: 0.085, max: 0.32, step: 0.005 });
  expect(sliderFor('layer_height', option, 'nil')).toBeUndefined();
});

it('uses the printer extruder envelope, including heights above the default window', () => {
  const field = { type: 'float', sidetext: 'mm' } as const;
  const printer = { min_layer_height: '0.12,0.08', max_layer_height: '0.28,0.56' };
  expect(sliderFor('layer_height', field, '0.2', printer)).toMatchObject({ min: 0.08, max: 0.56 });
  expect(
    sliderFor('initial_layer_print_height', field, '0.2', { min_layer_height: '0', max_layer_height: '0' }),
  ).toMatchObject({ min: 0.04, max: 0.4 });
  expect(
    sliderFor('layer_height', field, '0.2', { min_layer_height: '0.2', max_layer_height: '0.1' }),
  ).toBeUndefined();
});
