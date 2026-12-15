import { expect, test } from 'vitest';
import { mergeReport, type Devices } from './state';

const devices: Devices = [
  { id: 'replay', model_id: 'N7', revision: 4, simulated: true, state: { percent: 15, layer_num: 2 } },
];
const report = { id: 'replay', revision: 5, patch: { percent: 40 } };

test('merges consecutive status reports and replaces state on replay restart', () => {
  expect(mergeReport(devices, report)?.[0]?.state).toEqual({ percent: 40, layer_num: 2 });
  expect(mergeReport(devices, { ...report, replace: true })?.[0]?.state).toEqual({ percent: 40 });
  expect(devices[0]?.state.percent).toBe(15);
});
test('ignores old events and requests snapshots for gaps or unknown printers', () => {
  expect(mergeReport(devices, { ...report, revision: 3 })).toBe(devices);
  expect(mergeReport(devices, { ...report, revision: 6 })).toBeUndefined();
  expect(mergeReport(devices, { ...report, id: 'other' })).toBeUndefined();
});
