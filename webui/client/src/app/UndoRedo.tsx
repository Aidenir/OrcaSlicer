import { useShortcuts } from './preferences';
import { useEffect } from 'react';

import { useCurrentProject, useProject, useUndoRedo } from '../api/projects';
import { useT } from '../i18n/store';
import { Icon } from '../ui/Icon';

const MAC = /Mac|iPhone|iPad/.test(navigator.userAgent);

/**
 * The title bar's Undo and Redo (BBLTopbar), and their keys: Ctrl+Z undoes, Ctrl+Y or Ctrl+Shift+Z
 * redoes (Cmd on a Mac), unless a field has the focus, where they edit its text.
 */
export function UndoRedo() {
  const keys = useShortcuts();
  const { t } = useT();
  const id = useCurrentProject((s) => s.id);
  const project = useProject();
  const step = useUndoRedo();
  const canUndo = id !== undefined && !step.isPending && project.data?.undo != null;
  const canRedo = id !== undefined && !step.isPending && project.data?.redo != null;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(MAC ? e.metaKey : e.ctrlKey) || e.altKey) return;
      const target = e.target as HTMLElement | null;
      if (target?.closest('input, select, textarea, [contenteditable], dialog')) return;
      const key = 'Ctrl+' + e.key.toUpperCase();
      const redo = key === keys.redo || (key === keys.undo && e.shiftKey);
      if (key !== keys.undo && key !== keys.redo) return;
      e.preventDefault();
      if (redo ? canRedo : canUndo) step.mutate({ id: id!, redo });
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [keys, id, canUndo, canRedo, step]);

  const button = (redo: boolean, enabled: boolean) => {
    const label = redo ? t('Redo') : t('Undo');
    const name = redo ? project.data?.redo : project.data?.undo;
    return (
      <button
        type="button"
        className="topbar-icon-button"
        aria-label={label}
        title={name ? `${label}: ${name}` : label}
        disabled={!enabled}
        onClick={() => step.mutate({ id: id!, redo })}
      >
        <Icon
          name={
            redo
              ? enabled
                ? 'topbar_redo'
                : 'topbar_redo_inactive'
              : enabled
                ? 'topbar_undo'
                : 'topbar_undo_inactive'
          }
          size={20}
        />
      </button>
    );
  };

  return (
    <span className="topbar-undo-redo">
      {button(false, canUndo)}
      {button(true, canRedo)}
    </span>
  );
}
