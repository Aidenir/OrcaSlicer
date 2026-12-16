import { useEffect, useRef, useState } from 'react';

import type { FlattenFace, ModelObject, Project } from '../api/projects';
import { useDarkMode } from '../app/theme';
import { useT } from '../i18n/store';
import {
  SceneView,
  type Bed,
  type Gizmo,
  type InstanceMatrix,
  type Pick,
  type PlateAction,
} from './sceneView';

interface PlateViewProps {
  onReady(view: SceneView): void;
  bed: Bed;
  plates: Project['plates'];
  /** The plate the user works on, from 0. */
  current: number;
  objects: readonly ModelObject[];
  revision?: number;
  /** The filaments' colours, by slot. */
  colors: readonly string[];
  /** The selected objects' indices. */
  selected: ReadonlySet<number>;
  onPick(pick: Pick): void;
  onDoublePick(pick: Pick): void;
  /** A right click or a long press, at (x, y) in the page. */
  onContextMenu(pick: Pick, x: number, y: number): void;
  /** A click of one of the buttons beside a plate. */
  onPlateAction(plate: number, action: PlateAction): void;
  /** The gizmo shown on the selection, if any. */
  gizmo?: Gizmo;
  /** The faces Lay on face offers for `flattenObject`, once known. */
  flattenFaces?: readonly FlattenFace[];
  flattenObject?: number;
  /**
   * The end of a gizmo's drag, with the instances' new matrices. Returns whether the server took
   * them; if not, the instances go back.
   */
  onTransform(kind: Gizmo, instances: InstanceMatrix[]): Promise<boolean>;
}

// PartPlate::render_icons(): the buttons' tooltips
const PLATE_TIPS: Record<PlateAction, string> = {
  delete: 'Remove current plate (if not last one)',
  orient: 'Auto orient objects on current plate',
  arrange: 'Arrange objects on current plate',
  rename: 'Edit current plate name',
  lock: 'Lock current plate',
  settings: 'Customize current plate',
  move_to_front: 'Move plate to the front',
};

/** The plates and objects in 3D (sceneView.ts). */
export function PlateView({
  onReady,
  bed,
  plates,
  current,
  objects,
  revision,
  colors,
  selected,
  onPick,
  onDoublePick,
  onContextMenu,
  onPlateAction,
  gizmo,
  flattenFaces,
  flattenObject,
  onTransform,
}: PlateViewProps) {
  const [hovered, setHovered] = useState<{ plate: number; action: PlateAction }>();
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<SceneView | null>(null);
  const dark = useDarkMode();
  const { t } = useT();

  useEffect(() => {
    const v = new SceneView(host.current!);
    view.current = v;
    onReady(v);
    // For end-to-end tests and screenshots: the canvas as an image.
    const el = host.current as HTMLDivElement & {
      snapshot?: () => string;
      gizmoAt?: () => [number, number] | undefined;
      plateNameAt?: () => [number, number] | undefined;
      rotateGrabber?: (axis: 0 | 1 | 2) => [number, number] | undefined;
      plateButtonAt?: (plate: number, action: PlateAction) => [number, number] | undefined;
    };
    el.snapshot = () => v.snapshot();
    el.gizmoAt = () => v.gizmoAt();
    el.plateNameAt = () => v.plateNameAt();
    el.rotateGrabber = (axis) => v.rotateGrabber(axis);
    el.plateButtonAt = (plate, action) => v.plateButtonAt(plate, action);
    return () => {
      v.dispose();
      view.current = null;
    };
  }, [onReady]);

  useEffect(() => {
    // The desktop names a plate "Untitled" until the user names it.
    view.current?.setPlates(bed, plates, current, t('Untitled'), dark);
  }, [bed, plates, current, dark, t]);

  useEffect(() => {
    // A server revision can clamp a move back to the same (structurally shared) objects.
    view.current?.setObjects(objects, colors, selected, revision);
  }, [objects, colors, selected, revision]);

  useEffect(() => {
    if (!view.current) return;
    view.current.onPick = onPick;
    view.current.onDoublePick = onDoublePick;
    view.current.onContextMenu = onContextMenu;
    view.current.onPlateAction = onPlateAction;
    view.current.onPlateHover = setHovered;
    view.current.onTransform = (kind, instances) => {
      const v = view.current;
      void onTransform(kind, instances).then((ok) => {
        if (!ok) v?.cancelPreview();
      });
    };
  }, [onPick, onDoublePick, onContextMenu, onPlateAction, onTransform]);

  useEffect(() => {
    view.current?.setGizmo(gizmo);
  }, [gizmo]);

  useEffect(() => {
    view.current?.setFlattenFaces(flattenObject, flattenFaces);
  }, [flattenObject, flattenFaces]);

  const xs = bed.area.map((p) => p[0]!);
  const ys = bed.area.map((p) => p[1]!);
  const size = `${Math.round(Math.max(...xs) - Math.min(...xs))} × ${Math.round(Math.max(...ys) - Math.min(...ys))} × ${Math.round(bed.height)} mm`;
  return (
    <div
      ref={host}
      className="plate-view"
      role="img"
      aria-label={`${t('Plate')} ${current + 1}: ${size}`}
      data-objects={objects.length}
      data-selected={[...selected].join(',')}
      data-gizmo={gizmo ?? ''}
      title={
        hovered
          ? t(
              hovered.action === 'lock' && plates[hovered.plate]?.locked
                ? 'Unlock current plate'
                : PLATE_TIPS[hovered.action],
            )
          : undefined
      }
    />
  );
}
