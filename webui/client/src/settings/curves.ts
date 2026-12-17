import { joinStrings, splitStrings } from './values';

export type Point = [number, number];

export function readCurve(value: string, ramming: boolean) {
  const entries = splitStrings(value);
  if (!ramming)
    return {
      width: 100,
      spacing: 100,
      points: entries.map((row) => row.trim().split(',').map(Number) as Point),
    };
  const [samples = '', handles = ''] = (entries[0] ?? '').split('|');
  const [width = 100, spacing = 100, ...speeds] = samples.trim().split(/\s+/).map(Number);
  return { width, spacing, handles, points: speeds.map((v, i): Point => [(i + 1) * 0.25, v]) };
}

export function validCurve(points: Point[], ramming: boolean) {
  return (
    points.length >= (ramming ? 1 : 2) &&
    (!ramming || points.length <= 20) &&
    points.every(
      ([x, y], i) =>
        Number.isFinite(x) && Number.isFinite(y) && x >= 0 && y >= 0 && (!i || x > points[i - 1]![0]),
    )
  );
}

export function writeCurve(value: string, ramming: boolean, points: Point[], width: number, spacing: number) {
  if (!validCurve(points, ramming)) throw new Error('Invalid curve');
  if (!ramming) return joinStrings(points.map(([x, y], i) => (i ? '\n' : '') + x + ',' + y));
  const entries = splitStrings(value);
  const original = readCurve(value, true);
  // Desktop stores both 250 ms samples and editable control points after the pipe.
  const handles =
    original.handles &&
    original.points.length === points.length &&
    original.points.every((p, i) => p[1] === points[i]![1])
      ? original.handles
      : ' ' + points.map(([x, y]) => [x - 0.125, y].join(' ')).join(' ');
  entries[0] = [width, spacing, ...points.map((p) => p[1])].join(' ') + '|' + handles;
  return joinStrings(entries);
}
