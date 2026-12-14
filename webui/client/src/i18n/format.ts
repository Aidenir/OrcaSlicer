// Fills the placeholders of a translated message. The desktop's msgids use both
// boost::format ("%1%") and printf ("%s", "%d", "%.1f", "%1$s") placeholders; translations
// may reorder the numbered ones. "%%" is a literal percent sign.

export type FormatArg = string | number;

const PLACEHOLDER =
  /%(?:(%)|(\d+)%|(?:(\d+)\$)?[-+ #0]*(\d+)?(?:\.(\d+))?(?:hh|h|ll|l|z|j|t|L)?([sdiufFeEgGxXc]))/g;

function render(value: FormatArg, conversion: string, precision: string | undefined): string {
  if (typeof value === 'string' || conversion === 's') return String(value);
  switch (conversion) {
    case 'd':
    case 'i':
    case 'u':
      return String(Math.trunc(value));
    case 'f':
    case 'F':
      return value.toFixed(precision === undefined ? 6 : Number(precision));
    case 'e':
    case 'E': {
      const text = value.toExponential(precision === undefined ? 6 : Number(precision));
      return conversion === 'E' ? text.toUpperCase() : text;
    }
    case 'x':
      return Math.trunc(value).toString(16);
    case 'X':
      return Math.trunc(value).toString(16).toUpperCase();
    case 'c':
      return String.fromCharCode(value);
    default:
      return precision === undefined ? String(value) : value.toPrecision(Number(precision) || 1);
  }
}

export function format(message: string, ...args: FormatArg[]): string {
  let next = 0;
  return message.replace(
    PLACEHOLDER,
    (
      whole,
      percent?: string,
      boostIndex?: string,
      position?: string,
      _width?: string,
      precision?: string,
      conversion?: string,
    ) => {
      if (percent) return '%';
      if (boostIndex) {
        const value = args[Number(boostIndex) - 1];
        return value === undefined ? whole : String(value);
      }
      const index = position ? Number(position) - 1 : next++;
      const value = args[index];
      return value === undefined ? whole : render(value, conversion!, precision);
    },
  );
}
