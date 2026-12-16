import { WindowTitle } from '../ui/WindowTitle';
import { useEffect, useRef, useState } from 'react';
import {
  usePrinterCatalog,
  useSelectPreset,
  useSetInstalledVariants,
  type PresetState,
} from '../api/presets';
import { useT } from '../i18n/store';

export function SetupWizard({ state, onClose }: { state: PresetState; onClose: () => void }) {
  const { t } = useT();
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => dialog.current?.showModal(), []);
  const catalog = usePrinterCatalog(true);
  const install = useSetInstalledVariants();
  const select = useSelectPreset();
  const [search, setSearch] = useState('');
  const [choice, setChoice] = useState('');
  const [configured, setConfigured] = useState(false);
  const busy = install.isPending || select.isPending;
  const dirty = state.printer.dirty || state.filament.dirty || state.print.dirty;
  const needle = search.toLowerCase().trim();
  const models = (catalog.data?.vendors ?? []).flatMap((vendor) =>
    vendor.models
      .filter((m) => m.variants.length && (vendor.name + ' ' + m.name).toLowerCase().includes(needle))
      .map((model) => ({ vendor, model })),
  );
  const picked = models.find(({ vendor, model }) => JSON.stringify([vendor.id, model.id]) === choice);
  const error = catalog.error ?? install.error ?? select.error;

  return (
    <dialog
      ref={dialog}
      className="printer-dialog setup-wizard"
      aria-label={t('Setup wizard')}
      onCancel={(event) => {
        if (busy) event.preventDefault();
      }}
      onClose={onClose}
    >
      <WindowTitle title={t('Setup wizard')} busy={busy} footerClose />
      <div className="dialog-header">
        <span>{configured ? '2 / 2' : '1 / 2'}</span>
      </div>
      <div className="printer-dialog-body" aria-busy={busy}>
        {dirty && (
          <p role="alert" className="dialog-error">
            {t('Save or discard preset changes before changing installed printers.')}
          </p>
        )}
        {error && (
          <p role="alert" className="dialog-error">
            {error.message}
          </p>
        )}
        {!configured ? (
          <>
            <h3>{t('Select a printer')}</h3>
            <input
              type="search"
              className="dialog-search"
              value={search}
              disabled={busy}
              placeholder={t('Search')}
              aria-label={t('Search')}
              onChange={(e) => {
                setSearch(e.target.value);
                setChoice('');
              }}
            />
            {catalog.isPending ? (
              <p>{t('Loading')}…</p>
            ) : (
              <select
                size={7}
                disabled={busy}
                aria-label={t('Printer')}
                value={choice}
                onChange={(e) => setChoice(e.target.value)}
              >
                {models.map(({ vendor, model }) => {
                  const key = JSON.stringify([vendor.id, model.id]);
                  return (
                    <option key={key} value={key}>
                      {vendor.name} · {model.name}
                    </option>
                  );
                })}
              </select>
            )}
            {!catalog.isPending && !models.length && <p>{t('No results')}</p>}
            {picked && (
              <>
                <h3>{t('Nozzle diameter')}</h3>
                <p>
                  {t(
                    'Select a nozzle to install and use this printer. Other installed nozzles will be kept.',
                  )}
                </p>
                <div className="setup-nozzles">
                  {picked.model.variants.map((variant) => (
                    <button
                      type="button"
                      className="preset-dialog-button"
                      disabled={busy || dirty}
                      key={variant}
                      onClick={() => {
                        const { vendor, model } = picked;
                        install.mutate(
                          {
                            vendor: vendor.id,
                            model: model.id,
                            installed: [variant, ...model.installed.filter((v) => v !== variant)],
                          },
                          { onSuccess: () => setConfigured(true) },
                        );
                      }}
                    >
                      {variant} mm
                    </button>
                  ))}
                </div>
              </>
            )}
          </>
        ) : (
          <>
            <h3>{state.printer.selected}</h3>
            <p>{t('Choose compatible presets. Changes are applied immediately.')}</p>
            <label>
              {t('Process')}
              <select
                value={state.print.selected}
                disabled={busy || dirty}
                onChange={(e) => select.mutate({ type: 'print', name: e.target.value })}
              >
                {state.print.presets.map((p) => (
                  <option value={p.name} key={p.name}>
                    {p.label}
                  </option>
                ))}
              </select>
            </label>
            {state.filament.selected.map((name, slot) => (
              <label key={slot}>
                {t('Filament')} {slot + 1}
                <select
                  value={name}
                  disabled={busy || dirty}
                  onChange={(e) => select.mutate({ type: 'filament', slot, name: e.target.value })}
                >
                  {state.filament.presets.map((p) => (
                    <option value={p.name} key={p.name}>
                      {p.label}
                    </option>
                  ))}
                </select>
              </label>
            ))}
          </>
        )}
      </div>
      <footer className="preset-dialog-buttons">
        {configured && (
          <button
            className="preset-dialog-button"
            type="button"
            disabled={busy}
            onClick={() => {
              select.reset();
              setConfigured(false);
            }}
          >
            {t('Back')}
          </button>
        )}
        <button
          type="button"
          className={'preset-dialog-button' + (configured ? ' preset-dialog-primary' : '')}
          onClick={onClose}
          disabled={busy}
        >
          {configured ? t('Finish') : t('Close')}
        </button>
      </footer>
    </dialog>
  );
}
