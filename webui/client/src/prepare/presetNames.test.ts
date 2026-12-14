import { describe, expect, it } from 'vitest';

import { createTranslator } from '../i18n/catalog';
import { nameMessage, proposedName } from './presetNames';

const tr = createTranslator({
  format: 1,
  language: 'de',
  nplurals: 2,
  plural: 'n != 1',
  messages: {
    'PresetName\u0004Copy': 'Kopie',
    'Preset "%1%" already exists.': 'Voreinstellung "%1%" existiert bereits.',
  },
});

const preset = (name: string, kind: 'system' | 'user' | 'default') => ({
  name,
  label: name,
  vendor: '',
  kind,
});

describe('proposedName', () => {
  it('proposes a copy of a system preset, in the language shown', () => {
    expect(proposedName(tr, preset('0.20mm Standard', 'system'), '0.20mm Standard')).toBe(
      '0.20mm Standard - Kopie',
    );
  });

  it("proposes a user preset's own name, so that it is saved over itself", () => {
    expect(proposedName(tr, preset('Mine', 'user'), 'Mine')).toBe('Mine');
  });

  it('proposes "Untitled" for a default preset', () => {
    expect(proposedName(tr, preset('- default -', 'default'), '- default -')).toBe('Untitled');
  });
});

describe('nameMessage', () => {
  it("shows the desktop's message for each reason, translated", () => {
    expect(nameMessage(tr.t, { status: 'warning', reason: 'exists', message: '' }, 'Mine')).toEqual([
      'Voreinstellung "Mine" existiert bereits.',
      'Please note that saving will overwrite the current preset.',
    ]);
    expect(
      nameMessage(tr.t, { status: 'invalid', reason: 'illegal_characters', message: '' }, 'a/b'),
    ).toEqual(['Name is invalid;', 'illegal characters: <>[]:/\\|?*"']);
    expect(nameMessage(tr.t, { status: 'valid', reason: '', message: '' }, 'Mine')).toEqual([]);
  });
});
