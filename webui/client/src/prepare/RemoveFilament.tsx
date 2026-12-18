import { useEffect, useRef } from 'react';
import { useT } from '../i18n/store';
import { WindowTitle } from '../ui/WindowTitle';
import type { Filaments } from './filamentMenu';

export function RemoveFilament({
  names,
  colors,
  busy,
  error,
  onRemove,
  onClose,
}: Filaments & {
  busy: boolean;
  error: Error | null;
  onRemove: (replacement: number) => void;
  onClose: () => void;
}) {
  const { t } = useT();
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => dialog.current?.showModal(), []);
  const title = t('Remove filament %d', names.length);
  return (
    <dialog
      ref={dialog}
      className="printer-dialog remove-filament"
      aria-label={title}
      onClose={onClose}
      onCancel={(e) => {
        if (busy) e.preventDefault();
      }}
    >
      <WindowTitle title={title} busy={busy} />
      <form
        className="assignment-body"
        onSubmit={(e) => {
          e.preventDefault();
          onRemove(Number(new FormData(e.currentTarget).get('replacement')));
        }}
      >
        <strong className="assignment-line">
          <span className="filament-swatch" style={{ background: colors.at(-1) }}>
            {names.length}
          </span>
          {names.at(-1)}
        </strong>
        <span>
          {t('This filament is in use. Choose a replacement for all plates, including painted areas.')}
        </span>
        {names.slice(0, -1).map((name, i) => (
          <label key={i} className="assignment-line">
            <input
              type="radio"
              name="replacement"
              value={i + 1}
              required
              disabled={busy}
              defaultChecked={names.length === 2}
            />
            <span className="filament-swatch" style={{ background: colors[i] }}>
              {i + 1}
            </span>
            {name}
          </label>
        ))}
        {error && <span role="alert">{error.message}</span>}
        <footer className="preset-dialog-buttons">
          <button type="button" className="preset-dialog-button" disabled={busy} onClick={onClose}>
            {t('Cancel')}
          </button>
          <button className="preset-dialog-button preset-dialog-primary" disabled={busy}>
            {t('Remove')}
          </button>
        </footer>
      </form>
    </dialog>
  );
}
