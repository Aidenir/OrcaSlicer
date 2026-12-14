import { useCallback, useEffect, useRef, useState, type DragEvent } from 'react';

import {
  useCurrentProject,
  useImportFiles,
  useProject,
  useProjectOp,
  type ModelObject,
  type Project,
  type ProjectOp,
} from '../api/projects';
import { useDarkMode } from '../app/theme';
import { useT } from '../i18n/store';
import { ContextMenu, type MenuEntry } from '../ui/ContextMenu';
import { Icon } from '../ui/Icon';
import { CloneDialog } from './CloneDialog';
import { PlateList } from './PlateList';
import { PlateView } from './PlateView';
import type { Bed, Pick } from './sceneView';

// What the desktop's "Add" dialog offers (Plater::priv::load_files and its file filters).
const MODEL_FILES = '.3mf,.stl,.obj,.step,.stp,.amf,.drc,.ply,.svg';
// The desktop's limit on plates (PartPlate.hpp, MAX_PLATE_COUNT).
const MAX_PLATES = 36;
// Selection::can_drop() and can_center(): what counts as on the bed, and as centred (mm).
const ON_BED = 0.001;
const CENTRED = 1e-4;
const MAC = /Mac|iPhone|iPad/.test(navigator.userAgent);

interface Menu {
  x: number;
  y: number;
  /** The objects it acts on; empty for the plate's menu. */
  objects: number[];
}

/** The plate an object is on, by its first instance as the desktop counts it, or `current`. */
function plateOf(object: ModelObject, current: number): number {
  const plate = object.instances[0]?.plate ?? -1;
  return plate < 0 ? current : plate;
}

/** Whether Drop would move an instance of the objects (Selection::can_drop()). */
function canDrop(objects: readonly ModelObject[], indices: readonly number[]): boolean {
  return indices.some((o) => objects[o]?.instances.some((i) => Math.abs(i.bbox.min[2]!) > ON_BED));
}

/** Whether Center would move the objects of a plate (Selection::can_center()). */
function canCenter(
  bed: Bed,
  plates: Project['plates'],
  objects: readonly ModelObject[],
  indices: readonly number[],
  current: number,
): boolean {
  const xs = bed.area.map((p) => p[0]!);
  const ys = bed.area.map((p) => p[1]!);
  const byPlate = new Map<number, number[]>();
  for (const o of indices) {
    const object = objects[o];
    if (!object) continue;
    const plate = plateOf(object, current);
    byPlate.set(plate, [...(byPlate.get(plate) ?? []), o]);
  }
  for (const [plate, group] of byPlate) {
    const [ox, oy] = (plates[plate]?.offset ?? [0, 0]) as [number, number];
    const middle = [
      (Math.min(...xs) + Math.max(...xs)) / 2 + ox,
      (Math.min(...ys) + Math.max(...ys)) / 2 + oy,
    ];
    const box = { min: [Infinity, Infinity], max: [-Infinity, -Infinity] };
    for (const o of group)
      for (const instance of objects[o]!.instances)
        for (const axis of [0, 1]) {
          box.min[axis] = Math.min(box.min[axis]!, instance.bbox.min[axis]!);
          box.max[axis] = Math.max(box.max[axis]!, instance.bbox.max[axis]!);
        }
    if ([0, 1].some((axis) => Math.abs((box.min[axis]! + box.max[axis]!) / 2 - middle[axis]!) > CENTRED))
      return true;
  }
  return false;
}

/** The plates in 3D, the canvas toolbar above them, and the drop target for model files. */
export function PlateArea({
  bed,
  colors,
  sidebar,
  onToggleSidebar,
}: {
  bed: Bed;
  colors: readonly string[];
  /** Whether the sidebar shows; the button at the canvas's top left collapses and expands it. */
  sidebar: boolean;
  onToggleSidebar(): void;
}) {
  const { t } = useT();
  const id = useCurrentProject((s) => s.id);
  const plate = useCurrentProject((s) => s.plate);
  const setPlate = useCurrentProject((s) => s.setPlate);
  const project = useProject();
  const importFiles = useImportFiles();
  const projectOp = useProjectOp();
  const [selection, setSelection] = useState<ReadonlySet<number>>(new Set());
  const [menu, setMenu] = useState<Menu>();
  const [cloning, setCloning] = useState<number[]>();
  const [dragging, setDragging] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  // The desktop's canvas toolbar has its own icons for the dark theme (GLCanvas3D::_init_main_toolbar).
  const dark = useDarkMode();

  const objects = project.data?.objects ?? [];
  const plates = project.data?.plates ?? [{ index: 0, offset: [0, 0] }];
  const busy = importFiles.isPending || projectOp.isPending;
  // Objects the server no longer has drop out of the selection.
  const selected = [...selection].filter((o) => o < objects.length).sort((a, b) => a - b);
  const selectedSet = new Set(selected);

  const run = useCallback(
    (op: ProjectOp, after?: () => void) => {
      if (id === undefined) return;
      projectOp.mutate({ id, op }, { onSuccess: after });
    },
    [id, projectOp],
  );

  const remove = useCallback(
    (indices: readonly number[]) => {
      if (indices.length > 0)
        run({ op: 'object.delete', objects: [...indices] }, () => setSelection(new Set()));
    },
    [run],
  );

  const onPick = useCallback(({ object, additive }: Pick) => {
    setMenu(undefined);
    setSelection((current) => {
      if (object === undefined) return additive ? current : new Set();
      if (!additive) return new Set([object]);
      const next = new Set(current);
      if (next.has(object)) next.delete(object);
      else next.add(object);
      return next;
    });
  }, []);

  const onContextMenu = ({ object }: Pick, x: number, y: number) => {
    if (object === undefined) return setMenu({ x, y, objects: [] });
    // As on the desktop, a right click on an object that is not selected selects it alone.
    if (!selectedSet.has(object)) setSelection(new Set([object]));
    setMenu({ x, y, objects: selectedSet.has(object) ? selected : [object] });
  };

  // The desktop's shortcuts in the 3D scene, unless a field has the focus: Delete removes the selected
  // objects, Ctrl+K clones them, Escape deselects.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest('input, select, textarea, [contenteditable], dialog, [role="menu"]')) return;
      if (e.key === 'Delete' || e.key === 'Backspace') remove(selected);
      else if (e.key === 'Escape') setSelection(new Set());
      else if (e.key.toLowerCase() === 'k' && (MAC ? e.metaKey : e.ctrlKey) && selected.length > 0) {
        e.preventDefault();
        setCloning(selected);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [remove, selected]);

  const load = (files: FileList | null) => {
    if (files && files.length > 0) importFiles.mutate(Array.from(files));
  };
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    load(e.dataTransfer.files);
  };
  const error = importFiles.error ?? projectOp.error;

  const objectMenu = (targets: number[]): MenuEntry[] => {
    const single = targets.length === 1;
    const onPlates = new Set(targets.map((o) => plateOf(objects[o]!, plate)));
    const mirror = (axis: 'x' | 'y' | 'z', label: string, help: string): MenuEntry => ({
      label,
      help,
      icon: `menu_mirror_${axis}`,
      onSelect: () => run({ op: 'object.mirror', objects: targets, axis }),
    });
    return [
      // MenuFactory::create_extra_object_menu(), and multi_selection_menu() for several objects
      ...(single
        ? [
            { label: t('Clone'), shortcut: MAC ? '⌘K' : 'Ctrl+K', onSelect: () => setCloning(targets) },
            'separator' as const,
          ]
        : []),
      {
        label: t('Center'),
        disabled: !canCenter(bed, plates, objects, targets, plate),
        onSelect: () => run({ op: 'object.center', objects: targets, plate }),
      },
      {
        label: t('Drop'),
        disabled: !canDrop(objects, targets),
        onSelect: () => run({ op: 'object.drop', objects: targets }),
      },
      ...(single
        ? [
            {
              label: t('Transform'),
              submenu: [
                { label: `${t('Mirror')}:`, heading: true },
                mirror('x', t('Along X Axis'), t('Mirror along the X axis')),
                mirror('y', t('Along Y Axis'), t('Mirror along the Y axis')),
                mirror('z', t('Along Z Axis'), t('Mirror along the Z axis')),
              ],
            },
          ]
        : []),
      {
        label: t('Plate'),
        submenu: [
          ...plates.map((p) => ({
            label: `${t('Plate')} ${p.index + 1}`,
            disabled: onPlates.size === 1 && onPlates.has(p.index),
            onSelect: () => run({ op: 'object.move_to_plate', objects: targets, to: p.index }),
          })),
          'separator' as const,
          {
            label: t('Add plate'),
            disabled: plates.length >= MAX_PLATES,
            onSelect: () => run({ op: 'object.move_to_plate', objects: targets, to: plates.length }),
          },
        ],
      },
      'separator',
      {
        label: t('Delete'),
        help: t('Delete the selected object'),
        icon: 'menu_delete',
        shortcut: MAC ? '⌫' : 'Del',
        onSelect: () => remove(targets),
      },
    ];
  };

  // MenuFactory::create_plate_menu(): what the plate's menu offers for these ops.
  const plateMenu = (): MenuEntry[] => {
    const onPlate = objects.flatMap((object, o) => (plateOf(object, -1) === plate ? [o] : []));
    return [
      {
        label: t('Select All'),
        help: t('Select all objects on the current plate'),
        disabled: onPlate.length === 0,
        onSelect: () => setSelection(new Set(onPlate)),
      },
      'separator',
      {
        label: t('Delete All'),
        help: t('Delete all objects on the current plate'),
        disabled: onPlate.length === 0,
        onSelect: () => remove(onPlate),
      },
      'separator',
      {
        label: t('Arrange'),
        help: t('Arrange current plate'),
        disabled: onPlate.length === 0,
        onSelect: () => run({ op: 'plate.arrange', plate }),
      },
    ];
  };

  return (
    <div
      className="plate-area"
      data-dragging={dragging || undefined}
      onDragOver={(e) => {
        if (!e.dataTransfer.types.includes('Files')) return;
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false);
      }}
      onDrop={onDrop}
    >
      <PlateView
        bed={bed}
        plates={plates}
        current={plate}
        objects={objects}
        colors={colors}
        selected={selectedSet}
        onPick={onPick}
        onContextMenu={onContextMenu}
      />
      <div className="canvas-left">
        <button
          type="button"
          className="sidebar-toggle"
          aria-label={sidebar ? t('Collapse sidebar') : t('Expand sidebar')}
          title={sidebar ? t('Collapse sidebar') : t('Expand sidebar')}
          aria-expanded={sidebar}
          onClick={onToggleSidebar}
        >
          <Icon name="collapse" size={16} />
        </button>
        <PlateList
          bed={bed}
          plates={plates}
          objects={objects}
          colors={colors}
          current={plate}
          onSelect={setPlate}
        />
      </div>
      <div className="canvas-toolbar" role="toolbar" aria-label={t('Plate')}>
        <button
          type="button"
          className="canvas-tool"
          title={t('Add')}
          aria-label={t('Add')}
          disabled={busy}
          onClick={() => input.current?.click()}
        >
          <Icon name={dark ? 'toolbar_open_dark' : 'toolbar_open'} size={24} />
        </button>
        <button
          type="button"
          className="canvas-tool"
          title={t('Arrange all objects')}
          aria-label={t('Arrange all objects')}
          disabled={busy || id === undefined || objects.length === 0}
          onClick={() => run({ op: 'plate.arrange' })}
        >
          <Icon name={dark ? 'toolbar_arrange_dark' : 'toolbar_arrange'} size={24} />
        </button>
        <button
          type="button"
          className="canvas-tool"
          title={t('Delete the selected object')}
          aria-label={t('Delete the selected object')}
          disabled={busy || selected.length === 0}
          onClick={() => remove(selected)}
        >
          <Icon name="delete" size={24} />
        </button>
      </div>
      <input
        ref={input}
        type="file"
        accept={MODEL_FILES}
        multiple
        hidden
        data-testid="model-file-input"
        onChange={(e) => {
          load(e.target.files);
          e.target.value = '';
        }}
      />
      {menu && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          label={menu.objects.length > 0 ? (objects[menu.objects[0]!]?.name ?? '') : t('Plate')}
          entries={menu.objects.length > 0 ? objectMenu(menu.objects) : plateMenu()}
          onClose={() => setMenu(undefined)}
        />
      )}
      <CloneDialog
        open={cloning !== undefined}
        onClone={(count, arrange) =>
          cloning && run({ op: 'object.clone', objects: cloning, count, arrange, plate })
        }
        onClose={() => setCloning(undefined)}
      />
      {importFiles.isPending && (
        <div className="canvas-notice" role="status">
          {t('Loading...')}
        </div>
      )}
      {error && (
        <div className="canvas-notice canvas-error" role="alert">
          {error.message}
        </div>
      )}
    </div>
  );
}
