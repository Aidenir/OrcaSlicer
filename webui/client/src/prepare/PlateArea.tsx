import { useShortcuts } from '../app/preferences';
import { UndoRedo } from '../app/UndoRedo';
import { useCompact } from '../app/useCompact';
import { CameraButtons } from '../scene/CameraButtons';

import { ViewCube } from './ViewCube';
import { CalibrationDialog } from './CalibrationDialog';
import { EditPanel } from './EditPanel';
import { EDIT_TOOLS, type EditTool } from './editTools';
import type { SceneView } from './sceneView';
import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from 'react';

import { ApiError } from '../api/client';
import {
  useCurrentProject,
  useImportFiles,
  useProjectFile,
  useLoadVolumes,
  useFlattenFaces,
  useProject,
  useProjectOp,
  useObjectClipboard,
  type ModelObject,
  type Project,
  type ProjectOp,
} from '../api/projects';
import { useDarkMode } from '../app/theme';
import { useT } from '../i18n/store';
import { ContextMenu, type MenuEntry } from '../ui/ContextMenu';
import { Icon } from '../ui/Icon';
import type { IconName } from '../ui/icons.gen';
import { CloneDialog } from './CloneDialog';
import { ManipulationPanel } from './ManipulationPanel';
import { InstancesDialog, KeepZDialog, PrimitiveSizeDialog, RenameDialog } from './ObjectDialogs';
import {
  addVolumeMenu,
  MODEL_FILES,
  maxBedSize,
  primitiveSizeFields,
  savePrimitiveSize,
  type Shape,
  type VolumeType,
} from './addVolumeMenu';
import { alignMenu } from './alignMenu';
import { changeFilament } from './filamentMenu';
import { PlateList } from './PlateList';
import { PlateSettingsDialog } from './PlateSettingsDialog';
import { PlateView } from './PlateView';
import { usePrepareSelection } from './selection';
import type { Bed, Gizmo, InstanceMatrix, Pick, PlateAction } from './sceneView';

// The desktop's limit on plates (PartPlate.hpp, MAX_PLATE_COUNT).
const MAX_PLATES = 36;
// Selection::can_drop() and can_center(): what counts as on the bed, and as centred (mm).
const ON_BED = 0.001;
const CENTRED = 1e-4;
const MAC = /Mac|iPhone|iPad/.test(navigator.userAgent);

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
  filaments,
  sidebar,
  onToggleSidebar,
}: {
  bed: Bed;
  colors: readonly string[];
  /** The filaments' preset names, by slot, for Change Filament. */
  filaments: readonly string[];
  /** Whether the sidebar shows; the button at the canvas's top left collapses and expands it. */
  sidebar: boolean;
  onToggleSidebar(): void;
}) {
  const keys = useShortcuts();
  const { GIZMOS, GIZMO_KEYS } = useMemo(() => {
    // GLGizmosManager::init(): the gizmos the toolbar offers, their names and keys.
    const GIZMOS: { gizmo: Gizmo; name: string; key: string }[] = [
      { gizmo: 'move', name: 'Move', key: keys.gizmo_move.toLowerCase() },
      { gizmo: 'rotate', name: 'Rotate', key: keys.gizmo_rotate.toLowerCase() },
      { gizmo: 'scale', name: 'Scale', key: keys.gizmo_scale.toLowerCase() },
      { gizmo: 'flatten', name: 'Lay on Face', key: keys.gizmo_flatten.toLowerCase() },
    ];
    const GIZMO_KEYS: Record<string, Gizmo> = Object.fromEntries(GIZMOS.map((g) => [g.key, g.gizmo]));
    return { GIZMOS, GIZMO_KEYS };
  }, [keys]);
  const { t, tc } = useT();
  const id = useCurrentProject((s) => s.id);
  const plate = useCurrentProject((s) => s.plate);
  const setPlate = useCurrentProject((s) => s.setPlate);
  const project = useProject();
  const importFiles = useImportFiles();
  const projectFile = useProjectFile();
  const openFile = useRef<HTMLInputElement>(null);
  const loadVolumes = useLoadVolumes();
  const projectOp = useProjectOp();
  const clipboard = useObjectClipboard();
  const selection = usePrepareSelection((s) => s.objects);
  const setSelection = usePrepareSelection((s) => s.select);
  const menu = usePrepareSelection((s) => s.menu);
  const setMenu = usePrepareSelection((s) => s.setMenu);
  const setObjectsMode = usePrepareSelection((s) => s.setObjectsMode);
  const [calibrating, setCalibrating] = useState(false);
  const [editSession, setEditing] = useState<{ tool: EditTool; object: number; plate: number }>();
  const compact = useCompact();
  const [view, setView] = useState<SceneView>();
  const [cloning, setCloning] = useState<number[]>();
  // The object whose number of instances, or name, a dialog asks for, and the one whose split asks
  // whether to keep the pieces' height.
  const [instancesOf, setInstancesOf] = useState<number>();
  const [renaming, setRenaming] = useState<number>();
  const [renamingPlate, setRenamingPlate] = useState<number>();
  const [plateSettingsOf, setPlateSettingsOf] = useState<number>();
  const [settingsError, setSettingsError] = useState<Error>();
  const [splitting, setSplitting] = useState<number>();
  // The shape whose size the dialog asks for before it is added.
  const [sizing, setSizing] = useState<{
    object: number;
    type: VolumeType;
    shape: Shape;
    name: string;
    label: string;
  }>();
  const [dragging, setDragging] = useState(false);
  // The gizmo the user turned on; it shows while something is selected.
  const [gizmo, setGizmo] = useState<Gizmo>();
  const input = useRef<HTMLInputElement>(null);
  // Add Part / Add Modifier / … > Load...: its file chooser, and the object and type it loads for.
  const volumeInput = useRef<HTMLInputElement>(null);
  const [loadInto, setLoadInto] = useState<{ object: number; type: VolumeType }>();
  // A new choice opens the file chooser, still within the click's user activation.
  useEffect(() => {
    if (loadInto) volumeInput.current?.click();
  }, [loadInto]);
  // The desktop's canvas toolbar has its own icons for the dark theme (GLCanvas3D::_init_main_toolbar).
  const dark = useDarkMode();

  const objects = useMemo(() => project.data?.objects ?? [], [project.data]);
  const plates = useMemo(
    () => project.data?.plates ?? [{ index: 0, name: '', locked: false, customized: false, offset: [0, 0] }],
    [project.data],
  );
  const busy = projectFile.isPending || importFiles.isPending || loadVolumes.isPending || projectOp.isPending;
  // Objects the server no longer has drop out of the selection.
  // Keep the selection stable while a move is pending. A new Set makes PlateView
  // rebuild the scene from the previous server coordinates, discarding the drag preview.
  const selected = useMemo(
    () => [...selection].filter((o) => o < objects.length).sort((a, b) => a - b),
    [selection, objects.length],
  );
  const selectedSet = useMemo(() => new Set(selected), [selected]);

  const run = useCallback(
    (op: ProjectOp, after?: () => void, onQuestion?: () => void) => {
      if (id === undefined) return;
      projectOp.mutate(
        { id, op },
        {
          onSuccess: after,
          // 409: the op asks a question first (Split to objects' "keep Z?").
          onError: (e) => {
            if (onQuestion && e instanceof ApiError && e.status === 409) {
              projectOp.reset();
              onQuestion();
            }
          },
        },
      );
    },
    [id, projectOp],
  );

  // GLGizmoFlatten::on_is_activable(): one whole instance; the others need a selection.
  const canGizmo = (g: Gizmo) => (g === 'flatten' ? selected.length === 1 : selected.length > 0);
  const [snap, setSnap] = useState(15);
  useEffect(() => {
    view?.setRotationStep(compact ? snap : undefined);
  }, [compact, view, snap]);
  const shownGizmo = gizmo && canGizmo(gizmo) ? gizmo : undefined;
  // Lay on face offers the faces of one object (GLGizmoFlatten::on_is_activable()).
  const flattened = shownGizmo === 'flatten' && selected.length === 1 ? selected[0] : undefined;
  const faces = useFlattenFaces(id, flattened, project.data?.revision, flattened !== undefined);
  const toggleGizmo = useCallback((g: Gizmo) => {
    setEditing(undefined);
    setGizmo((now) => (now === g ? undefined : g));
  }, []);

  const onTransform = useCallback(
    async (kind: Gizmo, instances: InstanceMatrix[]) => {
      if (id === undefined) return false;
      try {
        await projectOp.mutateAsync({ id, op: { op: 'instances.transform', kind, instances } });
        return true;
      } catch {
        return false;
      }
    },
    [id, projectOp],
  );

  const split = useCallback(
    (object: number, keepZ?: boolean) =>
      run(
        { op: 'object.split', object, ...(keepZ === undefined ? {} : { keep_z: keepZ }) },
        () => setSelection(new Set()),
        () => setSplitting(object),
      ),
    [run, setSelection],
  );

  // Plater::priv::can_increase_instances() and can_decrease_instances(): one object, not cut, and
  // to add, every instance printable.
  const canAdd = (object: ModelObject | undefined) =>
    !!object && !object.cut && object.instances.every((i) => i.printable);
  const canRemove = (object: ModelObject | undefined) =>
    !!object && !object.cut && object.instances.length > 1;
  const single = selected.length === 1 ? objects[selected[0]!] : undefined;
  if (editSession && (editSession.object !== single?.id || editSession.plate !== plate))
    setEditing(undefined);
  const editing = editSession?.tool;
  const canEdit = !busy && !!single?.instances.length && single.volumes.some((v) => v.type === 'part');
  const toggleEdit = useCallback(
    (item: EditTool) => {
      if (!single || !canEdit) return;
      projectOp.reset();
      setGizmo(undefined);
      setEditing(editing === item ? undefined : { tool: item, object: single.id, plate });
    },
    [single, canEdit, projectOp, editing, plate],
  );
  const canAddInstance = canAdd(single);
  const canRemoveInstance = canRemove(single);
  const setInstances = useCallback(
    (object: number, count: number) => run({ op: 'object.set_instances', object, count }),
    [run],
  );

  const remove = useCallback(
    (indices: readonly number[]) => {
      if (indices.length > 0)
        run({ op: 'object.delete', objects: [...indices] }, () => setSelection(new Set()));
    },
    [run, setSelection],
  );

  const onPick = useCallback(
    ({ object, plate: picked, additive }: Pick) => {
      setMenu(undefined);
      // A click on a plate makes it the one the user works on, as on the desktop.
      if (object === undefined && picked !== undefined) setPlate(picked);
      setSelection((current) => {
        if (object === undefined) return additive ? current : new Set();
        if (!additive) return new Set([object]);
        const next = new Set(current);
        if (next.has(object)) next.delete(object);
        else next.add(object);
        return next;
      });
    },
    [setPlate, setMenu, setSelection],
  );

  // PartPlate::render_icons()'s buttons, each of which first makes its plate the current one.
  const onPlateAction = useCallback(
    (index: number, action: PlateAction) => {
      setPlate(index);
      if (action === 'delete') {
        if (plates.length > 1)
          run({ op: 'plate.delete', plate: index }, () => setPlate(Math.max(0, index - 1)));
      } else if (action === 'rename') setRenamingPlate(index);
      else if (action === 'settings') {
        setSettingsError(undefined);
        setPlateSettingsOf(index);
      } else if (action === 'orient') run({ op: 'plate.orient', plate: index });
      else if (action === 'lock') run({ op: 'plate.lock', plate: index, locked: !plates[index]?.locked });
      // Plater: the moved plate becomes the current one, now the first.
      else if (action === 'move_to_front')
        run({ op: 'plate.move_to_front', plate: index }, () => setPlate(0));
      else run({ op: 'plate.arrange', plate: index });
    },
    [plates, run, setPlate],
  );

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
      if (e.defaultPrevented) return;
      if (editing && e.key === 'Escape') {
        setEditing(undefined);
        e.preventDefault();
        return;
      }

      if (target?.closest('input, select, textarea, [contenteditable], dialog, [role="menu"]')) return;
      const letter = e.key.toUpperCase();
      if (!busy && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && !e.repeat) {
        const tool = EDIT_TOOLS.find((item) => item.key && keys[item.key] === letter);
        if (tool && (!editing || editing === tool)) {
          toggleEdit(tool);
          return;
        }
        if (!editing && objects.length) {
          if (letter === keys.arrange) {
            run({ op: 'plate.arrange' });
            return;
          }
          if (letter === keys.orient) {
            run(selected.length ? { op: 'object.orient', objects: selected } : { op: 'plate.orient' });
            return;
          }
          if (selected.length && letter === keys.toggle_printable) {
            run({
              op: 'object.printable',
              objects: selected,
              printable: !selected.every((index) => objects[index]?.instances.every((i) => i.printable)),
            });
            return;
          }
          if (selected.length && letter === keys.toggle_auto_drop) {
            run({
              op: 'object.auto_drop',
              objects: selected,
              auto_drop: !selected.every((index) => objects[index]?.auto_drop),
            });
            return;
          }
        }
      }
      if (editing && !GIZMO_KEYS[e.key.toLowerCase()]) return;
      if ((MAC ? e.metaKey : e.ctrlKey) && !e.altKey && !e.shiftKey) {
        const key = 'Ctrl+' + e.key.toUpperCase();
        if (key === keys.select_all && objects.length && !busy) {
          e.preventDefault();
          setSelection(new Set(objects.map((_, index) => index)));
          return;
        }
        if (key === keys.import_model) {
          e.preventDefault();
          if (!busy) input.current?.click();
          return;
        }
        if (key === keys.save_project || key === keys.open_project) {
          e.preventDefault();
          if (!busy && key === keys.open_project) openFile.current?.click();
          if (!busy && key === keys.save_project && project.data?.objects.length)
            projectFile.mutate(project.data);
          return;
        }
      }
      if (e.key === 'Delete' || e.key === 'Backspace') remove(selected);
      // GLCanvas3D::on_char(): + and − add and remove an instance of the selected object.
      else if (!e.ctrlKey && !e.metaKey && !e.altKey && letter === keys.add_instance && canAddInstance)
        setInstances(selected[0]!, objects[selected[0]!]!.instances.length + 1);
      else if (!e.ctrlKey && !e.metaKey && !e.altKey && letter === keys.remove_instance && canRemoveInstance)
        setInstances(selected[0]!, objects[selected[0]!]!.instances.length - 1);
      else if (e.key === 'Escape') setSelection(new Set());
      // GLGizmosManager: M, R, S and F turn the gizmos on and off.
      else if (!e.ctrlKey && !e.metaKey && !e.altKey && GIZMO_KEYS[e.key.toLowerCase()])
        toggleGizmo(GIZMO_KEYS[e.key.toLowerCase()]!);
      else if (
        'Ctrl+' + e.key.toUpperCase() === keys.clone_selected &&
        (MAC ? e.metaKey : e.ctrlKey) &&
        selected.length > 0
      ) {
        e.preventDefault();
        setCloning(selected);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [
    keys,
    GIZMO_KEYS,
    editing,
    toggleEdit,
    run,
    busy,
    project.data,
    projectFile,
    remove,
    selected,
    objects,
    canAddInstance,
    canRemoveInstance,
    setInstances,
    toggleGizmo,
    setSelection,
  ]);

  const load = (files: FileList | null) => {
    if (files && files.length > 0) importFiles.mutate({ files: Array.from(files), plate });
  };
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    load(e.dataTransfer.files);
  };
  const error =
    clipboard.mutation.error ??
    projectFile.error ??
    importFiles.error ??
    loadVolumes.error ??
    projectOp.error ??
    settingsError;

  const objectMenu = (targets: number[]): MenuEntry[] => {
    const single = targets.length === 1;
    const object = single ? objects[targets[0]!] : undefined;
    const printable = targets.every((o) => objects[o]?.instances.every((i) => i.printable));
    const autoDrop = targets.every((o) => objects[o]?.auto_drop);
    const onPlates = new Set(targets.map((o) => plateOf(objects[o]!, plate)));
    const mirror = (axis: 'x' | 'y' | 'z', label: string, help: string): MenuEntry => ({
      label,
      help,
      icon: `menu_mirror_${axis}`,
      onSelect: () => run({ op: 'object.mirror', objects: targets, axis }),
    });
    return [
      ...(single && clipboard.part
        ? [
            {
              label: t('Paste part'),
              disabled: busy || clipboard.mutation.isPending,
              onSelect: () => clipboard.run('paste', targets),
            },
          ]
        : []),
      {
        label: t('Cut'),
        shortcut: keys.cut,
        disabled: busy || clipboard.mutation.isPending,
        onSelect: () => clipboard.run('cut', targets),
      },
      {
        label: t('Copy'),
        shortcut: keys.copy,
        disabled: busy || clipboard.mutation.isPending,
        onSelect: () => clipboard.run('copy', targets),
      },
      'separator',
      // MenuFactory::create_extra_object_menu(), and multi_selection_menu() for several objects
      ...(single
        ? [
            {
              label: t('Clone'),
              shortcut: MAC ? keys.clone_selected.replace('Ctrl+', '⌘') : keys.clone_selected,
              onSelect: () => setCloning(targets),
            },
            // MenuFactory::append_menu_items_instance_manipulation()
            {
              label: t('Instances'),
              submenu: [
                {
                  label: t('Add instance'),
                  help: t('Add one more instance of the selected object'),
                  shortcut: '+',
                  disabled: !canAdd(object),
                  onSelect: () => setInstances(targets[0]!, object!.instances.length + 1),
                },
                {
                  label: t('Remove instance'),
                  help: t('Remove one instance of the selected object'),
                  shortcut: '-',
                  disabled: !canRemove(object),
                  onSelect: () => setInstances(targets[0]!, object!.instances.length - 1),
                },
                {
                  label: `${t('Set number of instances')}...`,
                  help: t('Change the number of instances of the selected object'),
                  disabled: !canAdd(object),
                  onSelect: () => setInstancesOf(targets[0]!),
                },
              ],
            },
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
      alignMenu(t, objects, targets, run),
      ...(single
        ? [
            {
              label: t('Modify'),
              submenu: [
                { label: `${t('Split')}:`, heading: true },
                {
                  label: t('To Objects'),
                  help: t('Split the selected object into multiple objects'),
                  icon: 'menu_split_objects' as const,
                  disabled: !object?.splittable,
                  onSelect: () => split(targets[0]!),
                },
                {
                  label: t('To Parts'),
                  help: t('Split the selected object into multiple parts'),
                  icon: 'menu_split_parts' as const,
                  disabled: !object?.parts_splittable,
                  onSelect: () => run({ op: 'object.split_to_parts', object: targets[0]! }),
                },
              ],
            },
            { label: t('Rename'), onSelect: () => setRenaming(targets[0]!) },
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
      'separator',
      // MenuFactory::append_menu_items_add_volume(), in the menu of one object
      ...(single
        ? [
            ...addVolumeMenu(
              t,
              (type) => setLoadInto({ object: targets[0]!, type }),
              (type, shape, name, label) => setSizing({ object: targets[0]!, type, shape, name, label }),
            ),
            'separator' as const,
          ]
        : []),
      ...changeFilament(t, { names: filaments, colors }, targets.length, false, (filament) =>
        run({ op: 'object.set_filament', objects: targets, filament }),
      ),
      // MenuFactory::append_menu_item_printable() and append_menu_item_auto_drop()
      {
        label: t('Printable'),
        shortcut: keys.toggle_printable,
        checked: printable,
        onSelect: () => run({ op: 'object.printable', objects: targets, printable: !printable }),
      },
      {
        label: t('Auto Drop'),
        help: t('Automatically drops the selected object to the build plate.'),
        checked: autoDrop,
        onSelect: () => run({ op: 'object.auto_drop', objects: targets, auto_drop: !autoDrop }),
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
        onReady={setView}
        bed={bed}
        plates={plates}
        current={plate}
        objects={objects}
        revision={project.data?.revision}
        colors={colors}
        selected={selectedSet}
        onPick={onPick}
        // GLCanvas3D: a double click on an object switches the Process panel to it, elsewhere back.
        onDoublePick={(pick) => setObjectsMode(pick.object !== undefined)}
        onContextMenu={onContextMenu}
        onPlateAction={onPlateAction}
        gizmo={shownGizmo}
        flattenFaces={flattened !== undefined ? faces.data?.faces : undefined}
        flattenObject={flattened}
        onTransform={onTransform}
      />
      {view && <ViewCube rig={view.rig} />}
      {compact && <UndoRedo />}
      {compact && view && <CameraButtons rig={view.rig} key={shownGizmo ?? editing?.name ?? 'orbit'} />}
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
      {/* GLCanvas3D::_init_main_toolbar(), in the desktop's order */}
      <div
        className="canvas-toolbar"
        data-selection={selected.length > 0 || undefined}
        onWheel={(e) => {
          if (!e.deltaX) e.currentTarget.scrollLeft += e.deltaY;
        }}
        role="toolbar"
        aria-label={t('Plate')}
      >
        <input
          hidden
          ref={openFile}
          type="file"
          accept=".3mf"
          onChange={(event) => {
            const file = event.target.files?.[0];
            event.target.value = '';
            if (file)
              projectFile.mutate(file, {
                onSuccess: () => {
                  setSelection(new Set());
                  setGizmo(undefined);
                  setEditing(undefined);
                },
              });
          }}
        />
        <Tool
          icon="menu_open"
          primary
          caption={t('Open')}
          label={t('Open Project')}
          disabled={busy || !!editing}
          onClick={() => openFile.current?.click()}
        />
        <Tool
          icon="menu_save"
          caption={t('Save')}
          label={t('Save Project')}
          disabled={busy || !objects.length || !!editing}
          onClick={() => project.data && projectFile.mutate(project.data)}
        />
        <Tool
          primary
          caption={t('Add')}
          icon={dark ? 'toolbar_open_dark' : 'toolbar_open'}
          label={t('Add')}
          disabled={busy}
          onClick={() => input.current?.click()}
        />
        <Tool
          icon={dark ? 'toolbar_add_plate_dark' : 'toolbar_add_plate'}
          label={t('Add plate')}
          disabled={busy || id === undefined || plates.length >= MAX_PLATES}
          onClick={() => run({ op: 'plate.add' }, () => setPlate(plates.length))}
        />
        <Tool
          icon={dark ? 'toolbar_orient_dark' : 'toolbar_orient'}
          caption={t('Orient')}
          label={t('Auto orient all/selected objects')}
          disabled={busy || id === undefined || objects.length === 0}
          onClick={() =>
            run(selected.length > 0 ? { op: 'object.orient', objects: selected } : { op: 'plate.orient' })
          }
        />
        <Tool
          icon={dark ? 'toolbar_arrange_dark' : 'toolbar_arrange'}
          caption={t('Arrange')}
          label={t('Arrange all objects')}
          disabled={busy || id === undefined || objects.length === 0}
          onClick={() => run({ op: 'plate.arrange' })}
        />
        <span className="canvas-tool-separator" aria-hidden="true" />
        <Tool
          icon={dark ? 'instance_add_dark' : 'instance_add'}
          caption={t('Add instance')}
          label={`${t('Add instance')} [+]`}
          disabled={busy || !canAddInstance}
          onClick={() => setInstances(selected[0]!, single!.instances.length + 1)}
        />
        <Tool
          icon={dark ? 'instance_remove_dark' : 'instance_remove'}
          caption={t('Remove instance')}
          label={`${t('Remove instance')} [-]`}
          disabled={busy || !canRemoveInstance}
          onClick={() => setInstances(selected[0]!, single!.instances.length - 1)}
        />
        <span className="canvas-tool-separator" aria-hidden="true" />
        <Tool
          icon={dark ? 'split_objects_dark' : 'split_objects'}
          label={t('Split to objects')}
          disabled={busy || !single?.splittable}
          onClick={() => split(selected[0]!)}
        />
        <Tool
          icon={dark ? 'split_parts_dark' : 'split_parts'}
          label={t('Split to parts')}
          disabled={busy || !single?.parts_splittable}
          onClick={() => run({ op: 'object.split_to_parts', object: selected[0]! })}
        />
        <span className="canvas-tool-separator" aria-hidden="true" />
        <Tool
          icon={dark ? 'tab_calibration_active' : 'calib_sf_inactive'}
          label={t('Calibration')}
          disabled={busy || id === undefined || plates.length >= MAX_PLATES}
          onClick={() => {
            projectOp.reset();
            setEditing(undefined);
            setCalibrating(true);
          }}
        />
        {GIZMOS.map((g) => (
          <Tool
            key={g.gizmo}
            caption={g.gizmo === 'flatten' ? t('Lay flat') : t(g.name)}
            icon={(dark ? `toolbar_${g.gizmo}_dark` : `toolbar_${g.gizmo}`) as IconName}
            label={`${g.gizmo === 'scale' ? tc('Verb', 'Scale') : t(g.name)} [${g.key.toUpperCase()}]`}
            pressed={shownGizmo === g.gizmo}
            disabled={!canGizmo(g.gizmo)}
            onClick={() => toggleGizmo(g.gizmo)}
          />
        ))}
        {EDIT_TOOLS.map((item) => (
          <Tool
            key={item.name}
            caption={item.tool === 'Paint' ? t(item.caption) : t(item.tool)}
            icon={(dark && item.tool !== 'Texture' ? item.icon + '_dark' : item.icon) as IconName}
            label={t(item.name)}
            pressed={editing === item}
            disabled={!canEdit}
            onClick={() => toggleEdit(item)}
          />
        ))}
        <span className="canvas-tool-separator" aria-hidden="true" />
        <Tool
          icon="delete"
          caption={t('Delete')}
          label={t('Delete the selected object')}
          disabled={busy || selected.length === 0}
          onClick={() => remove(selected)}
        />
      </div>
      {single && (shownGizmo === 'move' || shownGizmo === 'rotate' || shownGizmo === 'scale') && (
        <ManipulationPanel
          snap={compact && shownGizmo === 'rotate' ? { step: snap, change: setSnap } : undefined}
          key={`${shownGizmo}:${selected[0]!}`}
          gizmo={shownGizmo}
          object={single}
          objects={objects}
          index={selected[0]!}
          plate={plate}
          canDrop={canDrop(objects, selected)}
          canCenter={canCenter(bed, plates, objects, selected, plate)}
          busy={busy}
          run={(op) => run(op)}
          onDone={() => setGizmo(undefined)}
        />
      )}
      <input
        ref={input}
        type="file"
        accept={MODEL_FILES + ',.zip'}
        multiple
        hidden
        data-testid="model-file-input"
        onChange={(e) => {
          load(e.target.files);
          e.target.value = '';
        }}
      />
      <input
        ref={volumeInput}
        type="file"
        accept={MODEL_FILES}
        multiple
        hidden
        data-testid="volume-file-input"
        onChange={(e) => {
          if (id !== undefined && loadInto && e.target.files && e.target.files.length > 0)
            loadVolumes.mutate({ id, ...loadInto, files: Array.from(e.target.files) });
          e.target.value = '';
        }}
      />
      {menu && menu.objects.length > 0 && (
        <ContextMenu
          x={menu.x}
          y={menu.y}
          label={menu.objects.length > 0 ? (objects[menu.objects[0]!]?.name ?? '') : t('Plate')}
          entries={objectMenu(menu.objects)}
          onClose={() => setMenu(undefined)}
        />
      )}
      {instancesOf !== undefined && objects[instancesOf] && (
        <InstancesDialog
          count={objects[instancesOf].instances.length}
          onSet={(count) => setInstances(instancesOf, count)}
          onClose={() => setInstancesOf(undefined)}
        />
      )}
      {renamingPlate !== undefined && plates[renamingPlate] && (
        <RenameDialog
          plate
          name={plates[renamingPlate].name ?? ''}
          onRename={(name) => run({ op: 'plate.rename', plate: renamingPlate, name })}
          onClose={() => setRenamingPlate(undefined)}
        />
      )}
      {plateSettingsOf !== undefined && project.data && plates[plateSettingsOf] && (
        <PlateSettingsDialog
          project={project.data}
          plate={plateSettingsOf}
          onRename={(name) => run({ op: 'plate.rename', plate: plateSettingsOf, name })}
          onError={(message) => setSettingsError(new Error(message))}
          onClose={() => setPlateSettingsOf(undefined)}
        />
      )}
      {renaming !== undefined && objects[renaming] && (
        <RenameDialog
          name={objects[renaming].name}
          onRename={(name) => run({ op: 'object.rename', object: renaming, name })}
          onClose={() => setRenaming(undefined)}
        />
      )}
      {sizing && (
        <PrimitiveSizeDialog
          title={sizing.label}
          fields={primitiveSizeFields(t, sizing.shape, maxBedSize(bed))}
          onAdd={(size, saveAsDefault) => {
            if (saveAsDefault) savePrimitiveSize(sizing.shape, size);
            const { object, type, shape, name } = sizing;
            run({ op: 'volume.add_primitive', object, instance: 0, type, shape, size, name });
          }}
          onClose={() => setSizing(undefined)}
        />
      )}
      {splitting !== undefined && (
        <KeepZDialog onAnswer={(keep) => split(splitting, keep)} onClose={() => setSplitting(undefined)} />
      )}
      {editing && single && view && (
        <EditPanel
          view={view}
          active={editing}
          key={editing.name + single.id + '/' + project.data!.revision}
          revision={project.data!.revision}
          model={single}
          index={selected[0]!}
          colors={colors}
          filaments={filaments}
          busy={busy}
          error={projectOp.error?.message}
          close={() => setEditing(undefined)}
          apply={(op) => run(op, () => setEditing(undefined))}
        />
      )}
      {calibrating && (
        <CalibrationDialog
          busy={busy}
          error={projectOp.error?.message}
          close={() => setCalibrating(false)}
          apply={(op) =>
            run(op, () => {
              setCalibrating(false);
              setSelection(new Set());
              setPlate(plates.length);
            })
          }
        />
      )}
      <CloneDialog
        open={cloning !== undefined}
        onClone={(count, arrange) =>
          cloning && run({ op: 'object.clone', objects: cloning, count, arrange, plate })
        }
        onClose={() => setCloning(undefined)}
      />
      {(importFiles.isPending || loadVolumes.isPending) && (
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

/** A button of the canvas toolbar: the desktop's icon, its tooltip as its name. */
function Tool({
  icon,
  caption,
  primary,
  label,
  disabled,
  pressed,
  onClick,
}: {
  icon: IconName;
  caption?: string;
  primary?: boolean;
  label: string;
  disabled?: boolean;
  /** For a button that turns a tool on and off: whether it is on. */
  pressed?: boolean;
  onClick(): void;
}) {
  return (
    <button
      type="button"
      className="canvas-tool"
      data-primary={primary}
      title={label}
      aria-label={label}
      disabled={disabled}
      aria-pressed={pressed}
      onClick={onClick}
    >
      <Icon name={icon} size={24} />
      <span className="mobile-caption">{caption ?? label}</span>
    </button>
  );
}
