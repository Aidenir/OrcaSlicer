import * as THREE from 'three';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';
import profiles from './beds.gen.json';

type Assets = { bottom?: string; bed_model?: string; bed_texture?: string };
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
  custom: { custom_texture?: string; custom_model?: string },
) {
  const assets = beds[key] ?? {};
  const url = (name: string) =>
    import.meta.env.BASE_URL + 'api/v1/presets/bed-assets/' + encodeURIComponent(name);
  const model = custom.custom_model
    ? url(custom.custom_model)
    : assets.bed_model
      ? root + assets.bed_model
      : undefined;
  const image = custom.custom_texture
    ? url(custom.custom_texture)
    : assets.bed_texture
      ? root + assets.bed_texture
      : undefined;
  const center = box.getCenter(new THREE.Vector2());
  const size = box.getSize(new THREE.Vector2());
  const standard256 = !custom.custom_model && !custom.custom_texture && size.x === 256 && size.y === 256;
  const centauri = standard256 && key.startsWith('Elegoo/Elegoo Centauri');
  const art =
    standard256 && key.startsWith('BBL/') && assets.bed_model === 'BBL/bbl-3dp-X1.stl'
      ? decals[bedType]
      : undefined;
  if (model) {
    const loading = models.get(model) ?? new STLLoader().loadAsync(model);
    models.set(model, loading);
    void loading.then(
      (g) => {
        if (!group.parent) return;
        g.computeBoundingBox();
        const bounds = g.boundingBox!;
        const origin = bounds.getCenter(new THREE.Vector3());
        const offset = { ...bedSurfaceOffset, polygonOffsetUnits: bedSurfaceOffset.polygonOffsetUnits + 2 };
        const mesh = new THREE.Mesh(
          g,
          art || centauri
            ? new THREE.MeshBasicMaterial({ color: surface, ...offset })
            : new THREE.MeshStandardMaterial({ color: 0x555859, roughness: 0.9, ...offset }),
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
  } else if (image) {
    decal(image, center.x, center.y, size.x, size.y);
    if (centauri && (bedType === 'textured_plate' || bedType === 'hot_plate')) {
      const side = bedType === 'textured_plate' ? 'A' : 'B';
      decal(root + 'Elegoo/centauri-' + side + '.svg', center.x, center.y - 5, 256, 266);
    }
  }
}
