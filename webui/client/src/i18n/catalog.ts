import { format, type FormatArg } from './format';
import { compilePlural } from './plural';

/** A language's messages, as webui/tools/po2json.py writes them (webui/protocol/i18n.md). */
export interface Catalog {
  format: 1;
  language: string;
  nplurals: number;
  plural: string;
  showSource?: string[];
  messages: Record<string, string | string[]>;
}

/** gettext's separator between a message's context and its msgid. */
const CONTEXT_SEPARATOR = '\u0004';

/**
 * Looks messages up by their English msgid, as the desktop's _L, _L_CONTEXT and _L_PLURAL do,
 * and fills placeholders from the remaining arguments. A message the catalog lacks stays English.
 */
export interface Translator {
  readonly language: string;
  t(msgid: string, ...args: FormatArg[]): string;
  /** A message with a context (msgctxt), for words with more than one sense. */
  tc(context: string, msgid: string, ...args: FormatArg[]): string;
  /** A message about a count: picks the language's plural form for n. */
  tn(singular: string, plural: string, n: number, ...args: FormatArg[]): string;
}

export function createTranslator(catalog: Catalog | null): Translator {
  const showSource = new Set(catalog?.showSource);
  const messages = catalog?.messages ?? {};
  const rule = catalog ? compilePlural(catalog.plural) : (n: number) => (n === 1 ? 0 : 1);

  const lookup = (key: string, fallback: string): string => {
    const found = messages[key];
    return typeof found === 'string' ? found : fallback;
  };

  return {
    language: catalog?.language ?? 'en',
    t: (msgid, ...args) => {
      const text = format(lookup(msgid, msgid), ...args);
      if (!showSource.has(msgid)) return text;
      const source = format(msgid, ...args);
      return text === source ? text : text + '\n\n' + source;
    },
    tc: (context, msgid, ...args) => format(lookup(context + CONTEXT_SEPARATOR + msgid, msgid), ...args),
    tn: (singular, plural, n, ...args) => {
      const forms = messages[singular];
      const text = Array.isArray(forms)
        ? (forms[rule(n)] ?? forms[forms.length - 1]!)
        : n === 1
          ? singular
          : plural;
      return format(text, ...args);
    },
  };
}
