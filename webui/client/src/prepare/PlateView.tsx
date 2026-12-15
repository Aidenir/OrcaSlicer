import { useEffect, useRef, useState } from 'react';

import type { ModelObject, Project } from '../api/projects';
import { useDarkMode } from '../app/theme';
import { useT } from '../i18n/store';
import { SceneView, type Bed, type Pick, type PlateAction } from './sceneView';

interface PlateViewProps {
  bed: Bed;
  plates: Project['plates'];
  /** The plate the user works on, from 0. */
  current: number;
  objects: readonly ModelObject[];
  /** The filaments' colours, by slot. */
  colors: readonly string[];
  /** The selected objects' indices. */
  selected: ReadonlySet<number>;
  onPick(pick: Pick): void;
  /** A right click or a long press, at (x, y) in the page. */
  onContextMenu(pick: Pick, x: number, y: number): void;
  /** A click of one of the buttons beside a plate. */
  onPlateAction(plate: number, action: PlateAction): void;
}

// PartPlate::render_icons(): the buttons' tooltips
const PLATE_TIPS: Record<PlateAction, string> = {
  delete: 'Remove current plate (if not last one)',
  orient: 'Auto orient objects on current plate',
  arrange: 'Arrange objects on current plate',
};

/** The plates and objects in 3D (sceneView.ts). */
export function PlateView({
  bed,
  plates,
  current,
  objects,
  colors,
  selected,
  onPick,
  onContextMenu,
  onPlateAction,
}: PlateViewProps) {
  const [hovered, setHovered] = useState<PlateAction>();
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<SceneView | null>(null);
  const dark = useDarkMode();
  const { t } = useT();

  useEffect(() => {
    const v = new SceneView(host.current!);
    view.current = v;
    // For end-to-end tests and screenshots: the canvas as an image.
    (host.current as HTMLDivElement & { snapshot?: () => string }).snapshot = () => v.snapshot();
    return () => {
      v.dispose();
      view.current = null;
    };
  }, []);

  useEffect(() => {
    // The desktop names a plate "Untitled" until the user names it.
    view.current?.setPlates(bed, plates, current, t('Untitled'), dark);
  }, [bed, plates, current, dark, t]);

  useEffect(() => {
    view.current?.setObjects(objects, colors, selected);
  }, [objects, colors, selected]);

  useEffect(() => {
    if (!view.current) return;
    view.current.onPick = onPick;
    view.current.onContextMenu = onContextMenu;
    view.current.onPlateAction = onPlateAction;
    view.current.onPlateHover = (h) => setHovered(h?.action);
  }, [onPick, onContextMenu, onPlateAction]);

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
      title={hovered ? t(PLATE_TIPS[hovered]) : undefined}
    />
  );
}
