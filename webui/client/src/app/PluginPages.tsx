import { Extensions } from './Extensions';
import { extension } from '../api/extensions';
import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { api, unwrap } from '../api/client';
import { useT } from '../i18n/store';
import { WindowTitle } from '../ui/WindowTitle';

const bridge = `<!doctype html><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'">
<style>body {color-scheme:light dark; font: 16px system-ui; color:CanvasText; background:Canvas}</style>
<script>
const handlers = [];
window.orca = {
  onMessage: fn => handlers.push(fn),
  postMessage: data => parent.postMessage({data}, '*')
};
addEventListener('message', event => {
  if (event.source === parent) handlers.forEach(fn => fn(event.data));
});
</script>`;

function Page({ name, html, plugin }: { name: string; html: string; plugin?: string }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [failed, fail] = useState(false);
  const { t } = useT();
  useEffect(() => {
    const source = frame.current!.contentWindow;
    const controller = new AbortController();
    const listener = async (event: MessageEvent) => {
      if (
        !source ||
        event.source !== source ||
        event.origin !== 'null' ||
        !event.data ||
        !Object.hasOwn(event.data, 'data')
      )
        return;
      try {
        const messages = plugin
          ? ((await extension({ action: 'run', id: plugin, name, data: event.data.data }, controller.signal))
              .messages ?? [])
          : await unwrap(
              api.POST('/api/v1/pages', { body: { name, data: event.data.data }, signal: controller.signal }),
            );
        if (!controller.signal.aborted) {
          fail(false);
          for (const data of messages) source.postMessage(data, '*');
        }
      } catch {
        if (!controller.signal.aborted) fail(true);
      }
    };
    window.addEventListener('message', listener);
    return () => {
      controller.abort();
      window.removeEventListener('message', listener);
    };
  }, [name, plugin]);
  return (
    <>
      {failed && <p role="alert">{t('Plugin message failed.')}</p>}
      <iframe
        ref={frame}
        sandbox="allow-scripts"
        referrerPolicy="no-referrer"
        title={name}
        srcDoc={bridge + html}
        style={{ flex: 1, border: 0, width: '100%' }}
      />
    </>
  );
}

function Script({ name }: { name: string }) {
  const { t } = useT();
  const run = useMutation({
    mutationFn: async () => {
      const [response] = await unwrap(
        api.POST('/api/v1/pages', { body: { name, data: { action: 'execute' } } }),
      );
      if (
        !response ||
        typeof response !== 'object' ||
        !('status' in response) ||
        !('message' in response) ||
        typeof response.message !== 'string'
      )
        throw new Error();
      const failed = response.status !== 'Success' && response.status !== 'Skipped';
      return {
        failed,
        message:
          response.message ||
          (failed ? t('Script failed.') : response.status === 'Skipped' ? t('Skipped') : t('Done')),
      };
    },
  });
  return (
    <section className="printer-dialog-body">
      <button className="dialog-button" type="button" disabled={run.isPending} onClick={() => run.mutate()}>
        {run.isPending ? t('Running…') : t('Run script')}
      </button>
      {run.error && <p role="alert">{t('Script failed.')}</p>}
      {run.data && <p role={run.data.failed ? 'alert' : 'status'}>{run.data.message}</p>}
    </section>
  );
}

export function PluginPages({ close, sync }: { close: () => void; sync?: boolean }) {
  const { t } = useT();
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => dialog.current?.showModal(), []);
  const [index, select] = useState(0);
  const query = useQuery({
    queryKey: ['plugin-pages'],
    queryFn: () => unwrap(api.GET('/api/v1/pages')),
    retry: false,
    gcTime: 0,
    refetchOnWindowFocus: false,
  });
  const title = t('Plugin pages');
  const page = query.data?.[index];
  return (
    <dialog ref={dialog} className="printer-dialog plugin-manager" onClose={close} aria-label={title}>
      <WindowTitle title={title} onClose={close} />
      <section className="printer-dialog-body">
        <a
          href="https://cloud.orcaslicer.com/app/plugins/plugin-hub"
          target="_blank"
          rel="noopener noreferrer"
        >
          {t('Browse')} · Orca Cloud Plugin Hub ↗
        </a>
        {!!query.data?.length && <span role="status">{t('Online')}</span>}
      </section>
      <Extensions Page={Page} expanded={sync} />
      {query.isPending ? (
        <p>{t('Loading')}…</p>
      ) : query.isError ? (
        <p role="alert">{t('Page worker unavailable.')}</p>
      ) : page ? (
        <>
          <select
            aria-label={t('Page')}
            value={index}
            onChange={(event) => select(Number(event.target.value))}
          >
            {query.data.map((p, i) => (
              <option key={i} value={i}>
                {p.name}
                {p.failed ? ' · ' + t('Load failed') : ''}
              </option>
            ))}
          </select>
          {page.source && (
            <section className="printer-dialog-body">
              <strong>{page.package}</strong>
              <span>
                {t('Version')} {page.version || '—'}
              </span>
              <span>
                {t('Source')} · {page.source}
              </span>
              {!page.failed && <span>{page.script ? 'Script' : 'Pages'}</span>}
            </section>
          )}
          {page.failed ? (
            <p role="alert">{t('Load failed')}</p>
          ) : page.script ? (
            <Script key={page.name} name={page.name} />
          ) : (
            <Page key={page.name} {...page} />
          )}
        </>
      ) : null}
    </dialog>
  );
}
