import { WindowTitle } from '../ui/WindowTitle';
import { useQuery } from '@tanstack/react-query';
import { useRef, useEffect } from 'react';
import { api, unwrap } from '../api/client';
import { useT } from '../i18n/store';

export function Diagnostics({ onClose }: { onClose: () => void }) {
  const { t } = useT();
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => ref.current?.showModal(), []);
  const checks = useQuery({
    queryKey: ['diagnostics'],
    gcTime: 0,
    retry: false,
    queryFn: async ({ signal }) => {
      const start = performance.now();
      const health = await unwrap(api.GET('/api/v1/health', { signal }));
      const canvas = document.createElement('canvas');
      const gl = canvas.getContext('webgl2');
      const size = gl?.getParameter(gl.MAX_TEXTURE_SIZE);
      gl?.getExtension('WEBGL_lose_context')?.loseContext();
      return { health, size, elapsed: Math.round(performance.now() - start) };
    },
  });
  const data = checks.data;
  return (
    <dialog className="printer-dialog" ref={ref} onClose={onClose} aria-label={t('Troubleshoot Center')}>
      <WindowTitle title={t('Troubleshoot Center')} />
      <div className="printer-dialog-body">
        {checks.isFetching && <p>{t('Checking server connection…')}</p>}
        {checks.error ? (
          <p role="alert">{checks.error.message}</p>
        ) : (
          data && (
            <>
              <h3>
                {data.health.app} {data.health.version}
              </h3>
              <p>
                {t('Build')} · {data.health.build_id} · {data.health.commit}
              </p>
              <p>
                {t('Server response')} · {data.elapsed} ms
              </p>
              <p>
                {t('Configuration options')} · {data.health.config_options}
              </p>
              <p>WebGL 2 · {data.size ? t('Maximum texture size') + ' ' + data.size : t('Unavailable')}</p>
              <p>WebAssembly · {typeof WebAssembly === 'object' ? t('Available') : t('Unavailable')}</p>
            </>
          )
        )}
        <button
          type="button"
          className="preset-dialog-button"
          disabled={checks.isFetching}
          onClick={() => void checks.refetch()}
        >
          {t('Run again')}
        </button>
      </div>
    </dialog>
  );
}
