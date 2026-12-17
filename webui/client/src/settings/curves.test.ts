import { expect, it } from 'vitest';
import { readCurve, validCurve, writeCurve } from './curves';
import { joinStrings, splitStrings } from './values';
it('round trips the flow table and rejects invalid points', () => {
  const value = joinStrings(['0,0', '\n0.2,0.4444', '\n10,1']);
  const curve = readCurve(value, false);
  expect(writeCurve(value, false, curve.points, 100, 100)).toBe(value);
  expect(
    validCurve(
      [
        [0, 1],
        [0, 2],
      ],
      false,
    ),
  ).toBe(false);
  expect(
    validCurve(
      [
        [1, 0],
        [0, 2],
      ],
      false,
    ),
  ).toBe(false);
  expect(
    validCurve(
      [
        [0, 1],
        [1, NaN],
      ],
      false,
    ),
  ).toBe(false);
});
it('keeps desktop handles on width changes and preserves the other filament', () => {
  const value = joinStrings(['120 100 6.6 6.8| 0.05 6.6 0.45 6.8', 'other']);
  const { points } = readCurve(value, true);
  expect(points).toEqual([
    [0.25, 6.6],
    [0.5, 6.8],
  ]);
  expect(splitStrings(writeCurve(value, true, points, 130, 100))).toEqual([
    '130 100 6.6 6.8| 0.05 6.6 0.45 6.8',
    'other',
  ]);
  points[0]![1] = 7;
  expect(splitStrings(writeCurve(value, true, points, 130, 100))[0]).toBe('130 100 7 6.8| 0.125 7 0.375 6.8');
});
