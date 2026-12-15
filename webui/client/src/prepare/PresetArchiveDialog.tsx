import { useEffect, useRef } from 'react';
import { usePresetArchive } from '../api/presets';
import { useT } from '../i18n/store';

export function PresetArchiveDialog({ onClose }: { onClose: () => void }) {
  const { t } = useT();
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const archive = usePresetArchive();
  useEffect(() => dialog.current?.showModal(), []);
  return (
    <dialog
      ref={dialog}
      className="printer-dialog preset-transfer"
      aria-label={t('User presets')}
      onClose={onClose}
    >
      <header className="dialog-header">
        <h2>{t('User presets')}</h2>
        <button type="button" className="dialog-close" onClick={onClose}>
          {t('Close')}
        </button>
      </header>
      <div className="printer-dialog-body" aria-busy={archive.isPending}>
        <p>{t('Import user presets from a JSON file or ZIP archive. Existing presets will be kept.')}</p>
        <input
          hidden
          ref={input}
          type="file"
          accept=".json,.zip,.orca_printer,.orca_filament,.orca_bundle"
          onChange={(event) => {
            const file = event.target.files?.[0];
            if (file) archive.mutate(file);
            event.target.value = '';
          }}
        />
        <button
          className="dialog-close"
          type="button"
          disabled={archive.isPending}
          onClick={() => input.current?.click()}
        >
          {t('Import presets')}
        </button>
        <p>{t('Download saved printer, filament and process presets as a ZIP archive.')}</p>
        <button
          className="dialog-close"
          type="button"
          disabled={archive.isPending}
          onClick={() => archive.mutate(undefined)}
        >
          {t('Export presets')}
        </button>
        {archive.error && (
          <p className="dialog-error" role="alert">
            {archive.error.message}
          </p>
        )}
        {archive.data && (
          <p role="status">
            {t('Imported %s, skipped %s', String(archive.data.imported), String(archive.data.skipped))}
          </p>
        )}
      </div>
    </dialog>
  );
}
