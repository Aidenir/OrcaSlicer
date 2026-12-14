import { describe, expect, it } from 'vitest';

import { shortTime } from './time';

describe('shortTime', () => {
  it('writes times as the desktop does', () => {
    expect(shortTime(0)).toBe('0s');
    expect(shortTime(0.4)).toBe('<1s');
    expect(shortTime(59.6)).toBe('59s');
    expect(shortTime(125)).toBe('2m5s');
    expect(shortTime(3725)).toBe('1h2m');
    expect(shortTime(3755)).toBe('1h3m');
    expect(shortTime(90061)).toBe('1d1h1m');
  });
});
