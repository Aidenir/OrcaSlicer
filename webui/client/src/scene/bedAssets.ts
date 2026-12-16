import * as THREE from 'three';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';
import profiles from './beds.gen.json';

type Assets = { bottom?: string; bed_model?: string; bed_texture?: string };
const beds: Record<string, Assets> = profiles;
const root = import.meta.env.BASE_URL + 'beds/';
const models = new Map<string, Promise<THREE.BufferGeometry>>();
const images = new Map<string, Promise<THREE.Texture>>();

// PartPlateList::init_bed_type_info, in millimetres on the 256 mm plate.
const decals: Record<string, [string, number, number, number, number]> = {
  hot_plate: ['pei', 7.5, 50, 12.5, 190],
  textured_plate: ['pte', 10, 80, 10, 160],
  cool_plate: ['pc', 10, 130, 10, 110],
  eng_plate: ['ep', 7.5, 90, 12.5, 150],
  supertack_plate: ['st', 9, 70, 12.5, 170],
  textured_cool_plate: ['pct', 10, 130, 10, 110],
};

export function decorateBed(
  key: string,
  group: THREE.Group,
  box: THREE.Box2,
  render: () => void,
  bedType: string,
  surface: number,
) {
  const assets = beds[key];
  if (!assets) return;
  const { bed_model: model, bed_texture: image } = assets;
  const center = box.getCenter(new THREE.Vector2());
  const size = box.getSize(new THREE.Vector2());
  const art =
    key.startsWith('BBL/') && model === 'BBL/bbl-3dp-X1.stl' && size.x === 256 && size.y === 256
      ? decals[bedType]
      : undefined;
  if (model) {
    const loading = models.get(model) ?? new STLLoader().loadAsync(root + model);
    models.set(model, loading);
    void loading.then(
      (g) => {
        if (!group.parent) return;
        g.computeBoundingBox();
        const bounds = g.boundingBox!;
        const origin = bounds.getCenter(new THREE.Vector3());
        // The printable surface uses one slope offset to stay behind its grid.
        // Keep the STL behind both layers even at oblique angles, where that
        // offset can exceed the physical gap between the two surfaces.
        const mesh = new THREE.Mesh(
          g,
          art
            ? new THREE.MeshBasicMaterial({
                color: surface,
                polygonOffset: true,
                polygonOffsetFactor: 2,
                polygonOffsetUnits: 4,
              })
            : new THREE.MeshStandardMaterial({
                color: 0x555859,
                roughness: 0.9,
                polygonOffset: true,
                polygonOffsetFactor: 2,
                polygonOffsetUnits: 4,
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
  function decal(url: string, x: number, y: number, width: number, height: number) {
    const loading = images.get(url) ?? new THREE.TextureLoader().loadAsync(url);
    images.set(url, loading);
    void loading.then(
      (map) => {
        if (!group.parent) return;
        map.anisotropy = 8;
        map.colorSpace = THREE.SRGBColorSpace;
        const mesh = new THREE.Mesh(
          new THREE.PlaneGeometry(width, height),
          new THREE.MeshBasicMaterial({
            map,
            transparent: true,
            depthWrite: false,
          }),
        );
        mesh.position.set(x, y, -0.01);
        mesh.userData.sharedMap = true;
        mesh.userData.ownGeometry = true;
        mesh.userData.plate = group.userData.plate;
        group.add(mesh);
        render();
      },
      () => images.delete(url),
    );
  }

  if (art) {
    const [code, x, y, width, height] = art;
    const icons = import.meta.env.BASE_URL + 'icons/';
    const bottom = code === 'pct' ? 'pc' : code;
    const suffix = assets.bottom === 'n' && bottom !== 'pc' ? '_n' : '';
    decal(
      icons + (code === 'pct' ? 'orca' : 'bbl') + '_bed_' + code + '_left.svg',
      box.min.x + x + width / 2,
      box.min.y + y + height / 2,
      width,
      height,
    );
    decal(icons + 'bbl_bed_' + bottom + '_bottom' + suffix + '.svg', box.min.x + 148, box.min.y - 4, 148, 12);
  } else if (image) decal(root + image, center.x, center.y, size.x, size.y);
}
