import { describe, expect, it } from 'vitest';

import { decodeMesh, encodeMesh } from './meshBlob';

const TRIANGLE = {
  positions: new Float32Array([0, 0, 0, 10, 0, 0, 0, 10, 0]),
  indices: new Uint32Array([0, 1, 2]),
};

describe('decodeMesh', () => {
  it('reads what encodeMesh writes', () => {
    const mesh = decodeMesh(encodeMesh(TRIANGLE));
    expect(Array.from(mesh.positions)).toEqual(Array.from(TRIANGLE.positions));
    expect(Array.from(mesh.indices)).toEqual([0, 1, 2]);
  });

  it('reads the layout of binary.md', () => {
    const bytes = new Uint8Array(encodeMesh(TRIANGLE));
    expect(String.fromCharCode(...bytes.slice(0, 4))).toBe('OMSH');
    expect(bytes.length).toBe(16 + 3 * 12 + 12);
    expect(new DataView(bytes.buffer).getFloat32(16 + 12, true)).toBe(10);
  });

  it('refuses other data', () => {
    expect(() => decodeMesh(new ArrayBuffer(16))).toThrow('Not a mesh');
    const truncated = encodeMesh(TRIANGLE).slice(0, 40);
    expect(() => decodeMesh(truncated)).toThrow(/expected/);
    const bad = encodeMesh({ positions: TRIANGLE.positions, indices: new Uint32Array([0, 1, 3]) });
    expect(() => decodeMesh(bad)).toThrow(/lacks/);
  });
});
