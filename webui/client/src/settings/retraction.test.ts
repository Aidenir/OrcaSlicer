import { expect, test } from 'vitest';
import { retractionReason, printerChanges } from './retraction';

test('firmware, lift and wiping dependencies use the current nozzle variant', () => {
  const values = {
    retraction_length: '0,1',
    z_hop: '0,0.3',
    z_hop_types: 'Normal Lift,Slope Lift',
    wipe: '0,1',
    retract_before_wipe: '0%,100%',
  };
  for (const key of ['retraction_speed', 'retract_lift_above', 'travel_slope', 'retract_before_wipe']) {
    expect(retractionReason(key, values, 0)).toBeTruthy();
    expect(retractionReason(key, values, 1)).toBeUndefined();
  }
  expect(retractionReason('retract_after_wipe', values, 1)).toBeTruthy();
  expect(retractionReason('retraction_length', { ...values, use_firmware_retraction: '1' }, 1)).toBeTruthy();
});

test('changing wipe percentages never exceeds one full retraction and preserves the other nozzle', () => {
  const values = { retract_before_wipe: '90%,60%', retract_after_wipe: '0%,30%' };
  expect(printerChanges('retract_before_wipe', '85%', 1, values)).toEqual([
    { key: 'retract_before_wipe', value: '85%', index: 1 },
    { key: 'retract_after_wipe', value: '15%', index: 1 },
  ]);
  expect(printerChanges('retract_after_wipe', '65%', 1, values)).toEqual([
    { key: 'retract_after_wipe', value: '40%', index: 1 },
  ]);
});
