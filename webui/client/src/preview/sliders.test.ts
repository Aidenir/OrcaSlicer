import { describe, expect, it } from 'vitest';

import {
  fullRange,
  keptRange,
  LAST_MOVE,
  layerLabel,
  setHigher,
  setLower,
  stepLayers,
  stepSliders,
  toggleOneLayer,
  valueAt,
} from './sliders';

describe('the layer slider keeps its handles as IMSlider', () => {
  it('starts with all the layers shown', () => {
    expect(fullRange(99)).toMatchObject({ lower: 0, higher: 99, selection: 'higher', oneLayer: false });
  });

  it('keeps the lower handle at or below the higher one', () => {
    const r = setLower(fullRange(99), 40);
    expect(setHigher(r, 30)).toMatchObject({ lower: 30, higher: 30 });
    expect(setLower(setHigher(r, 50), 60)).toMatchObject({ lower: 60, higher: 60 });
    expect(setHigher(r, 500)).toMatchObject({ higher: 99 });
    expect(setLower(r, -3)).toMatchObject({ lower: 0 });
  });

  it('steps the selected handle', () => {
    const r = { ...setLower(fullRange(99), 10), selection: 'lower' as const };
    expect(stepLayers(r, 5)).toMatchObject({ lower: 15, higher: 99 });
    expect(stepLayers({ ...r, selection: 'higher' }, -5)).toMatchObject({ lower: 10, higher: 94 });
  });

  it('shows one layer, and all of them again after', () => {
    const on = toggleOneLayer(fullRange(99));
    expect(on).toMatchObject({ oneLayer: true, lower: 49, higher: 49 });
    const moved = stepLayers(on, 10);
    expect(moved).toMatchObject({ lower: 59, higher: 59, oneLayerValue: 59 });
    const off = toggleOneLayer(moved);
    expect(off).toMatchObject({ oneLayer: false, lower: 0, higher: 99, oneLayerValue: 59 });
    // Back on with the higher handle at the top: the layer shown last.
    expect(toggleOneLayer(off)).toMatchObject({ lower: 59, higher: 59 });
    // Back on with the higher handle moved: that layer, so the section in view stays.
    expect(toggleOneLayer(setHigher(off, 20))).toMatchObject({ lower: 20, higher: 20 });
  });

  it('labels a handle with the layer number and height', () => {
    expect(layerLabel(0, [0.2, 0.4])).toBe('1\n0.20');
    expect(layerLabel(1, new Float32Array([0.2, 0.4]))).toBe('2\n0.40');
  });

  it('maps a share along the slider to a layer', () => {
    expect(valueAt(0.5, 99)).toBe(50);
    expect(valueAt(-1, 99)).toBe(0);
    expect(valueAt(2, 99)).toBe(99);
  });
});

describe('the arrow keys move the sliders as the desktop', () => {
  const layers = setHigher(fullRange(99), 50);

  it('moves the layers up and down, and the moves slider to the layer end', () => {
    expect(stepSliders('up', layers, 3, 10, 1)).toEqual({
      layers: { ...layers, higher: 51 },
      move: LAST_MOVE,
    });
    expect(stepSliders('down', layers, 3, 10, 5).layers.higher).toBe(45);
  });

  it('moves along the moves, on to the next layer at either end', () => {
    expect(stepSliders('left', layers, 3, 10, 1)).toEqual({ layers, move: 2 });
    expect(stepSliders('right', layers, 3, 10, 5)).toEqual({ layers, move: 8 });
    expect(stepSliders('right', layers, 9, 10, 1)).toEqual({ layers: { ...layers, higher: 51 }, move: 0 });
    expect(stepSliders('left', layers, 0, 10, 1)).toEqual({
      layers: { ...layers, higher: 49 },
      move: LAST_MOVE,
    });
    // At the top layer's end, right stays.
    const top = fullRange(99);
    expect(stepSliders('right', top, 9, 10, 1)).toEqual({ layers: top, move: 9 });
    expect(stepSliders('left', layers, LAST_MOVE, 10, 1).move).toBe(8);
    expect(stepSliders('home', layers, 5, 10, 1).move).toBe(0);
    expect(stepSliders('end', layers, 5, 10, 1).move).toBe(LAST_MOVE);
  });
});

describe('the layer slider keeps its place when new toolpaths load, as Preview::update_layers_slider', () => {
  const zs = [0.2, 0.4, 0.6, 0.8];
  it('keeps the heights shown when the print is as high', () => {
    const prev = { ...fullRange(3), lower: 1, higher: 2 };
    expect(keptRange(prev, zs, [0.2, 0.4, 0.6, 0.8])).toMatchObject({ lower: 1, higher: 2, max: 3 });
    // A handle at the top stays at the top.
    expect(keptRange({ ...prev, higher: 3 }, zs, [0.2, 0.3, 0.4, 0.6, 0.8])).toMatchObject({
      lower: 2,
      higher: 4,
    });
  });
  it('shows all the layers when the height changed or nothing was shown', () => {
    expect(keptRange({ ...fullRange(3), lower: 1, higher: 2 }, zs, [0.2, 0.4])).toMatchObject({
      lower: 0,
      higher: 1,
    });
    expect(keptRange(undefined, [], zs)).toMatchObject({ lower: 0, higher: 3 });
  });
});
