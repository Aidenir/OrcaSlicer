import { expect, test } from 'vitest';
import { BufferGeometry, Float32BufferAttribute, Vector3 } from 'three';
import { neighborhoods, stroke } from './editScene';

test('fill stops at folded edges and disconnected coplanar faces, brush follows the hit radius', () => {
  const mesh = new BufferGeometry();
  mesh.setAttribute(
    'position',
    new Float32BufferAttribute(
      [0, 0, 0, 10, 0, 0, 10, 10, 0, 0, 10, 0, 0, 0, 10, 15, 0, 0, 18, 0, 0, 18, 3, 0],
      3,
    ),
  );
  mesh.setIndex([0, 1, 2, 0, 2, 3, 0, 4, 1, 5, 6, 7]);
  const neighbors = neighborhoods(mesh);
  const display = mesh.toNonIndexed();
  display.computeVertexNormals();
  const hit = { face: 0, point: new Vector3(8, 1, 0) };
  expect(stroke(display, neighbors, hit, 1, true)).toEqual([0, 1]);
  expect(stroke(display, neighbors, hit, 0.5, false)).toEqual([0]);
  expect(stroke(display, neighbors, hit, 2, false)).toEqual([0, 2]);
  expect(stroke(display, neighbors, hit, 30, false).sort()).toEqual([0, 1, 2]);
});
