import { useCallback, useEffect, useRef, useState, type DragEvent } from 'react';

import { useArrange, useCurrentProject, useDeleteObject, useImportFiles, useProject } from '../api/projects';
import { useDarkMode } from '../app/theme';
import { useT } from '../i18n/store';
import { Icon } from '../ui/Icon';
import { PlateList } from './PlateList';
import { PlateView } from './PlateView';
import type { Bed } from './sceneView';

// What the desktop's "Add" dialog offers (Plater::priv::load_files and its file filters).
const MODEL_FILES = '.3mf,.stl,.obj,.step,.stp,.amf,.drc,.ply,.svg';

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
  const arrange = useArrange();
  const deleteObject = useDeleteObject();
  const [selected, setSelected] = useState<number>();
  const [dragging, setDragging] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  // The desktop's canvas toolbar has its own icons for the dark theme (GLCanvas3D::_init_main_toolbar).
  const dark = useDarkMode();

  const objects = project.data?.objects ?? [];
  const plates = project.data?.plates ?? [{ index: 0, offset: [0, 0] }];
  const busy = importFiles.isPending || arrange.isPending || deleteObject.isPending;
  const current = selected !== undefined && selected < objects.length ? selected : undefined;

  const remove = useCallback(() => {
    if (id === undefined || current === undefined) return;
    deleteObject.mutate({ id, index: current }, { onSuccess: () => setSelected(undefined) });
  }, [id, current, deleteObject]);

  // Delete removes the selected object, as on the desktop, unless a field has the focus.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target?.closest('input, select, textarea, [contenteditable]')) return;
      if (e.key === 'Delete' || e.key === 'Backspace') remove();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [remove]);

  const load = (files: FileList | null) => {
    if (files && files.length > 0) importFiles.mutate(Array.from(files));
  };
  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    setDragging(false);
    load(e.dataTransfer.files);
  };
  const error = importFiles.error ?? arrange.error ?? deleteObject.error;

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
        selected={current}
        onSelect={setSelected}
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
          onClick={() => id !== undefined && arrange.mutate(id)}
        >
          <Icon name={dark ? 'toolbar_arrange_dark' : 'toolbar_arrange'} size={24} />
        </button>
        <button
          type="button"
          className="canvas-tool"
          title={t('Delete the selected object')}
          aria-label={t('Delete the selected object')}
          disabled={busy || current === undefined}
          onClick={remove}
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
