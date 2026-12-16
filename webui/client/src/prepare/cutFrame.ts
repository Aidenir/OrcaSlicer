import { Vector3 } from 'three';

// Cyclic axes put the pin coordinates in the same frame as AdvancedEdit::cut.
export function cutFrame(axis: number, tilt: number, azimuth: number, box: { min: number[]; max: number[] }) {
  const angle = (Math.PI * azimuth) / 180;
  const slope = (Math.PI * tilt) / 180;
  const w = new Vector3().setComponent(axis, 1);
  const x = new Vector3().setComponent((axis + 1) % 3, 1).applyAxisAngle(w, angle);
  const y = new Vector3().crossVectors(w, x);
  const normal = w.clone().applyAxisAngle(y, slope);
  const u = x.applyAxisAngle(y, slope);
  const diagonal = new Vector3().fromArray(box.max).sub(new Vector3().fromArray(box.min));
  const span = diagonal.dot(new Vector3(Math.abs(normal.x), Math.abs(normal.y), Math.abs(normal.z)));
  const min = new Vector3().fromArray(box.min).addScaledVector(diagonal, 0.5).dot(normal) - span / 2;
  return { normal, u, v: y, min, span };
}
