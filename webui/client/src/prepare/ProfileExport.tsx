import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api, unwrap } from '../api/client';
import { usePresets } from '../api/presets';
import { useT } from '../i18n/store';
import { profileFile, savedProfiles, type Format, type Kind } from './profileBundle';

export function ProfileExport() {
  const { t } = useT();
  const presets = usePresets().data;
  const [format, setFormat] = useState<Format>('orca_printer');
  const [search, setSearch] = useState('');
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [vendor, setVendor] = useState(presets?.printer.model?.vendor ?? 'Custom');
  const [error, setError] = useState('');
  const catalog = useQuery({
    queryKey: ['saved-profile-export'],
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: false,
    queryFn: async ({ signal }) => {
      const blob = await unwrap(api.GET('/api/v1/presets/bundle', { parseAs: 'blob', signal }));
      return savedProfiles(new Uint8Array(await blob.arrayBuffer()));
    },
  });
  const rows = catalog.data ?? [];
  const selected = rows.filter((row) => chosen.has(row.kind + '/' + row.name));
  const printer = selected.find((row) => row.kind === 'printer');
  const ready =
    selected.length > 0 &&
    (format !== 'orca_printer' || printer) &&
    (format !== 'orca_filament' || vendor.trim());
  function download() {
    try {
      const file = profileFile(format, selected, vendor);
      const link = document.createElement('a');
      link.download = file.name;
      link.href = URL.createObjectURL(file);
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 30000);
      setError('');
    } catch (e) {
      setError((e as Error).message);
    }
  }
  const labels: Record<Kind, string> = {
    printer: t('Printer'),
    filament: t('Filament'),
    process: t('Process'),
  };
  return (
    <div className="profile-picker">
      <label>
        {t('Export format')}
        <select
          value={format}
          onChange={(event) => {
            setChosen(new Set());
            setFormat(event.target.value as Format);
            setError('');
          }}
        >
          <option value="orca_printer">{t('Printer config bundle')} (.orca_printer)</option>
          <option value="orca_filament">{t('Filament bundle')} (.orca_filament)</option>
          <option value="zip">{t('Selected presets')} (.zip)</option>
          <option value="json">{t('Single preset')} (.json)</option>
        </select>
      </label>
      {format === 'orca_filament' && (
        <label>
          {t('Printer vendor')}
          <input value={vendor} onChange={(e) => setVendor(e.target.value)} />
        </label>
      )}
      {catalog.isPending ? (
        <p>{t('Loading')}…</p>
      ) : catalog.error ? (
        <p role="alert">{catalog.error.message}</p>
      ) : (
        <>
          <p>
            {format === 'orca_printer'
              ? t('Choose one saved printer and any matching filament or process presets.')
              : format === 'orca_filament'
                ? t('Select profiles for the same filament and printer vendor.')
                : t('Select saved user presets to download.')}
          </p>
          <input
            type="search"
            aria-label={t('Search')}
            placeholder={t('Search')}
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
          <div className="profile-list">
            {(Object.keys(labels) as Kind[])
              .filter((kind) => format !== 'orca_filament' || kind === 'filament')
              .map((kind) => (
                <section key={kind}>
                  <strong>{labels[kind]}</strong>
                  {rows
                    .filter((p) => p.kind === kind && p.name.toLowerCase().includes(search.toLowerCase()))
                    .map((p) => {
                      const key = p.kind + '/' + p.name;
                      const single = format === 'json' || (format === 'orca_printer' && kind === 'printer');
                      return (
                        <label key={key}>
                          <input
                            type={single ? 'radio' : 'checkbox'}
                            name={single ? 'primary' : key}
                            checked={chosen.has(key)}
                            onChange={(e) => {
                              const next = format === 'json' ? new Set<string>() : new Set(chosen);
                              if (single && printer) next.delete('printer/' + printer.name);
                              if (e.target.checked) next.add(key);
                              else next.delete(key);
                              setChosen(next);
                            }}
                          />
                          {p.name}
                        </label>
                      );
                    })}
                  {!rows.some((p) => p.kind === kind) && <small>{t('No saved user presets.')}</small>}
                </section>
              ))}
          </div>
          {selected.some(
            (p) =>
              p.parent && rows.some((q) => q.kind === p.kind && q.name === p.parent && !selected.includes(q)),
          ) && <p>{t('A parent profile is not included. Install it on the destination first.')}</p>}
          {printer && selected.some((p) => p.compatible.length && !p.compatible.includes(printer.name)) && (
            <p>{t('Check compatibility with the selected printer.')}</p>
          )}
          {error && <p role="alert">{error}</p>}
          <button
            type="button"
            className="preset-dialog-button preset-dialog-primary"
            disabled={!ready}
            onClick={download}
          >
            {t('Export selected')} ({selected.length})
          </button>
        </>
      )}
    </div>
  );
}
