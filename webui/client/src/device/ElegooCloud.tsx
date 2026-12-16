import { connectCloud, disconnectCloud, useCloudDevice } from './elegooLink';
import { api, unwrap } from '../api/client';
import { useEffect, useEffectEvent, useRef, useState } from 'react';
import { useT } from '../i18n/store';

type Printer = { serial: string; name: string };
type Action = 'login' | 'list' | 'files' | 'disconnect';
type Result = {
  printers?: Printer[] | null;
  files?: string[];
  live?: boolean;
  more?: boolean;
  error?: string;
};
declare global {
  interface Window {
    orcaElegooLogin?: () => Promise<{ job?: string; error?: string }>;
  }
}

async function cloud(action: Action, serial: string, page: number): Promise<Result> {
  const start =
    action === 'login'
      ? await window.orcaElegooLogin!()
      : await unwrap(
          api.POST('/api/v1/elegoo/cloud', {
            body: action === 'files' ? { action, serial, page } : { action },
          }),
        );
  if (!start.job) return { error: 'error' in start ? start.error : 'unavailable' };
  const deadline = Date.now() + 60000;
  while (Date.now() < deadline) {
    const status = await unwrap(api.GET('/api/v1/jobs/{id}', { params: { path: { id: start.job } } }));
    if (status.state === 'done') return status.result as Result;
    if (status.state !== 'running') break;
    await new Promise((resolve) => setTimeout(resolve, 350));
  }
  throw new Error('Cloud operation failed');
}

export function ElegooCloud({
  busy,
  setBusy,
  close,
  select,
}: {
  busy: boolean;
  setBusy: (value: boolean) => void;
  close: () => void;
  select: (id: string) => void;
}) {
  const { t } = useT();
  const started = useRef(false);
  const [available, setAvailable] = useState(false);
  const linked = useCloudDevice((s) => s.device);
  async function connect() {
    setBusy(true);
    setError('');
    try {
      const row = printers?.find((row) => row.serial === serial);
      if (!row) return;
      const id = await connectCloud(serial, row.name);
      select(id);
      close();
    } catch (e) {
      setError(e instanceof Error ? e.message : t('Could not connect to the cloud printer.'));
    } finally {
      setBusy(false);
    }
  }
  const [printers, setPrinters] = useState<Printer[] | null>(null);
  const [serial, setSerial] = useState('');
  const [files, setFiles] = useState<string[]>();
  const [number, setNumber] = useState(1);
  const [more, setMore] = useState(false);
  const [offline, setOffline] = useState(false);

  const [error, setError] = useState('');

  async function run(action: Action, page = 1) {
    setBusy(true);
    setError('');
    try {
      if (action === 'disconnect') await disconnectCloud();
      const result = await cloud(action, serial, page);
      if (action !== 'files') setAvailable(!!result.live);
      setOffline(false);
      if (result.error) {
        if (result.error === 'expired') {
          setPrinters(null);
          setFiles(undefined);
          setSerial('');
          setError(t('Your Elegoo session expired. Sign in again.'));
        } else if (result.error === 'connected') {
          setOffline(true);
          setError(t('An Elegoo account is already connected. Refresh to see its printers.'));
        } else if (result.error !== 'cancelled') {
          // A saved session can still be removed locally during a Matrix outage.
          if (action === 'list') {
            setOffline(true);
            setPrinters(null);
            setFiles(undefined);
          }
          setError(t('Could not load Elegoo Cloud data. Try again.'));
        }
        return;
      }
      const rows = result.printers ?? null;
      setPrinters(rows);
      if (!rows?.some((row) => row.serial === serial)) setSerial(rows?.[0]?.serial ?? '');
      setFiles(result.files);
      setNumber(page);
      setMore(!!result.more);
    } catch {
      setError(t('Could not reach the Orca server.'));
    } finally {
      setBusy(false);
    }
  }

  const loadPrinters = useEffectEvent(() => void run('list'));
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    loadPrinters();
  }, []);

  return (
    <>
      <p>
        {t(
          'Orca saves your Elegoo session on this server. You can browse linked printers and files from any of your browsers.',
        )}
      </p>
      {!busy && !offline && !printers && !window.orcaElegooLogin && (
        <section>
          <strong>{t('Connect your Elegoo account')}</strong>
          <p>
            {t(
              'For initial sign-in, run this command from webui/client on your computer. In the new window, open Add printer, choose Elegoo Cloud and sign in. Then refresh here.',
            )}
          </p>
          <code style={{ overflowWrap: 'anywhere' }}>
            npm run elegoo -- {new URL(import.meta.env.BASE_URL, location.origin).href}
          </code>
        </section>
      )}
      {printers && printers.length > 0 && (
        <>
          <label>
            {t('Cloud printer')}
            <select
              value={serial}
              disabled={busy}
              onChange={(event) => {
                setSerial(event.target.value);
                setFiles(undefined);
                setError('');
              }}
            >
              {printers.map((row) => (
                <option key={row.serial} value={row.serial}>
                  {row.name} · {row.serial}
                </option>
              ))}
            </select>
          </label>
          {available && (
            <>
              <p>
                {t(
                  'Connect loads Agora from jsDelivr. Keep this browser tab open. Close other slicer connections first. Video loads only when you open the camera.',
                )}
              </p>
              {linked ? (
                <button type="button" disabled={busy} onClick={() => void disconnectCloud()}>
                  {t('Close cloud connection')}
                </button>
              ) : (
                <button type="button" disabled={busy || !serial} onClick={() => void connect()}>
                  {t('Connect cloud printer')}
                </button>
              )}
            </>
          )}
          <button type="button" disabled={busy} onClick={() => void run('files')}>
            {t('Browse files')}
          </button>
          {files && (
            <section className="cloud-files">
              {!files.length && <p>{t('No files found.')}</p>}
              {files.map((file, i) => (
                <span key={i}>{file}</span>
              ))}
              {(number > 1 || more) && (
                <footer>
                  <button
                    type="button"
                    disabled={busy || number === 1}
                    onClick={() => void run('files', number - 1)}
                  >
                    {t('Previous')}
                  </button>
                  <button
                    type="button"
                    disabled={busy || !more}
                    onClick={() => void run('files', number + 1)}
                  >
                    {t('Next')}
                  </button>
                </footer>
              )}
            </section>
          )}
        </>
      )}
      {printers?.length === 0 && !error && !busy && (
        <p>{t('No linked printers found. Pair a printer in Elegoo Matrix first.')}</p>
      )}
      {busy && <p role="status">{t('Waiting for Elegoo…')}</p>}
      {error && <p role="alert">{error}</p>}
      <footer>
        {printers || offline ? (
          <>
            <button type="button" disabled={busy} onClick={() => void run('disconnect')}>
              {t('Disconnect')}
            </button>
            <button type="button" disabled={busy} onClick={() => void run('list')}>
              {t('Refresh')}
            </button>
          </>
        ) : window.orcaElegooLogin ? (
          <button type="button" disabled={busy} onClick={() => void run('login')}>
            {t('Sign in with Elegoo')}
          </button>
        ) : (
          <button type="button" disabled={busy} onClick={() => void run('list')}>
            {t('Refresh')}
          </button>
        )}
        <button type="button" disabled={busy} onClick={close}>
          {t('Close')}
        </button>
      </footer>
    </>
  );
}
