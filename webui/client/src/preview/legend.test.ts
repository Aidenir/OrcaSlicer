import { describe, expect, it } from 'vitest';

import {
  canSwitchTimeMode,
  formatCompactCount,
  formatCompactWeight,
  formatDistance,
  formatPercent,
  rangeItems,
} from './legend';

describe('the legend writes values as the desktop', () => {
  it('writes percentages, distances, counts and weights', () => {
    expect(formatPercent(0)).toBe('0');
    expect(formatPercent(0.0005)).toBe('<0.1');
    expect(formatPercent(0.1234)).toBe('12.3');
    expect(formatDistance(999.4)).toBe('999mm');
    expect(formatDistance(3473.75)).toBe('3.47m');
    expect(formatCompactCount(836)).toBe('836');
    expect(formatCompactCount(1000)).toBe('1K');
    expect(formatCompactCount(1250)).toBe('1.2K');
    expect(formatCompactCount(3_400_000)).toBe('3.4M');
    expect(formatCompactWeight(4.006)).toBe('4.01g');
    expect(formatCompactWeight(1250)).toBe('1.25kg');
    expect(formatCompactWeight(-2)).toBe('-2.00g');
  });

  it("lists a range's values from the highest, as append_range", () => {
    const palette: [number, number, number][] = [
      [0, 0, 1],
      [0, 0, 2],
      [0, 0, 3],
    ];
    expect(rangeItems({ values: [0.2], palette, logarithmic: false }, 2)).toEqual([
      { color: [0, 0, 1], label: '0.20' },
    ]);
    // Two values take the gradient's two ends.
    expect(rangeItems({ values: [10, 60], palette, logarithmic: false }, 0)).toEqual([
      { color: [0, 0, 3], label: '60' },
      { color: [0, 0, 1], label: '10' },
    ]);
    expect(rangeItems({ values: [1, 2, 3], palette, logarithmic: false }, 1).map((i) => i.label)).toEqual([
      '3.0',
      '2.0',
      '1.0',
    ]);
    expect(rangeItems({ values: [], palette, logarithmic: false }, 1)).toEqual([]);
  });

  it('offers the other time mode only when it shows a different time', () => {
    expect(canSwitchTimeMode([600, 0])).toBe(false);
    expect(canSwitchTimeMode([600, 600.4])).toBe(false);
    expect(canSwitchTimeMode([600, 720])).toBe(true);
    expect(canSwitchTimeMode([])).toBe(false);
  });
});
