import { describe, expect, it } from 'vitest';

import {
  formatCompactCount,
  formatCompactWeight,
  formatDistance,
  formatPercent,
  rangeItems,
  shortTime,
} from './legend';

describe('the legend writes values as the desktop', () => {
  it('shortens times as short_time(get_time_dhms())', () => {
    expect(shortTime(0)).toBe('0s');
    expect(shortTime(0.79)).toBe('<1s');
    expect(shortTime(1)).toBe('1s');
    expect(shortTime(42.9)).toBe('42s');
    expect(shortTime(505.27)).toBe('8m25s');
    // With hours, seconds round the minutes.
    expect(shortTime(3600 + 5 * 60 + 29)).toBe('1h5m');
    expect(shortTime(3600 + 5 * 60 + 30)).toBe('1h6m');
    expect(shortTime(3600 + 59 * 60 + 45)).toBe('2h0m');
    expect(shortTime(2 * 86400 + 3 * 3600 + 4 * 60)).toBe('2d3h4m');
  });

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
});
