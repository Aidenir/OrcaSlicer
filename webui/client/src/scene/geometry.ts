import * as THREE from 'three';
import { decodeMesh } from '../prepare/meshBlob';

const geometries = new Map<string, Promise<THREE.BufferGeometry>>();

/** A mesh blob as geometry; each blob is fetched once. */
export function geometry(hash: string): Promise<THREE.BufferGeometry> {
  let loading = geometries.get(hash);
  if (!loading) {
    loading = fetch(`${import.meta.env.BASE_URL}api/v1/blobs/${hash}`)
      .then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.arrayBuffer();
      })
      .then((buffer) => {
        const mesh = decodeMesh(buffer);
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.BufferAttribute(mesh.positions, 3));
        g.setIndex(new THREE.BufferAttribute(mesh.indices, 1));
        g.computeBoundingSphere();
        return g;
      });
    loading.catch(() => geometries.delete(hash));
    geometries.set(hash, loading);
  }
  return loading;
}
