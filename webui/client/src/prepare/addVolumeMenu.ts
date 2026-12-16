import type { Bed } from './sceneView';
import type { components } from '../api/schema.gen';
import type { Translator } from '../i18n/catalog';
import type { MenuEntry } from '../ui/ContextMenu';
import type { IconName } from '../ui/icons.gen';

export type VolumeType = components['schemas']['VolumeType'];
export type Shape = components['schemas']['AddPrimitiveOp']['shape'];

// MenuFactory's ADD_VOLUME_MENU_ITEMS, the types a menu adds; Precise Seam and Painted Modifier are not
// offered here.
const VOLUME_ITEMS: readonly (readonly [VolumeType, string, IconName])[] = [
  ['part', 'Add Part', 'menu_add_part'],
  ['negative_volume', 'Add Negative Part', 'menu_add_negative'],
  ['modifier', 'Add Modifier', 'menu_add_modifier'],
  ['support_blocker', 'Add Support Blocker', 'menu_support_blocker'],
  ['support_enforcer', 'Add Support Enforcer', 'menu_support_enforcer'],
];

// MenuFactory::append_submenu_add_generic(): the shapes, by the desktop's names.
export const SHAPES: readonly (readonly [Shape, string, IconName])[] = [
  ['cube', 'Cube', 'menu_obj_cube'],
  ['cylinder', 'Cylinder', 'menu_obj_cylinder'],
  ['sphere', 'Sphere', 'menu_obj_sphere'],
  ['cone', 'Cone', 'menu_obj_cone'],
  ['disc', 'Disc', 'menu_obj_disc'],
  ['torus', 'Torus', 'menu_obj_torus'],
];

/**
 * MenuFactory::append_menu_items_add_volume(): Add Part, Add Negative Part, Add Modifier, Add Support
 * Blocker and Add Support Enforcer, each with Load... and the shapes. `onShape` gets the volume's name as
 * ObjectList::load_generic_subobject() makes it, "Generic-" and the shape's name, and the shape's name.
 */
export function addVolumeMenu(
  t: Translator['t'],
  onLoad: (type: VolumeType) => void,
  onShape: (type: VolumeType, shape: Shape, name: string, label: string) => void,
): MenuEntry[] {
  return VOLUME_ITEMS.map(([type, label, icon]) => ({
    label: t(label),
    icon,
    submenu: [
      { label: t('Load...'), icon: 'menu_load', onSelect: () => onLoad(type) },
      'separator',
      ...SHAPES.map(([shape, name, shapeIcon]) => ({
        label: t(name),
        icon: shapeIcon,
        onSelect: () => onShape(type, shape, `${t('Generic')}-${t(name)}`, t(name)),
      })),
    ],
  }));
}

/** A dimension of a shape, as the size dialog asks for it. */
export interface SizeField {
  label: string;
  value: number;
}

// primitive_size_names(): the dimensions of each shape.
const SIZE_NAMES: Record<Shape, readonly string[]> = {
  cube: ['X', 'Y', 'Z'],
  cylinder: ['Diameter', 'Height'],
  cone: ['Diameter', 'Height'],
  disc: ['Diameter', 'Height'],
  sphere: ['Diameter'],
  torus: ['Inner diameter', 'Tube diameter'],
};

// The desktop keeps a saved size in its app config ("primitive_size", <shape>); the browser keeps it here.
const savedKey = (shape: Shape) => `primitive_size.${shape}`;

/**
 * primitive_size_fields() and apply_saved_primitive_size(): the size the dialog starts from, the one the
 * user saved for the shape or else the default for a bed this large (its larger side, in mm).
 */
export function primitiveSizeFields(t: Translator['t'], shape: Shape, maxBedSize: number): SizeField[] {
  // GLCanvas3D::get_size_proportional_to_max_bed_size(0.1)
  const side = 0.1 * maxBedSize;
  const fields = SIZE_NAMES[shape].map((name) => ({ label: t(name), value: side }));
  if (shape === 'disc') fields[1]!.value = 0.2;
  else if (shape === 'torus') {
    fields[0]!.value = 0.75 * side;
    fields[1]!.value = 0.25 * side;
  }
  const saved = (localStorage.getItem(savedKey(shape)) ?? '').trim().split(/\s+/).map(Number);
  if (saved.length === fields.length && saved.every((v) => Number.isFinite(v) && v > 0))
    saved.forEach((v, i) => (fields[i]!.value = v));
  return fields;
}

/** "Save these settings as default": the size the shape is offered with from now on. */
export function savePrimitiveSize(shape: Shape, size: readonly number[]): void {
  localStorage.setItem(savedKey(shape), size.join(' '));
}

// What the desktop's "Add" dialog offers (Plater::priv::load_files and its file filters).
export const MODEL_FILES = '.3mf,.stl,.obj,.step,.stp,.amf,.drc,.ply,.svg';
// The larger side of the bed (mm), which the desktop's default sizes are proportional to.
export function maxBedSize(bed: Bed): number {
  const xs = bed.area.map((p) => p[0]!);
  const ys = bed.area.map((p) => p[1]!);
  return Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
}
