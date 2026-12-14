import { describe, expect, it } from 'vitest';

import { elementOf, escapeString, isVector, joinStrings, splitStrings, unescapeString } from './values';

describe('settings values', () => {
  it('reads and writes the C escapes of a string value', () => {
    const text = 'G28 ; home\nM104 S{temp}\\done';
    expect(escapeString(text)).toBe('G28 ; home\\nM104 S{temp}\\\\done');
    expect(unescapeString(escapeString(text))).toBe(text);
  });

  it('splits a strings value as libslic3r writes it', () => {
    expect(splitStrings('a;b')).toEqual(['a', 'b']);
    expect(splitStrings('"with space";"semi;colon";plain')).toEqual(['with space', 'semi;colon', 'plain']);
    expect(splitStrings('"say \\"hi\\"\\nbye"')).toEqual(['say "hi"\nbye']);
    expect(splitStrings('""')).toEqual(['']);
    expect(splitStrings('')).toEqual([]);
    expect(splitStrings(joinStrings(['x y', 'a;b', 'q"', 'l1\nl2']))).toEqual(['x y', 'a;b', 'q"', 'l1\nl2']);
  });

  it('picks one element of a vector value', () => {
    expect(elementOf('floats', '0.4,0.6', 1)).toBe('0.6');
    expect(elementOf('strings', 'a;"b c"', 1)).toBe('b c');
    expect(elementOf('float', '0.2', undefined)).toBe('0.2');
    expect(elementOf('floats', '0.4', 3)).toBe('');
    expect(isVector('floats')).toBe(true);
    expect(isVector('float')).toBe(false);
    expect(isVector('ints_groups')).toBe(false);
  });
});
