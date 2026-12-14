import { useEffect, useRef, useState } from 'react';

import { useT } from '../i18n/store';
import { SettingsTabs } from '../settings/SettingsTabs';
import { ModeSwitch, type Mode } from '../ui/Switches';
import { PresetActions, type EditedPresets } from './PresetActions';

/**
 * The printer's settings, as the desktop's printer settings tab shows them, with its save, reset and
 * delete buttons; the card's edit button opens it.
 */
export function PrinterSettingsDialog({
  open,
  printer,
  onClose,
}: {
  open: boolean;
  printer: EditedPresets | undefined;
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
    <dialog
      ref={ref}
      className="settings-dialog"
      aria-label={t('Printer settings')}
      // Not when a dialog opened over this one closes: React passes its close event on to this one.
      onClose={(e) => e.target === e.currentTarget && onClose()}
    >
      <header className="dialog-header">
        <h2>{t('Printer settings')}</h2>
        <span className="settings-dialog-preset" title={printer?.selected}>
          {printer?.selected}
          {printer?.dirty && '*'}
        </span>
        {printer && <PresetActions type="printer" state={printer} />}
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
