import { useEffect, useRef, useState } from 'react';

import type { Project } from '../api/projects';
import { useDarkMode } from '../app/theme';
import { useT } from '../i18n/store';
import type { Bed } from '../scene/plates';
import { ToolpathView } from './toolpathView';
import { loadVGCode } from './vgcodeModule';

interface ToolpathCanvasProps {
  bed: Bed;
  plates: Project['plates'];
  /** The plate shown, from 0. */
  current: number;
  /** The plate's toolpaths (binary.md), or undefined while it has none. */
  toolpaths: Uint8Array | undefined;
  complete: boolean;
  onFailure?(): void;
  /** The view, once it is ready and each time new toolpaths are loaded into it. */
  onView(view: ToolpathView | undefined): void;
}

/** The Preview tab's canvas (toolpathView.ts). */
export function ToolpathCanvas({
  bed,
  plates,
  current,
  toolpaths,
  complete,
  onView,
  onFailure,
}: ToolpathCanvasProps) {
  const host = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<ToolpathView>();
  const [error, setError] = useState<string>();
  const [vertices, setVertices] = useState(0);
  useEffect(() => {
    const element = host.current!;
    const lost = () => onFailure?.();
    element.addEventListener('webglcontextlost', lost, true);
    return () => element.removeEventListener('webglcontextlost', lost, true);
  }, [onFailure]);
  useEffect(() => {
    if (error && toolpaths) onFailure?.();
  }, [error, toolpaths, onFailure]);
  const dark = useDarkMode();
  const { t } = useT();

  useEffect(() => {
    let disposed = false;
    let created: ToolpathView | undefined;
    loadVGCode()
      .then((module) => {
        if (disposed) return;
        created = new ToolpathView(host.current!, module);
        // For end-to-end tests and screenshots: the canvas as an image, and a count of frames drawn.
        const el = host.current as HTMLDivElement & { snapshot?: () => string; frames?: number };
        el.snapshot = () => created!.snapshot();
        el.frames = 0;
        created.onFrame = () => (el.frames = (el.frames ?? 0) + 1);
        created.onLoad = (count, failure) => {
          setVertices(count);
          setError(failure);
        };
        setView(created);
      })
      .catch((e: unknown) => setError(e instanceof Error ? e.message : String(e)));
    return () => {
      disposed = true;
      created?.dispose();
      setView(undefined);
    };
  }, []);

  useEffect(() => {
    view?.setPlates(bed, plates, current, t('Untitled'), dark);
  }, [view, bed, plates, current, dark, t]);

  useEffect(() => {
    if (!view) return;
    view.load(toolpaths);
    onView(complete ? view : undefined);
  }, [view, toolpaths, complete, onView]);

  useEffect(() => () => onView(undefined), [onView]);

  return (
    <div
      ref={host}
      className="plate-view toolpath-view"
      role="img"
      aria-label={`${t('Plate')} ${current + 1}`}
      data-ready={view ? 'true' : undefined}
      data-vertices={vertices}
    >
      {error && (
        <div className="canvas-notice canvas-error" role="alert">
          {error}
        </div>
      )}
    </div>
  );
}
