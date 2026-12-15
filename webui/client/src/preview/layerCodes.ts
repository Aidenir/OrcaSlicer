// The layer slider's codes (ticks) as the desktop's IMSlider and TickCodeInfo keep them: a colour or
// filament change, a pause, custom G-code or the printer's template G-code before a layer. The plate
// stores them by height (CustomGCodes in openapi.yaml); the slider works with them by layer.

import type { components } from '../api/schema.gen';

export type CustomGCodes = components['schemas']['CustomGCodes'];
export type CodeItem = CustomGCodes['gcodes'][number];
export type CodeType = CodeItem['type'];
export type CodeMode = NonNullable<CustomGCodes['mode']>;

/** A code on a layer of the slider, from 0 (TickCode). */
export interface Tick {
  tick: number;
  type: CodeType;
  /** From 1. */
  extruder: number;
  color: string;
  extra: string;
}

/** How the menus treat codes on this plate (IMSlider::SetModeAndOnlyExtruder). */
export interface SliderMode {
  mode: Exclude<CodeMode, ''>;
  /** The filament the plate's objects print with, from 1, when there are several; else -1. */
  onlyExtruder: number;
  /** Whether the menus offer Change Filament: the plate's objects all print with one filament. */
  canChangeColor: boolean;
}

/**
 * A layer's height the G-code writes with three decimals, so heights this close are the same layer
 * (IMSlider's epsilon()).
 */
const EPSILON = 0.0011;

/** IMSlider::get_tick_from_value with force_lower_bound: the first layer at or above a height, or -1. */
export function tickOf(zs: ArrayLike<number>, z: number): number {
  let lo = 0;
  let hi = zs.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (zs[mid]! < z - EPSILON) lo = mid + 1;
    else hi = mid;
  }
  return lo < zs.length ? lo : -1;
}

/** IMSlider::SetTicksValues: the stored codes on their layers, one per layer, by layer. */
export function ticksFrom(codes: CustomGCodes | undefined, zs: ArrayLike<number>): Tick[] {
  const ticks = new Map<number, Tick>();
  for (const item of codes?.gcodes ?? []) {
    const tick = tickOf(zs, item.print_z);
    // A std::set keeps the first code of a layer.
    if (tick >= 0 && !ticks.has(tick))
      ticks.set(tick, {
        tick,
        type: item.type,
        extruder: item.extruder,
        color: item.color ?? '',
        extra: item.extra ?? '',
      });
  }
  return [...ticks.values()].sort((a, b) => a.tick - b.tick);
}

/**
 * IMSlider::GetTicksValues: the codes to store, at their layers' heights, in the slider's mode. The
 * viewer's heights are single precision; the G-code's have three decimals, so four keep them.
 */
export function codesFrom(
  ticks: readonly Tick[],
  zs: ArrayLike<number>,
  mode: SliderMode['mode'],
): CustomGCodes {
  return {
    mode,
    gcodes: ticks
      .filter((t) => t.tick < zs.length)

      .map((t) => ({
        print_z: Math.round(zs[t.tick]! * 1e4) / 1e4,
        type: t.type,
        extruder: t.extruder,
        color: t.color,
        extra: t.extra,
      })),
  };
}

/**
 * Preview::update_layers_slider_mode: with several filaments, the plate's objects print with the
 * first one's, and the filament can be changed only when they all use the same one.
 */
export function sliderMode(filaments: number, plateExtruders: readonly number[]): SliderMode {
  if (filaments <= 1 || plateExtruders.length === 0)
    return { mode: 'SingleExtruder', onlyExtruder: -1, canChangeColor: true };
  const first = plateExtruders[0]!;
  return {
    mode: 'MultiAsSingle',
    onlyExtruder: first,
    canChangeColor: plateExtruders.every((e) => e === first),
  };
}

/**
 * The ticks as the slider shows them after a slice (IMSlider::SetTicksValues): no filament changes
 * when the plate's objects print with several filaments, and no codes at all on a plate printed by
 * object. When this drops codes, the desktop stores what is left.
 */
export function shownTicks(ticks: readonly Tick[], mode: SliderMode, byObject: boolean): Tick[] {
  if (byObject) return [];
  if (!mode.canChangeColor) return ticks.filter((t) => t.type !== 'ToolChange');
  return [...ticks];
}

const insert = (ticks: readonly Tick[], tick: Tick) =>
  [...ticks.filter((t) => t.tick !== tick.tick), tick].sort((a, b) => a.tick - b.tick);

/** TickCodeInfo::get_color_for_tick, but for the default colours of a single filament's colour changes. */
function colorForTick(
  ticks: readonly Tick[],
  tick: number,
  type: CodeType,
  extruder: number,
  colors: readonly string[],
) {
  let color = colors[extruder - 1] ?? '';
  if (type === 'ColorChange')
    for (const t of [...ticks].reverse())
      if (t.tick < tick && t.type === 'ColorChange' && t.extruder === extruder) {
        color = t.color;
        break;
      }
  return color;
}

/**
 * IMSlider::add_code_as_tick: a pause, template, filament or colour change on a layer. A layer that
 * holds a code can only have it turned into a filament or colour change. Returns undefined when
 * nothing changes.
 */
export function addCode(
  ticks: readonly Tick[],
  tick: number,
  type: CodeType,
  mode: SliderMode,
  colors: readonly string[],
  selectedExtruder = -1,
): Tick[] | undefined {
  const extruder = selectedExtruder > 0 ? selectedExtruder : Math.max(1, mode.onlyExtruder);
  const existing = ticks.find((t) => t.tick === tick);
  const changes = type === 'ToolChange' || type === 'ColorChange';
  if (existing && !changes) return undefined;
  let color = '';
  if (changes) {
    color = colorForTick(ticks, tick, type, extruder, colors);
    if (!color) return undefined;
  }
  return insert(ticks, { tick, type, extruder, color, extra: existing?.extra ?? '' });
}

/** IMSlider::add_custom_gcode: custom G-code on a layer, in place of any code there. */
export function addCustomGcode(
  ticks: readonly Tick[],
  tick: number,
  gcode: string,
  mode: SliderMode,
): Tick[] {
  return insert(ticks, {
    tick,
    type: 'Custom',
    extruder: Math.max(1, mode.onlyExtruder),
    color: '',
    extra: gcode,
  });
}

export function deleteTick(ticks: readonly Tick[], tick: number): Tick[] {
  return ticks.filter((t) => t.tick !== tick);
}

/** The label of a code beside the groove (IMSlider::draw_custom_label_block), a desktop msgid. */
export function codeLabel(type: CodeType): string {
  switch (type) {
    case 'ColorChange':
    case 'ToolChange':
      return 'Color';
    case 'PausePrint':
      return 'Pause';
    case 'Template':
      return 'Template';
    case 'Custom':
      return 'Custom';
  }
}

/**
 * A layer's estimated time as the slider shows it (IMSlider::get_label, ltEstimatedTime): the print's
 * time up to the end of that layer, as short_and_splitted_time(get_time_dhms(seconds)).
 */
export function layerTimeLabel(cumulative: ArrayLike<number>, layer: number): string {
  const time = cumulative[layer];
  if (time === undefined) return '';
  let rest = Math.max(0, time);
  const days = Math.trunc(rest / 86400);
  rest -= days * 86400;
  const hours = Math.trunc(rest / 3600);
  rest -= hours * 3600;
  const minutes = Math.trunc(rest / 60);
  const seconds = Math.trunc(rest - minutes * 60);
  if (days > 0) return `${days}d${hours}h${minutes}m`;
  if (hours > 0) return `${hours}h${minutes}m${seconds}s`;
  if (minutes > 0) return `${minutes}m${seconds}s`;
  return `${seconds}s`;
}

/** IMSlider::SetLayersTimes: each layer's time added to those before it. */
export function cumulativeTimes(times: ArrayLike<number>): number[] {
  const out: number[] = [];
  let sum = 0;
  for (let i = 0; i < times.length; ++i) out.push((sum += times[i]!));
  return out;
}

/**
 * The tooltip of a code (IMSlider::show_tooltip): the print's time when the layer starts, then what the
 * code does, with the printer's pause or template G-code. `t` translates a msgid. Empty for a colour
 * change, which the desktop shows no tooltip for.
 */
export function codeTooltip(
  tick: Tick,
  cumulative: ArrayLike<number>,
  gcode: { pause: string; template: string },
  t: (msgid: string) => string,
): string {
  const time = tick.tick > 0 ? layerTimeLabel(cumulative, tick.tick - 1) : '';
  const prefix = time ? `${time}\n` : '';
  switch (tick.type) {
    case 'PausePrint':
      return `${prefix}${t('Pause:')} "${gcode.pause}"`;
    case 'ToolChange':
      return `${prefix}${t('Change Filament')}`;
    case 'Template':
      return `${prefix}${t('Custom Template:')} "${gcode.template}"`;
    case 'Custom':
      return `${prefix}${t('Custom G-code:')} "${tick.extra}"`;
    case 'ColorChange':
      return '';
  }
}

/** A stretch of the groove drawn in a filament's colour, from layer `from` up to `to` (both included). */
export interface Band {
  from: number;
  to: number;
  color: string;
}

/**
 * IMSlider::draw_colored_band: with filament changes, the groove shows which filament prints each
 * layer: the plate's filament up to the first change, then each change's.
 */
export function colorBands(
  ticks: readonly Tick[],
  mode: SliderMode,
  colors: readonly string[],
  max: number,
): Band[] {
  if (!ticks.some((t) => t.type === 'ToolChange')) return [];
  const first = colors[mode.mode === 'MultiAsSingle' ? Math.max(mode.onlyExtruder - 1, 0) : 0] ?? '';
  const bands: Band[] = [{ from: 0, to: max, color: first }];
  ticks.forEach((t, i) => {
    if (t.type !== 'ToolChange') return;
    let color = t.color;
    if (mode.mode === 'MultiAsSingle') {
      // IMSlider::get_color_for_tool_change_tick: the colour of the latest colour change of that
      // filament below, else the filament's.
      const extruder = t.extruder === 0 ? Math.max(mode.onlyExtruder, 1) : t.extruder;
      color = colors[extruder - 1] ?? '';
      for (let j = i - 1; j >= 0; --j)
        if (ticks[j]!.type === 'ColorChange' && ticks[j]!.extruder === extruder) {
          color = ticks[j]!.color;
          break;
        }
    }
    if (!color) return;
    // Each band runs to the top; the next change paints over it, as the desktop draws them in order.
    if (t.tick === 0) bands[0] = { from: 0, to: max, color };
    else bands.push({ from: t.tick, to: max, color });
  });
  // Cut each band where the next begins.
  return bands.map((b, i) => ({ ...b, to: i + 1 < bands.length ? bands[i + 1]!.from - 1 : b.to }));
}

/** An [r, g, b] of 0–255 as the desktop writes colours: #RRGGBB. */
export function hexColor([r, g, b]: readonly number[]): string {
  return `#${[r, g, b].map((v) => (v ?? 0).toString(16).padStart(2, '0').toUpperCase()).join('')}`;
}
