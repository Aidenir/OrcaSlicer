import { describe, expect, it } from 'vitest';

import {
  addCode,
  addCustomGcode,
  codeTooltip,
  codesFrom,
  colorBands,
  cumulativeTimes,
  deleteTick,
  layerTimeLabel,
  shownTicks,
  sliderMode,
  tickOf,
  ticksFrom,
  type Tick,
} from './layerCodes';

const zs = [0.2, 0.4, 0.6, 0.8, 1.0];
const colors = ['#00AE42', '#FF0000', '#0000FF'];
const single = sliderMode(1, [1]);
const multi = sliderMode(3, [1, 1]);

describe('layer codes keep their layers as IMSlider', () => {
  it('finds the layer at or above a height, within the G-code precision', () => {
    expect(tickOf(zs, 0.6)).toBe(2);
    expect(tickOf(zs, 0.6005)).toBe(2);
    expect(tickOf(zs, 0.5)).toBe(2);
    expect(tickOf(zs, 0.1)).toBe(0);
    expect(tickOf(zs, 1.2)).toBe(-1);
  });

  it('reads the stored codes onto their layers, the first one of a layer winning', () => {
    const ticks = ticksFrom(
      {
        mode: 'SingleExtruder',
        gcodes: [
          { print_z: 0.8, type: 'Custom', extruder: 1, extra: 'M117 a' },
          { print_z: 0.4, type: 'PausePrint', extruder: 1 },
          { print_z: 0.8, type: 'PausePrint', extruder: 1 },
          { print_z: 9, type: 'PausePrint', extruder: 1 },
        ],
      },
      zs,
    );
    expect(ticks.map((t) => [t.tick, t.type])).toEqual([
      [1, 'PausePrint'],
      [3, 'Custom'],
    ]);
    expect(codesFrom(ticks, zs, 'SingleExtruder')).toEqual({
      mode: 'SingleExtruder',
      gcodes: [
        { print_z: 0.4, type: 'PausePrint', extruder: 1, color: '', extra: '' },
        { print_z: 0.8, type: 'Custom', extruder: 1, color: '', extra: 'M117 a' },
      ],
    });
  });

  it('sets the mode from the filaments and what the plate prints with', () => {
    expect(sliderMode(1, [1])).toEqual({ mode: 'SingleExtruder', onlyExtruder: -1, canChangeColor: true });
    expect(sliderMode(2, [2, 2])).toEqual({ mode: 'MultiAsSingle', onlyExtruder: 2, canChangeColor: true });
    expect(sliderMode(2, [1, 2]).canChangeColor).toBe(false);
  });

  it('drops filament changes the plate cannot have, and all codes when it prints by object', () => {
    const ticks: Tick[] = [
      { tick: 1, type: 'ToolChange', extruder: 2, color: '#FF0000', extra: '' },
      { tick: 2, type: 'PausePrint', extruder: 1, color: '', extra: '' },
    ];
    expect(shownTicks(ticks, multi, false)).toHaveLength(2);
    expect(shownTicks(ticks, sliderMode(2, [1, 2]), false).map((t) => t.type)).toEqual(['PausePrint']);
    expect(shownTicks(ticks, multi, true)).toEqual([]);
  });
});

describe('the menus add and remove codes as IMSlider', () => {
  it('adds a pause, and nothing on a layer that has a code', () => {
    const ticks = addCode([], 2, 'PausePrint', single, colors)!;
    expect(ticks).toEqual([{ tick: 2, type: 'PausePrint', extruder: 1, color: '', extra: '' }]);
    expect(addCode(ticks, 2, 'Template', single, colors)).toBeUndefined();
  });

  it('adds a filament change with the filament’s colour, or turns a code into one', () => {
    const paused = addCode([], 2, 'PausePrint', multi, colors)!;
    const changed = addCode(paused, 2, 'ToolChange', multi, colors, 3)!;
    expect(changed).toEqual([{ tick: 2, type: 'ToolChange', extruder: 3, color: '#0000FF', extra: '' }]);
  });

  it('puts custom G-code in place of any code on its layer, and deletes', () => {
    const ticks = addCustomGcode(addCode([], 1, 'PausePrint', single, colors)!, 1, 'M117 hi', single);
    expect(ticks).toEqual([{ tick: 1, type: 'Custom', extruder: 1, color: '', extra: 'M117 hi' }]);
    expect(deleteTick(ticks, 1)).toEqual([]);
  });

  it('colours the groove by the filament that prints each layer', () => {
    let ticks = addCode([], 2, 'ToolChange', multi, colors, 2)!;
    ticks = addCode(ticks, 4, 'ToolChange', multi, colors, 3)!;
    expect(colorBands(ticks, multi, colors, 4)).toEqual([
      { from: 0, to: 1, color: '#00AE42' },
      { from: 2, to: 3, color: '#FF0000' },
      { from: 4, to: 4, color: '#0000FF' },
    ]);
    expect(colorBands(addCode([], 2, 'PausePrint', multi, colors)!, multi, colors, 4)).toEqual([]);
  });

  it('shows the time and what a code does in its tooltip', () => {
    const times = cumulativeTimes([30, 40, 3600]);
    expect(times).toEqual([30, 70, 3670]);
    expect(layerTimeLabel(times, 1)).toBe('1m10s');
    expect(layerTimeLabel(times, 2)).toBe('1h1m10s');
    const t = (s: string) => s;
    const gcode = { pause: 'M601', template: '' };
    expect(
      codeTooltip({ tick: 2, type: 'PausePrint', extruder: 1, color: '', extra: '' }, times, gcode, t),
    ).toBe('1m10s\nPause: "M601"');
    expect(
      codeTooltip({ tick: 0, type: 'Custom', extruder: 1, color: '', extra: 'G4' }, times, gcode, t),
    ).toBe('Custom G-code: "G4"');
  });
});
