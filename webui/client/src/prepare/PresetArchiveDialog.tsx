import { WindowTitle } from '../ui/WindowTitle';
import { ProfileExport } from './ProfileExport';
import { useEffect, useRef, useState } from 'react';
import { usePresetArchive } from '../api/presets';
import { useT } from '../i18n/store';

export function PresetArchiveDialog({
  onClose,
  exporting = false,
}: {
  onClose: () => void;
  exporting?: boolean;
}) {
  const { t } = useT();
  const [picker, setPicker] = useState(exporting);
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
      <WindowTitle title={t('User presets')} />
      <div className="printer-dialog-body" aria-busy={archive.isPending}>
        <div className="profile-tabs">
          <button
            type="button"
            className="preset-dialog-button"
            aria-pressed={!picker}
            onClick={() => setPicker(false)}
          >
            {t('Import')}
          </button>
          <button
            type="button"
            className="preset-dialog-button"
            aria-pressed={picker}
            onClick={() => setPicker(true)}
          >
            {t('Export printer and filament profiles')}
          </button>
        </div>
        {picker ? (
          <ProfileExport />
        ) : (
          <>
            <p>
              {t(
                'Import user presets from JSON files or ZIP archives. You can also import OrcaSlicer bundles (.orca_printer, .orca_filament, .orca_bundle) and Bambu Studio bundles (.bbscfg, .bbsflmt). Existing presets will be kept.',
              )}
            </p>
            <input
              hidden
              ref={input}
              type="file"
              multiple
              accept=".json,.zip,.orca_printer,.orca_filament,.orca_bundle,.bbscfg,.bbsflmt"
              onChange={(event) => {
                const files = Array.from(event.target.files ?? []);
                if (files.length) archive.mutate(files);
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
          </>
        )}
      </div>
    </dialog>
  );
}
