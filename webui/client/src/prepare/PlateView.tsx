import { useEffect, useRef } from 'react';

import type { ModelObject, Project } from '../api/projects';
import { useDarkMode } from '../app/theme';
import { useT } from '../i18n/store';
import { SceneView, type Bed } from './sceneView';

interface PlateViewProps {
  bed: Bed;
  plates: Project['plates'];
  /** The plate the user works on, from 0. */
  current: number;
  objects: readonly ModelObject[];
  /** The filaments' colours, by slot. */
  colors: readonly string[];
  selected: number | undefined;
  onSelect(object: number | undefined): void;
}

/** The plates and objects in 3D (sceneView.ts). */
export function PlateView({ bed, plates, current, objects, colors, selected, onSelect }: PlateViewProps) {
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
    if (view.current) view.current.onPick = onSelect;
  }, [onSelect]);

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
    />
  );
}
