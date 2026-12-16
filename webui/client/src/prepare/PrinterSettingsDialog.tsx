import { BedAssets } from './BedAssets';
import { WindowTitle } from '../ui/WindowTitle';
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
  type = 'printer',
  onClose,
}: {
  open: boolean;
  type?: 'printer' | 'filament';
  printer: EditedPresets | undefined;
  onClose: () => void;
}) {
  const { t } = useT();
  const title = type === 'printer' ? t('Printer settings') : t('Filament settings');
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
      aria-label={title}
      // Not when a dialog opened over this one closes: React passes its close event on to this one.
      onClose={(e) => e.target === e.currentTarget && onClose()}
    >
      <WindowTitle title={title} />
      <div className="dialog-header">
        <span className="settings-dialog-preset" title={printer?.selected}>
          {printer?.selected}
          {printer?.dirty && '*'}
        </span>
        {printer && <PresetActions type={type} state={printer} />}
        <ModeSwitch value={mode} onChange={setMode} />
      </div>
      {open && type === 'printer' && <BedAssets />}
      <div className="settings-dialog-body">
        {open && <SettingsTabs type={type} mode={mode} label={title} />}
      </div>
    </dialog>
  );
}
