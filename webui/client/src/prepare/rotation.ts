import { Euler, Matrix4 } from 'three';

export type Vec3 = [number, number, number];
const DEG = 180 / Math.PI;

export const vec3 = (v: readonly number[]): Vec3 => [v[0] ?? 0, v[1] ?? 0, v[2] ?? 0];
export const round = (v: number, digits: number) => Number(v.toFixed(digits));

/**
 * libslic3r's rotation_transform(): Rz·Ry·Rx, three.js's Euler order 'ZYX'. A relative rotation about the
 * world axes goes before the instance's own, as Selection::rotate() does in world coordinates.
 */
export function rotateRelative(absolute: readonly number[], relative: readonly number[]): Vec3 {
  const toMatrix = (deg: readonly number[]) => {
    const [x, y, z] = vec3(deg);
    return new Matrix4().makeRotationFromEuler(new Euler(x / DEG, y / DEG, z / DEG, 'ZYX'));
  };
  const euler = new Euler().setFromRotationMatrix(toMatrix(relative).multiply(toMatrix(absolute)), 'ZYX');
  return [euler.x, euler.y, euler.z].map((r) => round(r * DEG, 4)) as Vec3;
}
