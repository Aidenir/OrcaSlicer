/**
 * Settings values as preset files write them (ConfigOption::serialize), and the parts of them a
 * settings field edits: one element of a vector setting, or the text of a string setting.
 */

/** The text of a string value: libslic3r writes strings with C escapes (escape_string_cstyle). */
export function unescapeString(value: string): string {
  return value.replace(/\\(.)/g, (_, c: string) => (c === 'n' ? '\n' : c === 'r' ? '\r' : c));
}

export function escapeString(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/\n/g, '\\n').replace(/\r/g, '\\r');
}

/** The elements of a strings value: each quoted where needed, separated by ";" (escape_strings_cstyle). */
export function splitStrings(value: string): string[] {
  const out: string[] = [];
  let i = 0;
  while (i <= value.length) {
    let item = '';
    if (value[i] === '"') {
      i++;
      while (i < value.length && value[i] !== '"') {
        if (value[i] === '\\' && i + 1 < value.length) {
          const c = value[i + 1]!;
          item += c === 'n' ? '\n' : c === 'r' ? '\r' : c;
          i += 2;
        } else item += value[i++];
      }
      i++; // the closing quote
      while (i < value.length && value[i] !== ';') i++;
    } else {
      const end = value.indexOf(';', i);
      item = value.slice(i, end < 0 ? value.length : end);
      i = end < 0 ? value.length : end;
    }
    out.push(item);
    i++; // the separator
    if (i > value.length) break;
  }
  return value === '' ? [] : out;
}

export function joinStrings(items: readonly string[]): string {
  return items
    .map(
      (s) => `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n').replace(/\r/g, '\\r')}"`,
    )
    .join(';');
}

/** The element of a vector value that a field shows; the whole value for a scalar. */
export function elementOf(type: string, value: string, index: number | undefined): string {
  if (index === undefined) return value;
  if (type === 'strings') return splitStrings(value)[index] ?? '';
  return value.split(',')[index] ?? '';
}

export const isVector = (type: string) =>
  type.endsWith('s') && type !== 'points_groups' && type !== 'ints_groups';
