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
