import { describe, expect, it } from 'vitest';

import { format } from './format';

describe('format', () => {
  it('fills boost::format placeholders, in any order', () => {
    expect(format('%1% is too close to %2%', 'Cube', 'Cone')).toBe('Cube is too close to Cone');
    expect(format('%2% vor %1%', 'a', 'b')).toBe('b vor a');
  });

  it('fills printf placeholders in order and by position', () => {
    expect(format('%s has %d objects', 'Plate', 3.7)).toBe('Plate has 3 objects');
    expect(format('%2$s, %1$s', 'a', 'b')).toBe('b, a');
    expect(format('%1$d connectors', 4)).toBe('4 connectors');
    expect(format('%.2f mm', 0.123456)).toBe('0.12 mm');
    expect(format('%zu items', 5)).toBe('5 items');
    expect(format('%f', 1)).toBe('1.000000');
  });

  it('keeps literal percent signs', () => {
    expect(format('100%% done')).toBe('100% done');
    expect(format('15%')).toBe('15%');
    expect(format('%1%%%', 20)).toBe('20%');
  });

  it('leaves a placeholder without an argument as it is', () => {
    expect(format('%1% and %2%', 'a')).toBe('a and %2%');
    expect(format('%s')).toBe('%s');
  });
});
