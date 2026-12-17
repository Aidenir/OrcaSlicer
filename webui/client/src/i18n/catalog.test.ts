import { describe, expect, it } from 'vitest';

import { createTranslator, type Catalog } from './catalog';

const czech: Catalog = {
  format: 1,
  language: 'cs',
  nplurals: 3,
  plural: '(n==1 ? 0 : n>=2 && n<=4 ? 1 : 2)',
  messages: {
    Prepare: 'Příprava',
    'Device status\u0004Prepare': 'Připravuje se',
    '%1% is too close to others': '%1% je příliš blízko ostatním',
    '%1% object': ['%1% objekt', '%1% objekty', '%1% objektů'],
  },
};

describe('createTranslator', () => {
  const { t, tc, tn, language } = createTranslator(czech);

  it('translates by msgid and fills placeholders', () => {
    expect(language).toBe('cs');
    expect(t('Prepare')).toBe('Příprava');
    expect(t('%1% is too close to others', 'Cube')).toBe('Cube je příliš blízko ostatním');
  });

  it('fills both versions of a confirmation awaiting review', () => {
    const key = 'Delete %s?';
    const translator = createTranslator({
      ...czech,
      showSource: [key],
      messages: { [key]: 'Smazat %s?' },
    });
    expect(translator.t(key, 'Cube')).toBe('Smazat Cube?\n\nDelete Cube?');
  });

  it('keeps contexts apart', () => {
    expect(tc('Device status', 'Prepare')).toBe('Připravuje se');
    expect(tc('Unknown', 'Prepare')).toBe('Prepare');
  });

  it('picks the plural form for the count', () => {
    expect(tn('%1% object', '%1% objects', 1, 1)).toBe('1 objekt');
    expect(tn('%1% object', '%1% objects', 3, 3)).toBe('3 objekty');
    expect(tn('%1% object', '%1% objects', 7, 7)).toBe('7 objektů');
  });

  it('falls back to English for messages the catalog lacks', () => {
    expect(t('Preview')).toBe('Preview');
    expect(tn('%1% file', '%1% files', 1, 1)).toBe('1 file');
    expect(tn('%1% file', '%1% files', 2, 2)).toBe('2 files');
  });

  it('works without a catalog', () => {
    const english = createTranslator(null);
    expect(english.language).toBe('en');
    expect(english.t('Prepare')).toBe('Prepare');
    expect(english.tn('%1% object', '%1% objects', 0, 0)).toBe('0 objects');
  });
});
