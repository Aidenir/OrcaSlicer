import { useEffect, useId, useRef, useState } from 'react';

import { useT } from '../i18n/store';

// CloneDialog's SpinInput takes 1 to 1000 copies.
const MAX_COPIES = 1000;

/**
 * The desktop's Clone dialog (CloneDialog.cpp): how many copies of the selected objects to make, and
 * whether to arrange their plate afterwards ("Auto arrange plate after cloning", on by default).
 */
export function CloneDialog({
  open,
  onClone,
  onClose,
}: {
  open: boolean;
  onClone: (count: number, arrange: boolean) => void;
  onClose: () => void;
}) {
  const { t } = useT();
  const ref = useRef<HTMLDialogElement>(null);
  const [count, setCount] = useState('1');
  const [arrange, setArrange] = useState(true);
  const countId = useId();
  const arrangeId = useId();

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      setCount('1');
      dialog.showModal();
    }
    if (!open && dialog.open) dialog.close();
  }, [open]);

  const copies = Math.round(Number(count));
  const valid = Number.isFinite(copies) && copies >= 1 && copies <= MAX_COPIES;

  return (
    <dialog ref={ref} className="clone-dialog" aria-label={t('Clone')} onClose={onClose}>
      <form
        method="dialog"
        onSubmit={(e) => {
          e.preventDefault();
          if (!valid) return;
          onClone(copies, arrange);
          onClose();
        }}
      >
        <header className="dialog-header">
          <h2>{t('Clone')}</h2>
        </header>
        <div className="clone-dialog-body">
          <label htmlFor={countId}>{t('Number of copies:')}</label>
          <input
            id={countId}
            type="number"
            min={1}
            max={MAX_COPIES}
            step={1}
            value={count}
            autoFocus
            onChange={(e) => setCount(e.target.value)}
          />
          <label htmlFor={arrangeId}>{`${t('Auto arrange plate after cloning')}:`}</label>
          <input
            id={arrangeId}
            type="checkbox"
            checked={arrange}
            onChange={(e) => setArrange(e.target.checked)}
          />
        </div>
        <footer className="dialog-buttons">
          <button type="submit" className="dialog-button dialog-button-ok" disabled={!valid}>
            {t('OK')}
          </button>
          <button type="button" className="dialog-button" onClick={onClose}>
            {t('Cancel')}
          </button>
        </footer>
      </form>
    </dialog>
  );
}
