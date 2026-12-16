import { useMutation, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api, unwrap } from '../api/client';
import { useT } from '../i18n/store';
import { Icon } from '../ui/Icon';

type Folder = 'prints' | 'timelapse';

export function StorageBrowser() {
  const { t } = useT();
  const [filter, setFilter] = useState('');
  const storage = useQuery({
    queryKey: ['bambu-storage'],
    queryFn: ({ signal }) => unwrap(api.GET('/api/v1/bambu/storage', { signal })),
    retry: false,
  });
  const read = useMutation({
    mutationFn: (folder: Folder) =>
      unwrap(api.POST('/api/v1/bambu/storage/{folder}', { params: { path: { folder } } })),
    retry: false,
  });
  const job = read.data?.job;
  const status = useQuery({
    queryKey: ['bambu-storage-list', job],
    enabled: !!job,
    queryFn: ({ signal }) => unwrap(api.GET('/api/v1/jobs/{id}', { params: { path: { id: job! } }, signal })),
    refetchInterval: (query) => (query.state.data?.state === 'running' ? 500 : false),
    retry: 1,
  });
  if (storage.error) return <section role="alert">{storage.error.message}</section>;
  if (storage.isPending) return <p>{t('Loading')}…</p>;
  if (!storage.data?.name)
    return (
      <section>
        <h2>{t('Storage')}</h2>
        <p>{t('No printer storage is configured on the server.')}</p>
      </section>
    );
  const progress = status.data;
  const loading = read.isPending || (!!job && (status.isPending || progress?.state === 'running'));
  const files = progress?.state === 'done' ? (progress.result as { files: string[] }).files : undefined;
  const error = read.error?.message ?? status.error?.message ?? progress?.error;
  const filtered = files?.filter((name) => name.toLowerCase().includes(filter.toLowerCase()));
  return (
    <section id="printer-storage" className="device-storage">
      <div className="device-heading">
        <h2>
          {t('Printer storage')} · {storage.data.name}
        </h2>
        <span>{storage.data.model_id} · FTPS</span>
      </div>
      <div className="device-actions">
        {(['prints', 'timelapse'] as const).map((folder) => (
          <button
            key={folder}
            className="preset-dialog-button"
            type="button"
            disabled={loading}
            aria-pressed={read.variables === folder}
            onClick={() => {
              setFilter('');
              read.mutate(folder);
            }}
          >
            {folder === 'prints' ? t('Print files') : t('Timelapses')}
          </button>
        ))}
        {read.variables && (
          <button
            type="button"
            disabled={loading}
            className="preset-dialog-button"
            onClick={() => read.mutate(read.variables!)}
          >
            {t('Refresh')}
          </button>
        )}
      </div>
      {read.isIdle && <p>{t('Choose a folder to read filenames from the printer.')}</p>}
      {loading && <p role="status">{t('Reading printer storage')}…</p>}
      {error && <p role="alert">{error}</p>}
      {progress?.state === 'cancelled' && <p>{t('Cancelled')}</p>}
      {files && filtered && (
        <>
          <div className="device-heading">
            <input
              type="search"
              aria-label={t('Filter files')}
              placeholder={t('Filter files')}
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
            />
            <span>
              {filtered.length} / {files.length}
            </span>
          </div>
          {!filtered.length ? (
            <p>{t('No files found')}</p>
          ) : (
            <ul>
              {filtered.map((file) => (
                <li key={file}>
                  <Icon
                    name={read.variables === 'prints' ? 'monitor_item_print' : 'monitor_camera'}
                    size={20}
                  />
                  {file}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  );
}
