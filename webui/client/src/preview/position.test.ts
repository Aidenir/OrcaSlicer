import { describe, expect, it } from 'vitest';

import {
  dhms,
  formatPosition,
  gcodeWindowRange,
  splitGcodeLine,
  vertexDetail,
  vertexProperties,
} from './position';
import { ViewType } from './toolpaths';
import type { Vertex } from './vgcode/vgcode';

const t = (msgid: string) => msgid;

const vertex = (over: Partial<Vertex> = {}): Vertex => ({
  position: new Float32Array([10.5, 20.25, 0.4]),
  height: 0.2,
  width: 0.45,
  feedrate: 60,
  actualFeedrate: 58,
  volumetricRate: 5.4321,
  fanSpeed: 100,
  temperature: 220,
  gcodeId: 120,
  layerId: 1,
  role: 2,
  type: 10,
  extruderId: 0,
  colorId: 1,
  time: 0.0421,
  layerDuration: 12.34,
  pressureAdvance: 0.025,
  acceleration: 5000,
  jerk: 9,
  ...over,
});

describe('the tool position window writes values as the desktop', () => {
  it('writes the position with fewer decimals on large prints', () => {
    expect(formatPosition([10.5, 20.25, 0.4])).toEqual(['10.500', '20.250', '0.400']);
    expect(formatPosition([1000, 5, 1])).toEqual(['1000.00', '5.00', '1.00']);
    expect(formatPosition([10000, 5, 1])).toEqual(['10000.0', '5.0', '1.0']);
  });

  it('writes the detail of the view type', () => {
    expect(vertexDetail(t, ViewType.FeatureType, vertex())).toBe('Outer wall');
    expect(vertexDetail(t, ViewType.FeatureType, vertex({ type: 8 }))).toBe('Travel');
    expect(vertexDetail(t, ViewType.FeatureType, vertex({ type: 0 }))).toBe('N/A');
    expect(vertexDetail(t, ViewType.Height, vertex())).toBe('Height: 0.20');
    expect(vertexDetail(t, ViewType.Width, vertex({ type: 8 }))).toBe('Width: N/A');
    expect(vertexDetail(t, ViewType.VolumetricFlowRate, vertex())).toBe('Flow: 5.43');
    expect(vertexDetail(t, ViewType.LayerTimeLinear, vertex())).toBe('Layer Time: 12.3');
    expect(vertexDetail(t, ViewType.ColorPrint, vertex())).toBe('Color: 2');
    expect(vertexDetail(t, ViewType.PressureAdvance, vertex())).toBe('PA: 0.0250');
    expect(vertexDetail(t, ViewType.Speed, vertex())).toBe('');
  });

  it('writes times as get_time_dhms', () => {
    expect(dhms(0.5)).toBe('0.500000s');
    expect(dhms(42.9)).toBe('42s');
    expect(dhms(125)).toBe('2m 5s');
    expect(dhms(3725)).toBe('1h 2m 5s');
    expect(dhms(90061)).toBe('1d 1h 1m 1s');
  });

  it('lists the properties, with N/A for what a travel has not', () => {
    const rows = Object.fromEntries(vertexProperties(t, vertex(), 12.3456, 3725));
    expect(rows).toMatchObject({
      Type: 'Extrude',
      'Line Type': 'Outer wall',
      Width: '0.450 mm',
      Length: '12.346 mm',
      Layer: '2',
      Speed: '60.0 mm/s',
      Acceleration: '5000 mm/s²',
      'Flow rate': '5.432 mm³/s',
      'Fan speed': '100 %',
      Temperature: '220 ℃',
      'Pressure Advance': '0.0250',
      Time: '1h 2m 5s (0.042s)',
    });
    const travel = Object.fromEntries(vertexProperties(t, vertex({ type: 8 }), undefined, 1));
    expect(travel).toMatchObject({
      Type: 'Travel',
      'Line Type': 'N/A',
      Width: 'N/A',
      Length: 'N/A',
      'Flow rate': 'N/A',
    });
  });
});

describe('the G-code window', () => {
  it('splits a line into command, parameters and comment', () => {
    expect(splitGcodeLine('G1 X10.5 Y20 E.1 ; perimeter')).toEqual({
      command: 'G1',
      parameters: ' X10.5 Y20 E.1 ',
      comment: '; perimeter',
    });
    expect(splitGcodeLine('; layer 2')).toEqual({ command: '', parameters: '', comment: '; layer 2' });
    expect(splitGcodeLine('M107')).toEqual({ command: 'M107', parameters: '', comment: '' });
  });

  it('cuts lines longer than 55 characters', () => {
    const line = splitGcodeLine(`; ${'é'.repeat(60)}`);
    expect(Array.from(line.comment)).toHaveLength(55);
    expect(line.comment.endsWith('...')).toBe(true);
    expect(splitGcodeLine('x'.repeat(55)).command).toHaveLength(55);
  });

  it('centres the current line, and stops at the ends', () => {
    expect(gcodeWindowRange(100, 11, 1000)).toEqual({ from: 95, to: 105 });
    expect(gcodeWindowRange(3, 11, 1000)).toEqual({ from: 1, to: 11 });
    expect(gcodeWindowRange(998, 11, 1000)).toEqual({ from: 990, to: 1000 });
    expect(gcodeWindowRange(2, 11, 5)).toEqual({ from: 1, to: 5 });
  });
});
