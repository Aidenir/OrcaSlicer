// The preview's layer and move sliders as the desktop's IMSlider keeps them, apart from the drawing.

/** The layer slider's state: the lowest and highest layer shown, from 0 to `max`. */
export interface LayerRange {
  max: number;
  lower: number;
  higher: number;
  /** The handle the keys and the wheel move. */
  selection: 'higher' | 'lower';
  /** One layer mode: only the higher handle, and only that layer shown. */
  oneLayer: boolean;
  /** The layer one layer mode shows when it is switched on again. */
  oneLayerValue: number;
}

/** The moves slider's handle at the layer's last move. */
export const LAST_MOVE = Number.POSITIVE_INFINITY;

const clamp = (v: number, max: number) => Math.min(Math.max(Math.round(v), 0), max);

/** All the layers shown, as after a slice. */
export function fullRange(max: number): LayerRange {
  return {
    max,
    lower: 0,
    higher: max,
    selection: 'higher',
    oneLayer: false,
    oneLayerValue: Math.trunc(max / 2),
  };
}

/** SetHigherValue: the lower handle follows when the higher one goes below it, or in one layer mode. */
export function setHigher(r: LayerRange, value: number): LayerRange {
  const higher = clamp(value, r.max);
  return { ...r, higher, lower: r.oneLayer || higher <= r.lower ? higher : r.lower };
}

/** SetLowerValue: the higher handle follows when the lower one goes above it, or in one layer mode. */
export function setLower(r: LayerRange, value: number): LayerRange {
  const lower = clamp(value, r.max);
  return { ...r, lower, higher: r.oneLayer || lower >= r.higher ? lower : r.higher };
}

/** Moves the selected handle by `delta` layers (the arrow keys and the wheel). */
export function stepLayers(r: LayerRange, delta: number): LayerRange {
  if (r.oneLayer) {
    const next = setHigher(r, r.higher + delta);
    return { ...next, oneLayerValue: next.higher };
  }
  return r.selection === 'lower' ? setLower(r, r.lower + delta) : setHigher(r, r.higher + delta);
}

/** IMSlider::switch_one_layer_mode. */
export function toggleOneLayer(r: LayerRange): LayerRange {
  if (r.oneLayer) {
    // Off: back to all the layers, keeping the layer shown for the next time.
    return { ...r, oneLayer: false, oneLayerValue: r.higher, lower: 0, higher: r.max };
  }
  const on = { ...r, oneLayer: true, selection: 'higher' as const };
  // The layer shown last in one layer mode when the higher handle is still at the top, else the
  // higher handle's layer, so the section in view stays.
  const valid = r.oneLayerValue > 0 && r.oneLayerValue <= r.max;
  const layer = !valid ? Math.trunc(r.max / 2) : r.higher === r.max ? r.oneLayerValue : r.higher;
  return setHigher(on, layer);
}

/** The label of a layer's handle: its number from 1 and its height (IMSlider::get_label, ltHeightWithLayer). */
export function layerLabel(layer: number, zs: ArrayLike<number>, offset = 0): string {
  const z = zs[layer];
  return `${offset + layer + 1}\n${z === undefined ? '' : z.toFixed(2)}`;
}

/**
 * What the arrow keys do to the sliders (GLCanvas3D, Shortcut::LayerSlider* and MovesSlider*):
 * up and down move the selected layer handle, which puts the moves slider at the layer's end; left
 * and right move the moves slider, going on to the layer below or above at either end.
 */
export function stepSliders(
  key: 'up' | 'down' | 'left' | 'right' | 'home' | 'end',
  layers: LayerRange,
  move: number,
  moves: number,
  increment: number,
): { layers: LayerRange; move: number } {
  const last = Math.max(moves - 1, 0);
  switch (key) {
    case 'up':
    case 'down': {
      const next = stepLayers(layers, key === 'up' ? increment : -increment);
      return { layers: next, move: next.higher !== layers.higher ? LAST_MOVE : move };
    }
    case 'left':
      if (move <= 0 && layers.higher > 0)
        return { layers: setHigher(layers, layers.higher - 1), move: LAST_MOVE };
      return { layers, move: Math.max(Math.min(move, last) - increment, 0) };
    case 'right':
      if (move >= last && layers.higher < layers.max)
        return { layers: setHigher(layers, layers.higher + 1), move: 0 };
      return { layers, move: Math.min(move + increment, last) };
    case 'home':
      return { layers, move: 0 };
    case 'end':
      return { layers, move: LAST_MOVE };
  }
}

/** Where a value sits along a slider, as a share from its start (IMSlider::get_pos_from_value). */
export function fractionOf(value: number, max: number): number {
  return max > 0 ? Math.min(Math.max(value / max, 0), 1) : 0;
}

/** The value at a share along a slider. */
export function valueAt(fraction: number, max: number): number {
  return clamp(fraction * max, max);
}

/** find_close_layer_idx of GUI_Preview.cpp: the layer within `eps` of a height, or -1. */
function closeLayer(zs: ArrayLike<number>, z: number, eps: number): number {
  if (zs.length === 0) return -1;
  let hi = 0;
  while (hi < zs.length && zs[hi]! < z) ++hi;
  if (hi === zs.length) return z - zs[hi - 1]! < eps ? zs.length - 1 : -1;
  if (hi === 0) return zs[0]! - z < eps ? 0 : -1;
  const low = z - zs[hi - 1]!;
  const high = zs[hi]! - z;
  return Math.min(low, high) < eps ? (low < high ? hi - 1 : hi) : -1;
}

/**
 * The layer range after new toolpaths load (Preview::update_layers_slider): all the layers when the
 * print's height changed or there was none; else the same heights, a handle at either end staying
 * there.
 */
export function keptRange(
  prev: LayerRange | undefined,
  prevZs: ArrayLike<number>,
  zs: ArrayLike<number>,
): LayerRange {
  const max = Math.max(zs.length - 1, 0);
  const eps = 0.0011;
  const top = (a: ArrayLike<number>) => (a.length > 0 ? a[a.length - 1]! : 0);
  if (!prev || prevZs.length === 0 || zs.length === 0 || Math.abs(top(zs) - top(prevZs)) > eps)
    return fullRange(max);
  let lower = 0;
  let higher = max;
  if (prev.lower !== 0) {
    const at = closeLayer(zs, prevZs[prev.lower] ?? 0, eps);
    if (at !== -1) lower = at;
  }
  if (prev.higher !== prev.max) {
    const at = closeLayer(zs, prevZs[prev.higher] ?? 0, eps);
    if (at !== -1) higher = at;
  }
  // SetSelectionSpan.
  higher = Math.max(Math.min(higher, max), lower);
  return {
    max,
    lower,
    higher,
    selection: prev.selection,
    oneLayer: prev.oneLayer && lower === higher,
    oneLayerValue: Math.trunc((higher - lower) / 2),
  };
}
