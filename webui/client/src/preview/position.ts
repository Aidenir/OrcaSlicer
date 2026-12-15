// What the preview's tool position window and G-code window show, as the desktop writes it
// (GCodeViewer.cpp: Marker::render_position_window, GCodeWindow::render).

import { MOVE_TYPE_MSGIDS, ROLE_MSGIDS, ViewType } from './toolpaths';
import type { Vertex } from './vgcode/vgcode';

type T = (msgid: string) => string;

/** libvgcode::EMoveType values the window tests. */
const MoveType = { Noop: 0, Seam: 3, Travel: 8, Wipe: 9, Extrude: 10 } as const;

export const isExtrusion = (v: Pick<Vertex, 'type'>) => v.type === MoveType.Extrude;
export const isSeam = (v: Pick<Vertex, 'type'>) => v.type === MoveType.Seam;
/** Whether a vertex ends a move that has a length: an extrusion, a travel or a wipe. */
export const hasLength = (v: Pick<Vertex, 'type'>) =>
  v.type === MoveType.Extrude || v.type === MoveType.Travel || v.type === MoveType.Wipe;

/** printf's %.Nf. */
const fixed = (value: number, decimals: number) => value.toFixed(decimals);

/** X, Y and Z with fewer decimals on large prints: three, two above 999, one above 9999. */
export function formatPosition(position: ArrayLike<number>): [string, string, string] {
  const [x = 0, y = 0, z = 0] = Array.from(position);
  const max = Math.round(Math.max(x, y, z));
  const decimals = max > 9999 ? 1 : max > 999 ? 2 : 3;
  return [fixed(x, decimals), fixed(y, decimals), fixed(z, decimals)];
}

/** The detail after the speed, which depends on the view type; empty for the speed views and Summary. */
export function vertexDetail(t: T, type: ViewType, v: Vertex): string {
  const na = t('N/A');
  const extrusion = isExtrusion(v);
  switch (type) {
    case ViewType.FeatureType:
      if (extrusion) return t(ROLE_MSGIDS[v.role] ?? 'Unknown');
      // Noop moves are not shown in the Line Type view.
      return v.type !== MoveType.Noop ? t(MOVE_TYPE_MSGIDS[v.type] ?? 'Unknown') : na;
    case ViewType.Height:
      return t('Height: ') + (extrusion ? fixed(v.height, 2) : na);
    case ViewType.Width:
      return t('Width: ') + (extrusion ? fixed(v.width, 2) : na);
    case ViewType.VolumetricFlowRate:
      return t('Flow: ') + (extrusion ? fixed(v.volumetricRate, 2) : na);
    case ViewType.FanSpeed:
      return t('Fan: ') + fixed(v.fanSpeed, 0);
    case ViewType.Temperature:
      return t('Temperature: ') + fixed(v.temperature, 0);
    case ViewType.LayerTimeLinear:
    case ViewType.LayerTimeLogarithmic:
      return t('Layer Time: ') + fixed(v.layerDuration, 1);
    case ViewType.Tool:
      return t('Tool: ') + String(v.extruderId + 1);
    case ViewType.ColorPrint:
      return t('Color: ') + String(v.colorId + 1);
    case ViewType.Acceleration:
      return t('Acceleration: ') + fixed(v.acceleration, 0);
    case ViewType.Jerk:
      return t('Jerk: ') + fixed(v.jerk, 1);
    case ViewType.PressureAdvance:
      return t('PA: ') + fixed(v.pressureAdvance, 4);
    default:
      return '';
  }
}

/** A time as the desktop's get_time_dhms writes it: "1h 2m 3s", or seconds with six decimals under 1 s. */
export function dhms(seconds: number): string {
  let s = seconds;
  const days = Math.trunc(s / 86400);
  s -= days * 86400;
  const hours = Math.trunc(s / 3600);
  s -= hours * 3600;
  const minutes = Math.trunc(s / 60);
  s -= minutes * 60;
  const secs = Math.trunc(s);
  if (days > 0) return `${days}d ${hours}h ${minutes}m ${secs}s`;
  if (hours > 0) return `${hours}h ${minutes}m ${secs}s`;
  if (minutes > 0) return `${minutes}m ${secs}s`;
  if (s > 1) return `${secs}s`;
  return `${s.toFixed(6)}s`;
}

/**
 * The properties table the window unfolds: label and value rows. `length` is the move's length
 * (getMoveLength), `elapsed` the time from the print's start to the vertex (getEstimatedTimeAt).
 */
export function vertexProperties(
  t: T,
  v: Vertex,
  length: number | undefined,
  elapsed: number,
): [string, string][] {
  const na = t('N/A');
  const extrusion = isExtrusion(v);
  const unit = (value: number, decimals: number, u: string) => `${fixed(value, decimals)} ${t(u)}`;
  return [
    [t('Type'), t(MOVE_TYPE_MSGIDS[v.type] ?? 'Unknown')],
    [t('Line Type'), extrusion ? t(ROLE_MSGIDS[v.role] ?? 'Unknown') : na],
    [t('Width'), extrusion ? unit(v.width, 3, 'mm') : na],
    [t('Height'), extrusion ? unit(v.height, 3, 'mm') : na],
    [t('Length'), length !== undefined ? unit(length, 3, 'mm') : na],
    [t('Layer'), String(v.layerId + 1)],
    [t('Speed'), unit(v.feedrate, 1, 'mm/s')],
    [t('Acceleration'), unit(v.acceleration, 0, 'mm/s²')],
    [t('Jerk'), unit(v.jerk, 1, 'mm/s')],
    [t('Flow rate'), extrusion ? unit(v.volumetricRate, 3, 'mm³/s') : na],
    [t('Fan speed'), `${fixed(v.fanSpeed, 0)} %`],
    [t('Temperature'), unit(v.temperature, 0, '℃')],
    [t('Pressure Advance'), fixed(v.pressureAdvance, 4)],
    [t('Time'), `${dhms(elapsed)} (${fixed(v.time, 3)}s)`],
  ];
}

/** One line of the G-code window: its command, its parameters and its comment. */
export interface GcodeLine {
  command: string;
  parameters: string;
  comment: string;
}

/** The longest line the window shows, in characters; a longer one is cut and ends in "...". */
export const GCODE_LINE_CHARS = 55;

/** Cuts a line to 55 characters and splits it into command, parameters and comment, as GCodeWindow does. */
export function splitGcodeLine(text: string): GcodeLine {
  const chars = Array.from(text);
  const line = chars.length > GCODE_LINE_CHARS ? chars.slice(0, GCODE_LINE_CHARS - 3).join('') + '...' : text;
  const at = line.indexOf(';');
  let command = at < 0 ? line : line.slice(0, at);
  const comment = at < 0 ? '' : line.slice(at);
  let parameters = '';
  if (command) {
    const tokens = command.split(/ +/);
    command = tokens[0] ?? '';
    parameters = tokens
      .slice(1)
      .map((token) => ` ${token}`)
      .join('');
  }
  return { command, parameters, comment };
}

/**
 * The lines the G-code window shows, numbered from 1: `count` lines centred on the current one, moved
 * up at the end of the file.
 */
export function gcodeWindowRange(
  current: number,
  count: number,
  total: number,
): { from: number; to: number } {
  if (count <= 0 || total <= 0) return { from: 1, to: 0 };
  const half = Math.floor(count / 2);
  let from = Math.max(current - half, 1);
  let to = from + count - 1;
  if (to > total) {
    to = total;
    from = Math.max(to - count + 1, 1);
  }
  return { from, to };
}
