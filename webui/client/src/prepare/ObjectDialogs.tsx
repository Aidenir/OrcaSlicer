import { useEffect, useId, useRef, useState, type ReactNode } from 'react';

import { useT } from '../i18n/store';

// Plater::set_number_of_copies(): GetNumberFromUser takes 0 to 1000.
const MAX_INSTANCES = 1000;
// Plater::has_illegal_filename_characters()
const ILLEGAL = /[<>:/\\|?*"]/;

/**
 * A modal dialog with the desktop's header and OK / Cancel buttons, open while it is mounted: its
 * fields start from the values it is mounted with.
 */
function Dialog({
  title,
  valid = true,
  ok,
  cancel,
  onOk,
  onCancel,
  onClose,
  children,
}: {
  title: string;
  valid?: boolean;
  ok?: string;
  cancel?: string;
  onOk(): void;
  /** The second button; without it, the button only closes the dialog. */
  onCancel?: () => void;
  onClose(): void;
  children: ReactNode;
}) {
  const { t } = useT();
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);
  return (
    <dialog ref={ref} className="clone-dialog" aria-label={title} onClose={onClose}>
      <form
        method="dialog"
        onSubmit={(e) => {
          e.preventDefault();
          if (!valid) return;
          onOk();
          onClose();
        }}
      >
        <header className="dialog-header">
          <h2>{title}</h2>
        </header>
        {children}
        <footer className="dialog-buttons">
          <button type="submit" className="dialog-button dialog-button-ok" disabled={!valid}>
            {ok ?? t('OK')}
          </button>
          <button
            type="button"
            className="dialog-button"
            onClick={() => {
              onCancel?.();
              onClose();
            }}
          >
            {cancel ?? t('Cancel')}
          </button>
        </footer>
      </form>
    </dialog>
  );
}

/** Instances > Set number of instances (Plater::set_number_of_copies()). */
export function InstancesDialog({
  count,
  onSet,
  onClose,
}: {
  /** The object's number of instances now. */
  count: number;
  onSet(count: number): void;
  onClose(): void;
}) {
  const { t } = useT();
  const [value, setValue] = useState(String(count));
  const id = useId();
  const n = Math.round(Number(value));
  const valid = value.trim() !== '' && Number.isFinite(n) && n >= 0 && n <= MAX_INSTANCES;
  return (
    <Dialog title={t('Copies of the selected object')} valid={valid} onOk={() => onSet(n)} onClose={onClose}>
      <div className="clone-dialog-body">
        <label htmlFor={id}>{t('Number of copies:')}</label>
        <input
          id={id}
          type="number"
          min={0}
          max={MAX_INSTANCES}
          step={1}
          value={value}
          autoFocus
          onChange={(e) => setValue(e.target.value)}
        />
      </div>
    </Dialog>
  );
}

/** Rename, which the desktop does in the object list's cell. */
export function RenameDialog({
  name,
  onRename,
  onClose,
}: {
  /** The object's name now. */
  name: string;
  onRename(name: string): void;
  onClose(): void;
}) {
  const { t } = useT();
  const [value, setValue] = useState(name);
  const id = useId();
  const illegal = ILLEGAL.test(value);
  return (
    <Dialog
      title={t('Rename')}
      valid={value.trim() !== '' && !illegal}
      onOk={() => onRename(value.trim())}
      onClose={onClose}
    >
      <div className="clone-dialog-body rename-dialog-body">
        <label htmlFor={id}>{t('Name')}</label>
        <input
          id={id}
          type="text"
          value={value}
          autoFocus
          aria-invalid={illegal || undefined}
          onChange={(e) => setValue(e.target.value)}
        />
        {illegal && (
          <p className="rename-dialog-error" role="alert">
            {t('Invalid name, the following characters are not allowed:')} {'<>:/\\|?*"'}
          </p>
        )}
      </div>
    </Dialog>
  );
}

/**
 * Split to objects' question when a piece floats (Plater::priv::split_object()): Yes keeps the pieces'
 * height and turns Auto Drop off for them, No lets them drop. Escape splits nothing.
 */
export function KeepZDialog({ onAnswer, onClose }: { onAnswer(keep: boolean): void; onClose(): void }) {
  const { t } = useT();
  return (
    <Dialog
      title={t('Object with floating parts was detected')}
      ok={t('Yes')}
      cancel={t('No')}
      onOk={() => onAnswer(true)}
      onCancel={() => onAnswer(false)}
      onClose={onClose}
    >
      <p className="question-dialog-text">{t('Disable Auto-Drop to preserve Z positioning?\n').trim()}</p>
    </Dialog>
  );
}
