import { ICON_REPLACEMENTS, type IconName } from './icons.gen';

/**
 * An icon's SVG source as the desktop draws it in a theme: BitmapCache::load_svg replaces colours
 * in the source text, one after another, before rasterizing it.
 */
export function themedSvg(name: string, svg: string, dark: boolean): string {
  if (name.includes('printer_thumbnail')) return svg;
  const table = dark
    ? name.includes('toggle_on')
      ? ICON_REPLACEMENTS.darkToggleOn
      : ICON_REPLACEMENTS.dark
    : ICON_REPLACEMENTS.light;
  return table.reduce((text, [from, to]) => text.split(from).join(to), svg);
}

const sources = new Map<IconName, Promise<string>>();
const urls = new Map<string, string>();

const key = (name: IconName, dark: boolean) => `${dark ? 'd' : 'l'}:${name}`;

function fetchSource(name: IconName): Promise<string> {
  let source = sources.get(name);
  if (!source) {
    source = fetch(`${import.meta.env.BASE_URL}icons/${encodeURIComponent(name)}.svg`).then((r) => {
      if (!r.ok) throw new Error(`icon ${name}: HTTP ${r.status}`);
      return r.text();
    });
    // Let a failed fetch be tried again later.
    source.catch(() => sources.delete(name));
    sources.set(name, source);
  }
  return source;
}

/** The object URL of a themed icon, if it is already loaded. */
export function peekIconUrl(name: IconName, dark: boolean): string | undefined {
  return urls.get(key(name, dark));
}

/** Loads an icon and returns an object URL of it in the theme. URLs live as long as the page. */
export async function loadIconUrl(name: IconName, dark: boolean): Promise<string> {
  const cached = peekIconUrl(name, dark);
  if (cached) return cached;
  const svg = themedSvg(name, await fetchSource(name), dark);
  const k = key(name, dark);
  let url = urls.get(k);
  if (!url) {
    url = URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' }));
    urls.set(k, url);
  }
  return url;
}
