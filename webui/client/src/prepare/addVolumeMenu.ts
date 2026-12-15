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
const SHAPES: readonly (readonly [Shape, string, IconName])[] = [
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
 * ObjectList::load_generic_subobject() makes it, "Generic-" and the shape's name.
 */
export function addVolumeMenu(
  t: Translator['t'],
  onLoad: (type: VolumeType) => void,
  onShape: (type: VolumeType, shape: Shape, name: string) => void,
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
        onSelect: () => onShape(type, shape, `${t('Generic')}-${t(name)}`),
      })),
    ],
  }));
}
