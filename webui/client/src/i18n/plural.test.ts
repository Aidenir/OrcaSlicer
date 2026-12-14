import { describe, expect, it } from 'vitest';

import { compilePlural } from './plural';

// The rules of the desktop's catalogs, with the forms they must give.
const RULES: [string, string, Record<number, number>][] = [
  ['de', '(n==1) ? 0 : 1', { 0: 1, 1: 0, 2: 1, 21: 1 }],
  ['es', '(n != 1)', { 0: 1, 1: 0, 5: 1 }],
  ['fr', '(n==0 || n==1) ? 0 : 1', { 0: 0, 1: 0, 2: 1 }],
  ['ja', '0', { 0: 0, 1: 0, 100: 0 }],
  ['cs', '(n==1 ? 0 : n>=2 && n<=4 ? 1 : 2)', { 1: 0, 2: 1, 4: 1, 5: 2, 22: 2 }],
  [
    'ru',
    '(n%10==1 && n%100!=11 ? 0 : n%10>=2 && n%10<=4 && (n%100<12 || n%100>14) ? 1 : 2)',
    { 1: 0, 2: 1, 5: 2, 11: 2, 12: 2, 21: 0, 22: 1, 25: 2, 111: 2, 112: 2 },
  ],
  [
    'lt',
    '(n%10==1 && (n%100<11 || n%100>19) ? 0 : n%10>=2 && n%10<=9 && (n%100<11 || n%100>19) ? 1 : 2)',
    { 1: 0, 2: 1, 9: 1, 10: 2, 11: 2, 19: 2, 21: 0, 29: 1 },
  ],
  [
    'uk',
    '((n%10==1 && n%100!=11) ? 0 : ((n%10 >= 2 && n%10 <=4 && (n%100 < 12 || n%100 > 14)) ? 1 : ((n%10 == 0 || (n%10 >= 5 && n%10 <=9)) || (n%100 >= 11 && n%100 <= 14)) ? 2 : 3))',
    { 1: 0, 2: 1, 5: 2, 11: 2, 0: 2, 21: 0 },
  ],
];

describe('compilePlural', () => {
  it.each(RULES)('evaluates the %s rule', (_language, expression, expected) => {
    const rule = compilePlural(expression);
    for (const [n, form] of Object.entries(expected)) expect(rule(Number(n)), `n = ${n}`).toBe(form);
  });

  it('follows C precedence and associativity', () => {
    expect(compilePlural('1 + 2 * 3')(0)).toBe(7);
    expect(compilePlural('10 - 4 - 3')(0)).toBe(3);
    expect(compilePlural('n < 5 == 1')(3)).toBe(1);
    expect(compilePlural('n ? 1 : n == 0 ? 2 : 3')(0)).toBe(2);
    expect(compilePlural('!n')(0)).toBe(1);
    expect(compilePlural('7 / 2')(0)).toBe(3);
  });

  it('uses the integer part of a count', () => {
    expect(compilePlural('(n==1) ? 0 : 1')(1.5)).toBe(0);
  });

  it.each(['n ==', 'alert(1)', 'n ? 1', '(n', 'n 1', ''])('rejects %j', (expression) => {
    expect(() => compilePlural(expression)).toThrow(SyntaxError);
  });
});
