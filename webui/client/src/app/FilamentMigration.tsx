import { useEffect, useRef } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, unwrap } from '../api/client';
import type { components } from '../api/schema.gen';
import { useT } from '../i18n/store';
import { WindowTitle } from '../ui/WindowTitle';

export function FilamentMigration({ close }: { close: () => void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => ref.current?.showModal(), []);
  const { t } = useT();
  const client = useQueryClient();
  const title = t('Migrate Filament Presets');
  const preview = useQuery({
    queryKey: ['legacy-filaments'],
    queryFn: () => unwrap(api.POST('/api/v1/presets/migrate-filaments', { body: {} })),
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: false,
  });
  const apply = useMutation({
    retry: false,
    mutationFn: (confirm: components['schemas']['LegacyFilament'][]) =>
      unwrap(api.POST('/api/v1/presets/migrate-filaments', { body: { confirm } })),
    onSuccess: () => {
      for (const key of ['presets', 'preset-config', 'local-settings'])
        void client.invalidateQueries({ queryKey: [key] });
    },
  });
  const result = apply.data ?? preview.data;
  const error = preview.error ?? apply.error;
  return (
    <dialog
      ref={ref}
      className="printer-dialog preferences"
      onClose={close}
      aria-label={title}
      onCancel={(e) => {
        if (apply.isPending) e.preventDefault();
      }}
    >
      <WindowTitle
        title={title}
        onClose={() => {
          if (!apply.isPending) close();
        }}
      />
      <section>
        {preview.isPending && <p>{t('Loading')}…</p>}
        {error && <p role="alert">{error.message}</p>}
        {result &&
          (!result.profiles.length ? (
            <p>{t('All your filament presets are available on the printers they were made for.')}</p>
          ) : (
            <>
              {result.profiles.map((item) => (
                <div key={item.preset}>
                  <strong>{t('%1% (based on %2%)', item.preset, item.parent)}</strong>
                  <ul>
                    {item.printers.map((name) => (
                      <li key={name}>{name}</li>
                    ))}
                  </ul>
                </div>
              ))}
              {result.backup && (
                <p role="status">
                  {t('Backup')} · {result.backup}
                </p>
              )}
              {!!result.failed.length && (
                <p role="alert">
                  {t('These presets could not be migrated:')} {result.failed.join(', ')}
                </p>
              )}
              {!apply.data && (
                <button
                  type="button"
                  className="dialog-button dialog-button-ok"
                  disabled={apply.isPending}
                  onClick={() => apply.mutate(result.profiles)}
                >
                  {title}
                </button>
              )}
            </>
          ))}
      </section>
    </dialog>
  );
}
