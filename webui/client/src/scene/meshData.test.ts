import { expect, test } from 'vitest';
import { encodeMesh } from '../prepare/meshBlob';
import { prepareMesh } from './meshData';

test('packs small meshes and preserves large indices and bounds', () => {
  const small = prepareMesh(
    encodeMesh({
      positions: new Float32Array([0, -3, 1, 1, 0, 2, 2, 0, 3]),
      indices: new Uint32Array([0, 2, 1]),
    }),
  );
  expect(small.indices).toBeInstanceOf(Uint16Array);
  expect(small.min).toEqual([0, -3, 1]);
  expect(small.max).toEqual([2, 0, 3]);
  const buffer = encodeMesh({
    positions: new Float32Array(65536 * 3),
    indices: new Uint32Array([0, 65535, 1]),
  });
  const big = prepareMesh(buffer);
  expect(big.indices).toBeInstanceOf(Uint32Array);
  expect(big.indices.buffer).toBe(buffer);
  expect(big.positions.buffer).toBe(buffer);
});
