import type { components } from '../api/schema.gen';
import type { ModelObject, ProjectOp } from '../api/projects';
import type { Translator } from '../i18n/catalog';
import type { MenuEntry } from '../ui/ContextMenu';
import type { IconName } from '../ui/icons.gen';

export type AlignType = components['schemas']['AlignObjectsOp']['type'];

export interface AlignItem {
  type: AlignType;
  /** The desktop's msgid; the axis follows it untranslated. */
  label: string;
  axis: string;
  icon: IconName;
}

const item = (type: AlignType, label: string, axis: string, icon: IconName): AlignItem => ({
  type,
  label,
  axis,
  icon,
});

// MenuFactory::append_menu_item_align_distribute(): the groups between its separators.
export const DISTRIBUTE_ITEMS: readonly AlignItem[] = [
  item('distribute_x', 'Distribute left-right', 'X', 'distribute_x'),
  item('distribute_y', 'Distribute front-back', 'Y', 'distribute_y'),
  item('distribute_z', 'Distribute top-bottom', 'Z', 'distribute_z'),
];
export const ALIGN_ITEMS: readonly (readonly AlignItem[])[] = [
  [
    item('x_min', 'Align left', '-X', 'align_x_min'),
    item('x_center', 'Align left-right center', 'X', 'align_x_center'),
    item('x_max', 'Align right', '+X', 'align_x_max'),
  ],
  [
    item('y_min', 'Align front', '-Y', 'align_y_min'),
    item('y_center', 'Align front-back center', 'Y', 'align_y_center'),
    item('y_max', 'Align back', '+Y', 'align_y_max'),
  ],
  [
    item('z_min', 'Align bottom', '-Z', 'align_z_min'),
    item('z_center', 'Align top-bottom center', 'Z', 'align_z_center'),
    item('z_max', 'Align top', '+Z', 'align_z_max'),
  ],
];

export const alignLabel = (t: Translator['t'], a: AlignItem) => `${t(a.label)} (${a.axis})`;

const isDistribute = (type: AlignType) => type.startsWith('distribute_');

/**
 * GLGizmoAlignment::can_align() and can_distribute() of whole objects: why `type` cannot apply to them ('' when
 * the desktop names no reason), or undefined when it can. Aligning within the selection needs two instances, to
 * the plate one, distributing three.
 */
export function whyNotAlign(
  t: Translator['t'],
  objects: readonly ModelObject[],
  targets: readonly number[],
  type: AlignType,
  toPlate: boolean,
): string | undefined {
  const z = type.startsWith('z') || type === 'distribute_z';
  if (z && toPlate && !isDistribute(type)) return t('Aligning to the plate is available in X and Y only');
  if (z && targets.some((o) => objects[o]?.auto_drop))
    return t('Turn off Auto-Drop for the selected objects to move them in Z');
  const count = targets.reduce((n, o) => n + (objects[o]?.instances.length ?? 0), 0);
  const needed = isDistribute(type) ? 3 : toPlate ? 1 : 2;
  if (count >= needed) return undefined;
  // GizmoObjectManipulation: too few items is the reason when there are items to move.
  return count > 0 ? t('Select at least 3 parts or objects') : '';
}

/** The Align/Distribute submenu of the object menus, aligning within the selection. */
export function alignMenu(
  t: Translator['t'],
  objects: readonly ModelObject[],
  targets: number[],
  run: (op: ProjectOp) => void,
): MenuEntry {
  const entry = (a: AlignItem): MenuEntry => ({
    label: alignLabel(t, a),
    icon: a.icon,
    disabled: whyNotAlign(t, objects, targets, a.type, false) !== undefined,
    onSelect: () => run({ op: 'object.align', objects: targets, type: a.type }),
  });
  return {
    label: t('Align/Distribute'),
    help: t('Align and distribute objects'),
    // Anything that can be distributed can also be aligned, and aligning in X has no extra condition.
    disabled: whyNotAlign(t, objects, targets, 'x_min', false) !== undefined,
    submenu: [
      ...DISTRIBUTE_ITEMS.map(entry),
      ...ALIGN_ITEMS.flatMap((group) => ['separator' as const, ...group.map(entry)]),
    ],
  };
}
