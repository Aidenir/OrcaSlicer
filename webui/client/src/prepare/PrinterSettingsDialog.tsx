import { useEffect, useRef, useState } from 'react';

import { useT } from '../i18n/store';
import { SettingsTabs } from '../settings/SettingsTabs';
import { ModeSwitch, type Mode } from '../ui/Switches';

/** The printer's settings, as the desktop's printer settings tab shows them; the card's edit button opens it. */
export function PrinterSettingsDialog({
  open,
  preset,
  onClose,
}: {
  open: boolean;
  preset: string;
  onClose: () => void;
}) {
  const { t } = useT();
  const ref = useRef<HTMLDialogElement>(null);
  const [mode, setMode] = useState<Mode>('advanced');

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);

  return (
    <dialog ref={ref} className="settings-dialog" aria-label={t('Printer settings')} onClose={onClose}>
      <header className="dialog-header">
        <h2>{t('Printer settings')}</h2>
        <span className="settings-dialog-preset" title={preset}>
          {preset}
        </span>
        <ModeSwitch value={mode} onChange={setMode} />
        <button type="button" className="dialog-close" onClick={onClose}>
          {t('Close')}
        </button>
      </header>
      <div className="settings-dialog-body">
        {open && <SettingsTabs type="printer" mode={mode} label={t('Printer settings')} />}
      </div>
    </dialog>
  );
}
