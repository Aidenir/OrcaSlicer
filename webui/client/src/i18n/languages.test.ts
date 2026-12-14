import { describe, expect, it } from 'vitest';

import { matchLanguage, toLanguageTag } from './languages';

const AVAILABLE = ['ca', 'de', 'en', 'fr', 'pt_BR', 'zh_CN', 'zh_TW'];

describe('matchLanguage', () => {
  it.each([
    [['de-DE', 'en'], 'de'],
    [['pt-BR'], 'pt_BR'],
    [['pt-PT'], 'pt_BR'],
    [['zh-TW'], 'zh_TW'],
    [['zh-Hant-HK'], 'zh_TW'],
    [['zh-Hans'], 'zh_CN'],
    [['zh'], 'zh_CN'],
    [['sv', 'fr-CA'], 'fr'],
    [['xx'], 'en'],
    [[], 'en'],
  ])('maps %j to %s', (preferred, expected) => {
    expect(matchLanguage(preferred, AVAILABLE)).toBe(expected);
  });
});

describe('toLanguageTag', () => {
  it('turns catalog codes into BCP 47 tags', () => {
    expect(toLanguageTag('pt_BR')).toBe('pt-BR');
    expect(toLanguageTag('de')).toBe('de');
  });
});
