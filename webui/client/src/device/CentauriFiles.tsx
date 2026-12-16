import { getCloud, isCloud } from './elegooLink';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { api, unwrap } from '../api/client';
import { useT } from '../i18n/store';
import type { Devices } from './state';
import { shortTime } from '../prepare/time';

export function CentauriFiles({ device }: { device: Devices[number] }) {
  const { t } = useT();
  const [source, setSource] = useState<'local' | 'u-disk' | 'history'>('local');
  const [offset, setOffset] = useState(0);
  const history = source === 'history';
  const { id, state } = device;
  const online = state.connection === 'online';
  const idle =
    online && (state.gcode_state === 'IDLE' || state.gcode_state === 'FINISH') && !state.print_error;
  const library = async (action: 'list' | 'history' | 'delete', name?: string) =>
    isCloud(id)
      ? getCloud(id).library(action, source === 'u-disk' ? 'u-disk' : 'local', offset, name)
      : unwrap(
          api.POST('/api/v1/centauri/printers/{id}/library', {
            params: { path: { id } },
            body: { action, name, offset, medium: source === 'u-disk' ? 'u-disk' : 'local' },
          }),
        );
  const files = useQuery({
    queryKey: ['centauri-files', id, source, offset],
    queryFn: () => library(history ? 'history' : 'list'),
    enabled: online,
    retry: false,
    refetchOnWindowFocus: false,
    gcTime: 0,
  });
  const remove = useMutation({
    mutationFn: (name: string) => library('delete', name),
    onSuccess: () => files.refetch(),
  });
  const busy = files.isFetching || remove.isPending;
  const error = files.error ?? remove.error;
  return (
    <section className="centauri-files">
      <h2>{device.name ?? device.model_id}</h2>
      <div className="control-row">
        {(['local', 'u-disk', 'history'] as const).map((key) => (
          <button
            key={key}
            aria-pressed={key === source}
            disabled={busy}
            onClick={() => {
              setSource(key);
              setOffset(0);
              remove.reset();
            }}
          >
            {key === 'history'
              ? t('Print history')
              : key === 'local'
                ? t('Internal storage')
                : t('USB drive')}
          </button>
        ))}
        <button
          disabled={busy || !online}
          onClick={() => {
            remove.reset();
            void files.refetch();
          }}
        >
          {t('Refresh')}
        </button>
      </div>
      {!online ? (
        <p>{t('Waiting for printer reports')}</p>
      ) : busy ? (
        <p>{t('Loading')}…</p>
      ) : error ? (
        <p role="alert">{error.message}</p>
      ) : !files.data?.length ? (
        <p>{t('No entries found.')}</p>
      ) : (
        <ul>
          {files.data.map((row, index) => (
            <li key={index}>
              <span>{row.name}</span>
              {row.size !== undefined && <small>{(row.size / 1048576).toFixed(2)} MiB</small>}
              {row.print_time !== undefined && <small>{shortTime(row.print_time)}</small>}
              {history && (
                <small>
                  {row.task_status === 1
                    ? t('Completed')
                    : row.task_status === 2
                      ? t('Cancelled')
                      : row.task_status === 3
                        ? t('Failed')
                        : t('Unknown')}
                </small>
              )}
              {!history && device.controls && row.name.endsWith('.gcode') && (
                <button
                  disabled={!idle}
                  onClick={() => {
                    if (window.confirm(t('Delete %s from the printer?', row.name))) remove.mutate(row.name);
                  }}
                >
                  {t('Delete')}
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {!history && (offset > 0 || files.data?.length === 50) && (
        <div className="control-row">
          <button disabled={busy || !offset} onClick={() => setOffset(offset - 50)}>
            {t('Previous')}
          </button>
          <button disabled={busy || files.data?.length !== 50} onClick={() => setOffset(offset + 50)}>
            {t('Next')}
          </button>
        </div>
      )}
    </section>
  );
}
