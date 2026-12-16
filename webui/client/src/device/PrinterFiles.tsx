import { library } from './library';
import type { Devices } from './state';
import { PrintDialog } from '../prepare/PrintDialog';
import { useQuery, useMutation } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { api, unwrap } from '../api/client';
import { useT } from '../i18n/store';

type Upload = NonNullable<Devices[number]['state']['uploads']>[number];
export function PrinterFiles({ id, uploads }: { id: string; uploads?: Upload[] }) {
  const [again, setAgain] = useState<Upload>();
  const { t } = useT();
  const [timelapse, setTimelapse] = useState(false);
  const [video, setVideo] = useState<string>();
  useEffect(
    () => () => {
      if (video) URL.revokeObjectURL(video);
    },
    [video],
  );
  const params = { path: { id } };
  const files = useQuery({
    queryKey: ['printer-files', id, timelapse],
    retry: false,
    gcTime: 0,
    queryFn: async ({ signal }) => {
      const result = await unwrap(
        api.POST('/api/v1/bambu/printers/{id}/files', {
          params,
          body: { timelapse, action: 'list' },
          signal,
        }),
      );
      if (!Array.isArray(result)) throw new Error(t('Cannot read printer storage.'));
      return result;
    },
  });
  const restore = useMutation({
    mutationFn: (name: string) => library(id, { action: 'import', name }),
    retry: false,
  });
  const transfer = useMutation({
    retry: false,
    mutationFn: async ({ name, action }: { name: string; action: 'delete' | 'play' | 'download' }) => {
      if (action === 'delete') {
        await unwrap(
          api.POST('/api/v1/bambu/printers/{id}/files', { params, body: { timelapse, name, action } }),
        );
        setVideo(undefined);
        await files.refetch();
        return;
      }
      const response = await fetch(
        import.meta.env.BASE_URL + 'api/v1/bambu/printers/' + encodeURIComponent(id) + '/files',
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ timelapse, name, action: 'download' }),
        },
      );
      if (!response.ok) throw new Error(t('Cannot download this file. Check printer storage and file size.'));
      const data = await response.blob();
      const url = URL.createObjectURL(
        data.slice(0, data.size, action === 'play' ? 'video/mp4' : 'application/octet-stream'),
      );
      if (action === 'play') {
        setVideo(url);
        return;
      }
      const a = document.createElement('a');
      a.href = url;
      a.download = name;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
    },
  });
  return (
    <section>
      <fieldset disabled={transfer.isPending || restore.isPending}>
        {restore.isPending && <p role="status">{t('Reading the sliced plate from the printer…')}</p>}
        {restore.error && <p role="alert">{restore.error.message}</p>}
        {restore.isSuccess && (
          <p role="status">{t('Open Print jobs to review the saved plate and select filament.')}</p>
        )}
        <div className="control-row">
          {[false, true].map((mode) => (
            <button
              key={String(mode)}
              aria-pressed={mode === timelapse}
              onClick={() => {
                setVideo(undefined);
                transfer.reset();
                setTimelapse(mode);
              }}
            >
              {mode ? t('Timelapse') : t('Print files')}
            </button>
          ))}
          <button onClick={() => void files.refetch()}>{t('Refresh')}</button>
        </div>
        <small>{t('Downloads and playback are limited to 256 MB per file.')}</small>
        {video && <video src={video} controls style={{ maxWidth: '100%' }} />}
        {(files.isFetching || transfer.isPending) && <p role="status">{t('Loading')}…</p>}
        {(files.error || transfer.error) && <p role="alert">{(files.error ?? transfer.error)?.message}</p>}
        {files.data?.length === 0 && <p>{t('No files found.')}</p>}
        {files.data?.map((name) => (
          <div key={name} className="control-row">
            {uploads
              ?.filter((row) => row.name === name)
              .map((row) => (
                <button key={row.slice} onClick={() => setAgain(row)}>
                  {t('Reprint')}
                </button>
              ))}
            {!timelapse && name.toLowerCase().endsWith('.3mf') && (
              <button onClick={() => restore.mutate(name)}>{t('Queue from storage')}</button>
            )}
            <span style={{ flex: 1, overflowWrap: 'anywhere' }}>{name}</span>
            {timelapse && /\.mp4$/i.test(name) && (
              <button onClick={() => transfer.mutate({ name, action: 'play' })}>{t('Play')}</button>
            )}
            <button onClick={() => transfer.mutate({ name, action: 'download' })}>{t('Download')}</button>
            <button
              onClick={() => {
                if (window.confirm(t('Permanently delete %s from the printer?', name)))
                  transfer.mutate({ name, action: 'delete' });
              }}
            >
              {t('Delete')}
            </button>
          </div>
        ))}
      </fieldset>
      {again && (
        <PrintDialog
          id={again.project}
          plate={again.plate}
          reprint={{ printer: id, slice: again.slice }}
          onClose={() => setAgain(undefined)}
        />
      )}
    </section>
  );
}
