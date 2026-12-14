/** An entry of locales/index.json (webui/protocol/i18n.md). */
export interface LanguageInfo {
  /** Catalog code, as the desktop names its catalogs: "de", "pt_BR", "zh_CN". */
  code: string;
  /** The language's own name for itself. */
  name: string;
  translated: number;
  total: number | null;
}

export const SOURCE_LANGUAGE = 'en';

/** The BCP 47 tag of a catalog code, for <html lang> and Intl: "pt_BR" → "pt-BR". */
export function toLanguageTag(code: string): string {
  return code.replace('_', '-');
}

// Chinese is offered as zh_CN (simplified) and zh_TW (traditional); browsers may name it by script.
function chineseCatalog(tag: string): string {
  return /^zh-(hant|tw|hk|mo)\b/.test(tag) ? 'zh_TW' : 'zh_CN';
}

/** The catalog that best fits the browser's preferred languages, or the source language. */
export function matchLanguage(preferred: readonly string[], available: readonly string[]): string {
  const byTag = new Map(available.map((code) => [toLanguageTag(code).toLowerCase(), code]));
  for (const raw of preferred) {
    const tag = raw.toLowerCase().replace('_', '-');
    const exact = byTag.get(tag);
    if (exact) return exact;
    const base = tag.split('-')[0]!;
    if (base === 'zh') {
      const chinese = chineseCatalog(tag);
      if (available.includes(chinese)) return chinese;
    }
    const sameBase = available.find((code) => code.toLowerCase().split('_')[0] === base);
    if (sameBase) return sameBase;
  }
  return SOURCE_LANGUAGE;
}
