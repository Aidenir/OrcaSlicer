// How the desktop's preview legend writes its values (GCodeViewer::render_legend and its helpers),
// kept apart from the component so they can be tested.

import type { ColorRange, Rgb } from './vgcode/vgcode';

/** get_time_dhms then short_time (libslic3r/Utils.hpp): "1h5m", "8m25s", "42s", "<1s". */
export function shortTime(seconds: number): string {
  let s = Math.max(0, seconds);
  let days = Math.trunc(s / 86400);
  s -= days * 86400;
  let hours = Math.trunc(s / 3600);
  s -= hours * 3600;
  let minutes = Math.trunc(s / 60);
  s -= minutes * 60;
  // get_time_dhms prints the fraction only under one second.
  const secs = days + hours + minutes > 0 || s > 1 ? Math.trunc(s) : s;
  if (days + hours > 0 && secs >= 30 && ++minutes === 60) {
    minutes = 0;
    if (++hours === 24) {
      hours = 0;
      ++days;
    }
  }
  if (days > 0) return `${days}d${hours}h${minutes}m`;
  if (hours > 0) return `${hours}h${minutes}m`;
  if (minutes > 0) return `${minutes}m${Math.trunc(secs)}s`;
  if (secs >= 1) return `${Math.trunc(secs)}s`;
  if (secs > 0) return '<1s';
  return '0s';
}

/** format_percent: a share of 0..1 as a percentage without the sign. */
export function formatPercent(share: number): string {
  if (share === 0) return '0';
  return share > 0.001 ? (share * 100).toFixed(1) : '<0.1';
}

/** format_distance (metric). */
export function formatDistance(mm: number): string {
  return Math.abs(mm) < 1000 ? `${mm.toFixed(0)}mm` : `${(mm / 1000).toFixed(2)}m`;
}

/** format_compact_count: 836, 1.2K, 3M. */
export function formatCompactCount(value: number): string {
  const n = Math.max(0, Math.trunc(value));
  if (n < 1000) return String(n);
  const suffixes = ['', 'K', 'M', 'B', 'T', 'P', 'E'];
  let index = 0;
  let divisor = 1;
  while (index + 1 < suffixes.length && n / divisor >= 1000) {
    divisor *= 1000;
    ++index;
  }
  const whole = Math.trunc(n / divisor);
  const tenths = Math.trunc(((n % divisor) * 10) / divisor);
  return `${whole}${tenths ? `.${tenths}` : ''}${suffixes[index]}`;
}

/** format_compact_weight (metric): 4.01g, 1.25kg. */
export function formatCompactWeight(grams: number): string {
  let value = Math.abs(grams);
  let unit = 'g';
  if (value >= 1e6) {
    value /= 1e6;
    unit = 't';
  } else if (value >= 1000) {
    value /= 1000;
    unit = 'kg';
  }
  return `${grams < 0 ? '-' : ''}${value.toFixed(2)}${unit}`;
}

/** A length of filament in metres, as the legend's "%.2f m". */
export function formatMetres(m: number): string {
  return `${m.toFixed(2)} m`;
}

/**
 * The rows append_range draws for a colour range, from the top: its values with their colours,
 * highest first.
 */
export function rangeItems(range: ColorRange, decimals: number): { color: Rgb; label: string }[] {
  const { values, palette } = range;
  const item = (i: number, value: number) => ({ color: palette[i]!, label: value.toFixed(decimals) });
  if (values.length === 0 || palette.length === 0) return [];
  if (values.length === 1) return [item(0, values[0]!)];
  if (values.length === 2) return [item(palette.length - 1, values[1]!), item(0, values[0]!)];
  const items = [];
  for (let i = Math.min(palette.length, values.length) - 1; i >= 0; --i) items.push(item(i, values[i]!));
  return items;
}

/** An [r, g, b] of 0–255 as a CSS colour. */
export function cssColor([r, g, b]: readonly number[]): string {
  return `rgb(${r} ${g} ${b})`;
}
