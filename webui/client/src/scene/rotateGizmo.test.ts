import { describe, expect, it } from 'vitest';

import { snappedAngle } from './rotateGizmo';

const deg = (rad: number) => (rad * 180) / Math.PI;
const at = (degrees: number, length: number): [number, number] => [
  Math.cos((degrees * Math.PI) / 180) * length,
  Math.sin((degrees * Math.PI) / 180) * length,
];

describe('snappedAngle (GLGizmoRotate::on_dragging())', () => {
  const radius = 30;
  it('uses the phone step at any radius, including free rotation inside a desktop snap zone', () => {
    for (const length of [15, 25, 32]) {
      expect(deg(snappedAngle(...at(37, length), radius, 0))).toBeCloseTo(37);
      for (const step of [5, 15, 30, 45, 90]) {
        expect(deg(snappedAngle(...at(37, length), radius, step))).toBeCloseTo(step * Math.round(37 / step));
        expect(deg(snappedAngle(...at(359, length), radius, step))).toBeCloseTo(0);
      }
    }
  });

  it('follows the pointer freely away from the snap regions', () => {
    expect(deg(snappedAngle(...at(37.3, 25), radius))).toBeCloseTo(37.3);
    expect(deg(snappedAngle(...at(200.5, 40), radius))).toBeCloseTo(200.5);
  });

  it('snaps to 45° within the snap radii, the middle third of the radius', () => {
    expect(deg(snappedAngle(...at(37.3, 15), radius))).toBeCloseTo(45);
    expect(deg(snappedAngle(...at(100, 11), radius))).toBeCloseTo(90);
  });

  it('snaps to 5° on the scale', () => {
    expect(deg(snappedAngle(...at(37.3, 31), radius))).toBeCloseTo(35);
    expect(deg(snappedAngle(...at(358.9, 32.5), radius))).toBeCloseTo(0);
  });

  it('counts the whole turn, from 0 up to 360°', () => {
    expect(deg(snappedAngle(...at(-90, 25), radius))).toBeCloseTo(270);
  });
});
