import { WindowTitle } from '../ui/WindowTitle';
import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { api, unwrap } from '../api/client';
import { presetsChanged } from '../api/presets';
import { useT } from '../i18n/store';

const path = '/api/v1/presets/filaments/catalog';

export function FilamentCatalog({
  printer,
  selected,
  onClose,
}: {
  printer: string;
  selected: readonly string[];
  onClose(): void;
}) {
  const { t } = useT();
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => dialog.current?.showModal(), []);
  const [search, setSearch] = useState('');
  const [vendor, setVendor] = useState('');
  const [material, setMaterial] = useState('');
  const [changes, setChanges] = useState<Record<string, boolean>>({});
  const catalog = useQuery({
    queryKey: ['filament-catalog', printer],
    queryFn: ({ signal }) => unwrap(api.GET(path, { signal })),
    gcTime: 0,
    staleTime: Infinity,
  });
  const save = useMutation({
    mutationFn: () => unwrap(api.PUT(path, { body: { generation: catalog.data!.generation, changes } })),
    onSuccess: (state) => {
      presetsChanged(state);
      onClose();
    },
  });
  const presets = catalog.data?.presets ?? [];
  const options = (key: 'vendor' | 'material') =>
    [...new Set(presets.map((p) => p[key]).filter(Boolean))].sort().map((v) => <option key={v}>{v}</option>);
  const query = search.trim().toLowerCase();
  const rows = presets
    .filter(
      (p) =>
        (!vendor || p.vendor === vendor) &&
        (!material || p.material === material) &&
        [p.name, p.vendor, p.material, p.label].join(' ').toLowerCase().includes(query),
    )
    .sort((a, b) => a.label.localeCompare(b.label));
  const title = t('Add/Remove filament');
  const error = save.error ?? catalog.error;
  return (
    <dialog
      className="printer-dialog filament-catalog"
      aria-label={title}
      ref={dialog}
      onCancel={(e) => {
        if (save.isPending) e.preventDefault();
      }}
      onClose={onClose}
    >
      <WindowTitle title={title} busy={save.isPending} />
      <div className="dialog-header">
        <span>{printer}</span>
      </div>
      <div className="catalog-filters">
        <input
          type="search"
          aria-label={t('Search')}
          placeholder={t('Search')}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <select aria-label={t('Vendor')} value={vendor} onChange={(e) => setVendor(e.target.value)}>
          <option value="">{t('All vendors')}</option>
          {options('vendor')}
        </select>
        <select aria-label={t('Material')} value={material} onChange={(e) => setMaterial(e.target.value)}>
          <option value="">{t('All materials')}</option>
          {options('material')}
        </select>
      </div>
      <div className="printer-dialog-body">
        {catalog.isPending && t('Loading')}
        {catalog.isSuccess && !rows.length && t('No matching filaments.')}
        {rows.map((p) => {
          const used = selected.includes(p.name);
          return (
            <label key={p.name} title={p.name}>
              <input
                type="checkbox"
                checked={changes[p.name] ?? p.enabled}
                disabled={used || save.isPending}
                onChange={(e) => {
                  const next = { ...changes };
                  if (e.target.checked === p.enabled) delete next[p.name];
                  else next[p.name] = e.target.checked;
                  setChanges(next);
                }}
              />
              <span>
                {p.label}
                <small>{p.name !== p.label ? p.name : p.vendor}</small>
              </span>
              {used && <small>{t('In use')}</small>}
              <span>{p.material}</span>
            </label>
          );
        })}
      </div>
      {error && <p role="alert">{error.message}</p>}
      <footer className="dialog-header">
        <button className="preset-dialog-button" disabled={save.isPending} onClick={onClose}>
          {t('Cancel')}
        </button>
        <button
          className="preset-dialog-button preset-dialog-primary"
          disabled={!Object.keys(changes).length || save.isPending}
          onClick={() => save.mutate()}
        >
          {t('Apply')}
        </button>
      </footer>
    </dialog>
  );
}
