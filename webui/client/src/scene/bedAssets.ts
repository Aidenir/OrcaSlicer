import * as THREE from 'three';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';
import profiles from './beds.gen.json';

type Assets = { bed_model?: string; bed_texture?: string };
const beds: Record<string, Assets> = profiles;
const root = import.meta.env.BASE_URL + 'beds/';
const models = new Map<string, Promise<THREE.BufferGeometry>>();
const images = new Map<string, Promise<THREE.Texture>>();

// The grid needs a small depth bias on the printable surface. Apply the same
// slope factor to the STL beneath it, or tilting the camera can push the
// surface behind the model. Extra depth units keep the model behind at a distance.
export const bedSurfaceOffset = {
  polygonOffset: true,
  polygonOffsetFactor: 1,
  polygonOffsetUnits: 1,
};

export function decorateBed(key: string, group: THREE.Group, box: THREE.Box2, render: () => void) {
  const assets = beds[key];
  if (!assets) return;
  const { bed_model: model, bed_texture: image } = assets;
  const center = box.getCenter(new THREE.Vector2());
  const size = box.getSize(new THREE.Vector2());
  if (model) {
    const loading = models.get(model) ?? new STLLoader().loadAsync(root + model);
    models.set(model, loading);
    void loading.then(
      (g) => {
        if (!group.parent) return;
        g.computeBoundingBox();
        const bounds = g.boundingBox!;
        const origin = bounds.getCenter(new THREE.Vector3());
        const mesh = new THREE.Mesh(
          g,
          new THREE.MeshStandardMaterial({
            color: 0x555859,
            roughness: 0.9,
            ...bedSurfaceOffset,
            polygonOffsetUnits: bedSurfaceOffset.polygonOffsetUnits + 2,
          }),
        );
        mesh.position.set(center.x - origin.x, center.y - origin.y, -bounds.max.z - 0.1);
        mesh.userData.plate = group.userData.plate;
        group.add(mesh);
        render();
      },
      () => models.delete(model),
    );
  }
  if (image) {
    const loading = images.get(image) ?? new THREE.TextureLoader().loadAsync(root + image);
    images.set(image, loading);
    void loading.then(
      (map) => {
        if (!group.parent) return;
        map.colorSpace = THREE.SRGBColorSpace;
        const mesh = new THREE.Mesh(
          new THREE.PlaneGeometry(size.x, size.y),
          new THREE.MeshBasicMaterial({
            map,
            transparent: true,
            depthWrite: false,
          }),
        );
        mesh.position.set(center.x, center.y, -0.01);
        mesh.userData.sharedMap = true;
        mesh.userData.ownGeometry = true;
        mesh.userData.plate = group.userData.plate;
        group.add(mesh);
        render();
      },
      () => images.delete(image),
    );
  }
}
