import { bedSurfaceOffset, decorateBed } from './bedAssets';
import * as THREE from 'three';

import type { Project } from '../api/projects';

/** The printer's bed, as GET /api/v1/presets gives it. */
export interface Bed {
  profile?: string;
  custom_texture?: string;
  custom_model?: string;
  area: number[][];
  height: number;
}

// The desktop's 3D scene colours (GLCanvas3D.cpp, PartPlate.cpp), light and dark: the canvas
// (GLCanvas3D DEFAULT_BG_LIGHT_COLOR*), the current plate's bed (Bed3D DEFAULT_MODEL_COLOR*) and grid
// (PartPlate LINE_TOP_SEL_*), the other plates (UNSELECT_*, LINE_TOP_*), and the plates' names and
// numbers (PartPlate's text textures). The Prepare and Preview canvases share them, as on the desktop.
export const SCENE_COLORS = {
  light: {
    background: 0xe7e7e7,
    plate: 0x535656,
    grid: 0x878b88,
    otherPlate: 0xd1d1d1,
    otherGrid: 0xe3e3e3,
    outline: 0x8a8a8a,
  },
  dark: {
    background: 0x535259,
    plate: 0x38373d,
    grid: 0x505057,
    otherPlate: 0x38383f,
    otherGrid: 0x505057,
    outline: 0x3a3a40,
  },
};
const PLATE_TEXT = '#f2754e';
// PartPlate.cpp's sizes, in its icon units, scaled to the bed by icon_scale_factor()
const ICON_SIZE = 16;
const NAME_SIZE = 9;
const ICON_GAP_LEFT = 3;
const TEXT_OFFSET_X2 = 1;
const TEXT_OFFSET_Y = 1;
const PLATE_GAP = 1 / 5;
const ICON_GAP_TOP = 3;
const ICON_GAP_Y = 5;

/** The buttons the desktop draws beside each plate, by their slot from its back right corner. */
export type PlateAction = 'delete' | 'orient' | 'arrange' | 'lock' | 'settings' | 'move_to_front' | 'rename';
export const PLATE_ICONS: readonly { action: PlateAction; slot: number; icon: string }[] = [
  { action: 'delete', slot: 0, icon: 'plate_close' },
  { action: 'orient', slot: 1, icon: 'plate_orient' },
  { action: 'arrange', slot: 2, icon: 'plate_arrange' },
  { action: 'lock', slot: 3, icon: 'plate_unlocked' },
  { action: 'settings', slot: 4, icon: 'plate_settings' },
  { action: 'move_to_front', slot: 5, icon: 'plate_move_front' },
];

const iconTextures = new Map<string, THREE.Texture>();

/**
 * A plate icon as a texture, rasterized from its SVG as the desktop's PartPlateList::generate_icon_textures()
 * loads it; `onLoad` is called once it is drawn, to render again.
 */
export function plateIconTexture(name: string, onLoad: () => void): THREE.Texture {
  let texture = iconTextures.get(name);
  if (!texture) {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 128;
    const created = new THREE.CanvasTexture(canvas);
    created.colorSpace = THREE.SRGBColorSpace;
    created.anisotropy = 8;
    texture = created;
    iconTextures.set(name, created);
    const image = new Image();
    image.onload = () => {
      canvas.getContext('2d')!.drawImage(image, 0, 0, canvas.width, canvas.height);
      created.needsUpdate = true;
      created.userData.loaded = true;
      created.dispatchEvent({ type: 'loaded' } as never);
    };
    image.src = `${import.meta.env.BASE_URL}icons/${encodeURIComponent(name)}.svg`;
  }
  if (texture.userData.loaded) return texture;
  const listener = () => {
    texture.removeEventListener('loaded' as never, listener);
    onLoad();
  };
  texture.addEventListener('loaded' as never, listener);
  return texture;
}

/** Removes a group's children and frees what they own. */
export function disposeChildren(group: THREE.Group) {
  for (const child of [...group.children]) {
    group.remove(child);
    child.traverse((node) => {
      const n = node as THREE.Mesh | THREE.LineSegments;
      // Mesh geometries are shared through the blob cache, so only the scene's own are freed.
      if (node.userData.ownGeometry) n.geometry?.dispose();
      const materials = Array.isArray(n.material) ? n.material : n.material ? [n.material] : [];
      for (const m of materials) {
        // The plate icons' textures are shared, kept for the next build.
        if (!node.userData.sharedMap) (m as THREE.MeshBasicMaterial).map?.dispose();
        m.dispose();
      }
    });
  }
}

/**
 * A text flat on the bed, as the desktop draws a plate's name and number: `height` mm tall, its
 * bottom left corner at (x, y), or its box filled when `width` is given.
 */
function bedText(text: string, x: number, y: number, height: number, width?: number): THREE.Mesh {
  const px = 64;
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d')!;
  const font = `700 ${px}px ${getComputedStyle(document.body).fontFamily || 'sans-serif'}`;
  ctx.font = font;
  canvas.width = Math.ceil(ctx.measureText(text).width) + 4;
  canvas.height = Math.ceil(px * 1.25);
  ctx.font = font;
  ctx.fillStyle = PLATE_TEXT;
  ctx.textBaseline = 'middle';
  ctx.fillText(text, 2, canvas.height / 2);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;
  const w = width ?? (height * canvas.width) / canvas.height;
  const mesh = new THREE.Mesh(
    new THREE.PlaneGeometry(w, height),
    new THREE.MeshBasicMaterial({ map: texture, transparent: true, depthWrite: false }),
  );
  mesh.userData.ownGeometry = true;
  mesh.position.set(x + w / 2, y + height / 2, 0.01);
  return mesh;
}

/** What framing the plates needs: a key that changes with their size and number, and their box. */
export interface PlatesFrame {
  key: string;
  box: THREE.Box3;
}

/**
 * Draws the plates into `target`, replacing what it held: the printer's bed at each plate's offset,
 * with its 10 mm grid, its number at its front right and, over the current one, the plate's name.
 */
export function buildPlates(
  target: THREE.Group,
  bed: Bed,
  plates: Project['plates'],
  current: number,
  /** The name of a plate that has none. */
  name: string,
  dark: boolean,
  /** Draw the buttons beside each plate (the Prepare view); `onIcon` renders again once one loads. */
  icons?: { hovered?: { plate: number; action: PlateAction }; onIcon: () => void },
  redraw?: () => void,
): PlatesFrame | undefined {
  const colors = dark ? SCENE_COLORS.dark : SCENE_COLORS.light;
  disposeChildren(target);
  if (bed.area.length < 3) return undefined;

  const xs = bed.area.map((p) => p[0]!);
  const ys = bed.area.map((p) => p[1]!);
  const [minX, maxX, minY, maxY] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const shape = new THREE.Shape(bed.area.map(([x, y]) => new THREE.Vector2(x, y)));
  // PartPlate::icon_scale_factor()
  const factor = Math.min((maxY - minY) / 200, ((maxX - minX) * PLATE_GAP) / (ICON_SIZE + 2 * ICON_GAP_LEFT));

  for (const plate of plates) {
    const selected = plate.index === current;
    const [ox, oy] = plate.offset as [number, number];
    const group = new THREE.Group();
    group.position.set(ox, oy, 0);
    group.userData.plate = plate.index;

    const surface = new THREE.Mesh(
      new THREE.ShapeGeometry(shape),
      new THREE.MeshBasicMaterial({
        color: selected ? colors.plate : colors.otherPlate,
        ...bedSurfaceOffset,
      }),
    );
    surface.userData.ownGeometry = true;
    surface.userData.plate = plate.index;
    surface.position.z = -0.02;
    group.add(surface);

    const points: number[] = [];
    for (let x = Math.ceil(minX / 10) * 10; x <= maxX; x += 10) points.push(x, minY, 0, x, maxY, 0);
    for (let y = Math.ceil(minY / 10) * 10; y <= maxY; y += 10) points.push(minX, y, 0, maxX, y, 0);
    const grid = new THREE.BufferGeometry();
    grid.setAttribute('position', new THREE.Float32BufferAttribute(points, 3));
    const lines = new THREE.LineSegments(
      grid,
      new THREE.LineBasicMaterial({ color: selected ? colors.grid : colors.otherGrid }),
    );
    lines.userData.ownGeometry = true;
    group.add(lines);
    if (selected) {
      const axes = new THREE.AxesHelper(25 * factor);
      axes.position.set(minX, minY, 0.04);
      axes.setColors(new THREE.Color(0xe44c62), new THREE.Color(0x86c945), new THREE.Color(0x3784ef));
      axes.userData.ownGeometry = true;
      group.add(axes);
    }

    // PartPlate::calc_vertex_for_number(): "01" beside the front right corner
    const size = ICON_SIZE * factor;
    const inset = TEXT_OFFSET_X2 * factor;
    const number = String(plate.index + 1).padStart(2, '0');
    group.add(
      bedText(
        number,
        maxX + ICON_GAP_LEFT * factor + inset,
        minY + TEXT_OFFSET_Y * factor,
        size - 2 * TEXT_OFFSET_Y * factor,
        size - 2 * inset,
      ),
    );
    // PartPlate::calc_vertex_for_icons(): the buttons in a column right of the back right corner
    if (icons)
      for (const { action, slot, icon } of PLATE_ICONS) {
        const hover = icons.hovered?.plate === plate.index && icons.hovered.action === action;
        const name =
          action === 'lock' && plate.locked
            ? 'plate_locked'
            : action === 'settings' && plate.customized
              ? 'plate_settings_changed'
              : icon;
        const file = `${name}${hover ? '_hover' : ''}${dark ? '_dark' : ''}`;
        const button = new THREE.Mesh(
          new THREE.PlaneGeometry(size, size),
          new THREE.MeshBasicMaterial({
            map: plateIconTexture(file, icons.onIcon),
            transparent: true,
            depthWrite: false,
          }),
        );
        button.userData.ownGeometry = true;
        button.userData.sharedMap = true;
        button.userData.plateAction = action;
        button.userData.plate = plate.index;
        const top = maxY - (slot * (size + ICON_GAP_Y * factor) + ICON_GAP_TOP * factor);
        button.position.set(maxX + ICON_GAP_LEFT * factor + size / 2, top - size / 2, 0.02);
        group.add(button);
      }
    // PartPlate::generate_plate_name_texture(): the name along the back left edge, and in the Prepare
    // view its edit icon after it (calc_vertex_for_plate_name_edit_icon()); either renames the plate.
    if (selected) {
      const y = maxY + TEXT_OFFSET_Y * factor;
      const height = NAME_SIZE * factor;
      const text = bedText(plate.name || name, minX, y, height);
      group.add(text);
      if (icons) {
        text.userData.plate = plate.index;
        text.userData.plateAction = 'rename';
        const hover = icons.hovered?.plate === plate.index && icons.hovered.action === 'rename';
        const file = `plate_name_edit${hover ? '_hover' : ''}${dark ? '_dark' : ''}`;
        const edit = new THREE.Mesh(
          new THREE.PlaneGeometry(height, height),
          new THREE.MeshBasicMaterial({
            map: plateIconTexture(file, icons.onIcon),
            transparent: true,
            depthWrite: false,
          }),
        );
        edit.userData.ownGeometry = true;
        edit.userData.sharedMap = true;
        edit.userData.plateAction = 'rename';
        edit.userData.plate = plate.index;
        const width = (text.geometry as THREE.PlaneGeometry).parameters.width;
        edit.position.set(minX + width + height / 2, y + height / 2, 0.02);
        group.add(edit);
      }
    }
    const outline = new THREE.LineLoop(
      new THREE.BufferGeometry().setFromPoints(bed.area.map(([x, y]) => new THREE.Vector3(x, y, 0.01))),
      new THREE.LineBasicMaterial({ color: colors.outline }),
    );
    outline.userData.ownGeometry = true;
    group.add(outline);
    target.add(group);
    const render = icons?.onIcon ?? redraw;
    if ((bed.profile || bed.custom_model || bed.custom_texture) && render)
      decorateBed(
        bed.profile ?? '',
        group,
        new THREE.Box2(new THREE.Vector2(minX, minY), new THREE.Vector2(maxX, maxY)),
        render,
        plate.bed_type ?? 'hot_plate',
        selected ? colors.plate : colors.otherPlate,
        bed,
      );
  }

  const box = new THREE.Box3();
  for (const plate of plates) {
    const [ox, oy] = plate.offset as [number, number];
    // with room for the plate's number at its right and its name behind it, on both sides so that
    // the plate stays in the middle
    const mx = (ICON_GAP_LEFT + ICON_SIZE) * factor;
    const my = NAME_SIZE * factor;
    box.expandByPoint(new THREE.Vector3(minX + ox - mx, minY + oy - my, 0));
    box.expandByPoint(new THREE.Vector3(maxX + ox + mx, maxY + oy + my, 0));
  }
  return { key: `${minX},${maxX},${minY},${maxY},${plates.length}`, box };
}
