import { useEffect, useMemo, useRef, useState } from 'react';

import { usePrinterCatalog, useSetInstalledVariants } from '../api/presets';
import { useT } from '../i18n/store';

/** Install and uninstall printer models and their nozzle variants, as the desktop's setup wizard does. */
export function PrinterDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { t } = useT();
  const ref = useRef<HTMLDialogElement>(null);
  const catalog = usePrinterCatalog(open);
  const install = useSetInstalledVariants();
  const [search, setSearch] = useState('');
  // What a change asks for shows at once; the catalog catches up when the server has installed it.
  const [pending, setPending] = useState<Record<string, string[]>>({});

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);

  const vendors = useMemo(() => {
    const needle = search.trim().toLowerCase();
    return (catalog.data?.vendors ?? [])
      .map((v) => ({
        ...v,
        models: v.models.filter((m) => !needle || `${v.name} ${m.name}`.toLowerCase().includes(needle)),
      }))
      .filter((v) => v.models.length > 0);
  }, [catalog.data, search]);

  const toggle = (vendor: string, model: string, installed: string[], variant: string, on: boolean) => {
    const next = on ? [...installed, variant] : installed.filter((v) => v !== variant);
    const key = `${vendor}/${model}`;
    setPending((p) => ({ ...p, [key]: next }));
    install.mutate(
      { vendor, model, installed: next },
      {
        onSettled: () =>
          setPending((p) => {
            const rest = { ...p };
            delete rest[key];
            return rest;
          }),
      },
    );
  };

  return (
    <dialog ref={ref} className="printer-dialog" aria-label={t('Printer')} onClose={onClose}>
      <header className="dialog-header">
        <h2>{t('Printer')}</h2>
        <input
          type="search"
          className="dialog-search"
          placeholder={t('Search')}
          aria-label={t('Search')}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <button type="button" className="dialog-close" onClick={onClose}>
          {t('Close')}
        </button>
      </header>
      <div className="printer-dialog-body" aria-busy={catalog.isPending || install.isPending}>
        {catalog.isPending && <p className="dialog-note">{t('Loading')}…</p>}
        {install.isError && <p className="dialog-error">{install.error.message}</p>}
        {vendors.map((vendor) => (
          <section key={vendor.id} className="printer-vendor">
            <h3>{vendor.name}</h3>
            {vendor.models.map((model) => {
              const installed = pending[`${vendor.id}/${model.id}`] ?? model.installed;
              return (
                <div key={model.id} className="printer-model">
                  <span className="printer-model-name">{model.name}</span>
                  <span className="printer-model-variants">
                    {model.variants.map((variant) => (
                      <label key={variant} className="printer-variant">
                        <input
                          type="checkbox"
                          checked={installed.includes(variant)}
                          disabled={install.isPending}
                          onChange={(e) => toggle(vendor.id, model.id, installed, variant, e.target.checked)}
                        />
                        {variant} mm
                      </label>
                    ))}
                  </span>
                </div>
              );
            })}
          </section>
        ))}
      </div>
    </dialog>
  );
}
