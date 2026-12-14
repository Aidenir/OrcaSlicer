import { create } from 'zustand';

import { createTranslator, type Catalog, type Translator } from './catalog';
import { matchLanguage, SOURCE_LANGUAGE, toLanguageTag, type LanguageInfo } from './languages';

const STORAGE_KEY = 'orca.language';

interface I18nState {
  /** Languages with a catalog; empty until locales/index.json is read. */
  languages: LanguageInfo[];
  /** The language shown: the one chosen, or the best fit for the browser. */
  language: string;
  translator: Translator;
  status: 'loading' | 'ready' | 'error';
  setLanguage(code: string): Promise<void>;
}

const localesUrl = (file: string) => `${import.meta.env.BASE_URL}locales/${file}`;

async function fetchJson<T>(url: string): Promise<T> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url}: HTTP ${response.status}`);
  return (await response.json()) as T;
}

function storedLanguage(): string | null {
  try {
    return localStorage.getItem(STORAGE_KEY);
  } catch {
    return null;
  }
}

// The latest request wins when the language changes again before a catalog arrives.
let request = 0;

export const useI18n = create<I18nState>()((set) => ({
  languages: [],
  language: SOURCE_LANGUAGE,
  translator: createTranslator(null),
  status: 'loading',

  async setLanguage(code) {
    const id = ++request;
    set({ language: code, status: 'loading' });
    try {
      localStorage.setItem(STORAGE_KEY, code);
    } catch {
      // Storage may be disabled; the choice then lasts for this visit.
    }
    try {
      const catalog = await fetchJson<Catalog>(localesUrl(`${code}.json`));
      if (id !== request) return;
      set({ translator: createTranslator(catalog), status: 'ready' });
      document.documentElement.lang = toLanguageTag(code);
    } catch (error) {
      if (id !== request) return;
      console.error('Cannot load the catalog of', code, error);
      // Keep showing the language that is loaded.
      set((s) => ({ language: s.translator.language, status: 'error' }));
    }
  },
}));

/** Reads the language list, then loads the stored or best-fitting language. */
export async function initI18n(): Promise<void> {
  let languages: LanguageInfo[];
  try {
    languages = (await fetchJson<{ languages: LanguageInfo[] }>(localesUrl('index.json'))).languages;
  } catch (error) {
    console.error('Cannot load the language list', error);
    useI18n.setState({ status: 'error' });
    return;
  }
  useI18n.setState({ languages });
  const codes = languages.map((l) => l.code);
  const stored = storedLanguage();
  const language = stored && codes.includes(stored) ? stored : matchLanguage(navigator.languages, codes);
  await useI18n.getState().setLanguage(language);
}

/** The translator of the current language; components re-render when it changes. */
export const useT = () => useI18n((s) => s.translator);
