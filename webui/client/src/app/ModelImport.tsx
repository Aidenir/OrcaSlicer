import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  eventName,
  openModelImport,
  importModels,
  modelLink,
  requestModels,
  sites,
  supported,
  type ModelFile,
  type Site,
  type Source,
} from '../api/modelLinks';
import { ApiError } from '../api/client';
import { MODEL_FILES } from '../prepare/addVolumeMenu';
import { modelArchive } from '../api/modelArchive';
import { useT } from '../i18n/store';
import { WindowTitle } from '../ui/WindowTitle';
import { navigate } from './routes';
import { ModelPreview } from './ModelPreview';
import { PreviewQueue } from './previewQueue';
import './modelImport.css';

export function ImportLinkButton() {
  const { t } = useT();
  return (
    <button type="button" onClick={openModelImport}>
      {t('Import from link')}
    </button>
  );
}

export function ModelImport() {
  const { t } = useT();
  const [input, edit] = useState<string>();
  const [sessions, setSessions] = useState<Partial<Record<Site, string>>>({});
  const dialog = useRef<HTMLDialogElement>(null);
  const [busy, working] = useState(false);
  const open = input !== undefined;
  useEffect(() => {
    const show = () => edit('');
    const paste = (event: ClipboardEvent) => {
      if (
        event.defaultPrevented ||
        document.querySelector('dialog[open]') ||
        (event.target instanceof Element && event.target.closest('input,textarea,select,[contenteditable]'))
      )
        return;
      const value = event.clipboardData?.getData('text/plain')?.trim();
      if (value && modelLink(value)) {
        event.preventDefault();
        edit(value);
      }
    };
    window.addEventListener(eventName, show);
    window.addEventListener('paste', paste);
    return () => {
      window.removeEventListener(eventName, show);
      window.removeEventListener('paste', paste);
    };
  }, []);
  useEffect(() => {
    if (open) dialog.current?.showModal();
  }, [open]);
  if (!open) return null;
  const source = modelLink(input);
  const close = () => {
    if (!busy) edit(undefined);
  };
  return (
    <dialog
      className="printer-dialog model-link"
      ref={dialog}
      onClose={() => edit(undefined)}
      onCancel={(e) => {
        if (busy) e.preventDefault();
      }}
      aria-label={t('Import from link')}
    >
      <WindowTitle title={t('Import from link')} busy={busy} onClose={close} />
      <section>
        <label className="link-field">
          Thingiverse · Printables · MakerWorld
          <input
            type="url"
            autoFocus
            autoComplete="off"
            disabled={busy}
            placeholder="https://…"
            value={input}
            onChange={(e) => edit(e.target.value)}
          />
        </label>
        {input.trim() && !source && <p role="alert">{t('Invalid value')}</p>}
        {source && (
          <Picker
            key={source.site + source.id + (source.profile ?? '')}
            source={source}
            session={sessions[source.site]}
            saveSession={(value) => setSessions((prev) => ({ ...prev, [source.site]: value }))}
            busy={busy}
            working={working}
            done={() => {
              edit(undefined);
              navigate('prepare');
            }}
          />
        )}
      </section>
    </dialog>
  );
}

interface Props {
  source: Source;
  session?: string;
  saveSession: (value?: string) => void;
  busy: boolean;
  working: (value: boolean) => void;
  done: () => void;
}

function Picker({ source, session, saveSession, busy, working, done }: Props) {
  const { t } = useT();
  const { site, id } = source;
  const [local, setLocal] = useState<ModelFile[]>();
  const [batch, nextBatch] = useState(0);
  const fileInput = useRef<HTMLInputElement>(null);
  const previews = useMemo(() => new PreviewQueue({ site, id }, session), [site, id, session]);
  useEffect(() => () => previews.dispose(), [previews]);
  const [checked, choose] = useState<Set<string>>();
  const [error, fail] = useState('');
  const [progress, report] = useState('');
  const [pending, challenge] = useState<{ state: 'email' | 'totp'; session: string }>();
  const [method, setMethod] = useState(site === 'makerworld' ? 'password' : 'token');
  const [resumeImport, resume] = useState(false);
  const account = useRef<HTMLDetailsElement>(null);
  const listing = useQuery({
    queryKey: ['model-link', site, id, !!session],
    queryFn: ({ signal }) => requestModels({ action: 'list', site, id, session }, signal),
    retry: false,
    refetchOnWindowFocus: false,
    gcTime: 0,
    enabled: !local,
  });
  const files = local ?? listing.data?.files?.filter((f) => supported(f.name)) ?? [];
  const available = files.filter((f) => !f.size || f.size <= 64 * 1024 * 1024);
  const selected = available.filter((f) =>
    checked
      ? checked.has(f.id)
      : local ||
        site !== 'makerworld' ||
        f.id === (available.find((p) => p.id === source.profile)?.id ?? available[0]?.id),
  );
  const title = listing.data?.title || sites[site] + ' ' + id;
  const blocked = !local && (listing.isError || (!listing.isPending && !files.length));
  const fallback = t('Sign in or download the files on the source site and choose them here.');
  function promptSignIn() {
    saveSession();
    resume(true);
    fail(window.isSecureContext ? '' : fallback);
    if (account.current) {
      account.current.open = true;
      requestAnimationFrame(() => {
        account.current?.scrollIntoView({ block: 'nearest' });
        account.current?.querySelector('input')?.focus();
      });
    }
  }
  async function connect(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const field = (key: string) => String(data.get(key) ?? '');
    working(true);
    fail('');
    try {
      if (session) {
        await requestModels({ site, action: 'disconnect', session });
        saveSession();
        resume(false);
        return;
      }
      const credentials = pending
        ? { session: pending.session, code: field('code') }
        : method === 'token'
          ? { token: field('token').trim() }
          : { email: field('email').trim(), password: field('password') };
      const result = await requestModels({ site, action: 'connect', ...credentials });
      if (!result.session || !result.state) throw new Error();
      form.reset();
      if (result.state !== 'connected') {
        challenge({ state: result.state, session: result.session });
        return;
      }
      saveSession(result.session);
      challenge(undefined);
      if (account.current) account.current.open = false;
      if (resumeImport && !local && selected.length && selected.length <= 100) {
        resume(false);
        await start(result.session);
      }
    } catch {
      fail(t('Sign in again.'));
    } finally {
      working(false);
    }
  }
  async function pick(inputs: File[]) {
    working(true);
    fail('');
    try {
      const models: ModelFile[] = [];
      let total = 0;
      for (const input of inputs) {
        const entries = /\.zip$/i.test(input.name) ? await modelArchive(input) : [input];
        for (const file of entries) {
          if (!supported(file.name)) continue;
          if (models.length >= 100 || (total += file.size) > 256 * 1024 * 1024) throw new Error();
          models.push({ id: String(models.length), name: file.name, size: file.size, local: file });
        }
      }
      if (!models.length) throw new Error();
      resume(false);
      nextBatch((value) => value + 1);
      setLocal(models);
      choose(undefined);
    } catch {
      fail(t('Invalid value'));
    } finally {
      working(false);
    }
  }
  async function start(connection = session) {
    if (site === 'makerworld' && !local && !connection) {
      promptSignIn();
      return;
    }
    working(true);
    fail('');
    try {
      await importModels(
        source,
        title,
        connection === session
          ? selected.map((file) => ({ ...file, local: previews.cached(file) }))
          : selected,
        connection,
        report,
      );
      done();
    } catch (e) {
      if (e instanceof ApiError && e.code === 'provider_login') {
        promptSignIn();
        return;
      }
      fail(e instanceof Error && !(e instanceof ApiError && e.code === 'provider') ? t(e.message) : fallback);
    } finally {
      working(false);
      report('');
    }
  }
  return (
    <>
      <div className="link-row">
        <strong>{title}</strong>
        <a href={source.url} target="_blank" rel="noopener noreferrer">
          {t('Source')} ↗
        </a>
      </div>
      <details ref={account}>
        <summary>
          {site === 'makerworld' ? 'Bambu Cloud' : sites[site]} · {session ? t('Disconnect') : t('Sign in')}
        </summary>
        {session || window.isSecureContext ? (
          <form onSubmit={connect}>
            {resumeImport && <small>{fallback}</small>}
            {!session && (
              <>
                <small>{t('Credentials are used for this session only.')}</small>
                {pending ? (
                  <label>
                    {pending.state === 'email' ? 'Email' : 'TOTP'} · {t('Verification code')}
                    <input
                      name="code"
                      required
                      autoComplete="one-time-code"
                      inputMode="numeric"
                      pattern="[0-9]{6}"
                    />
                  </label>
                ) : (
                  <>
                    {site === 'makerworld' && (
                      <select
                        aria-label={t('Sign in')}
                        value={method}
                        onChange={(e) => setMethod(e.target.value)}
                      >
                        <option value="password">Email + {t('Password')}</option>
                        <option value="token">{t('Access token')}</option>
                      </select>
                    )}
                    {method === 'password' ? (
                      <>
                        <label>
                          Email
                          <input type="email" autoComplete="username" required name="email" />
                        </label>
                        <label>
                          {t('Password')}
                          <input type="password" autoComplete="current-password" required name="password" />
                        </label>
                      </>
                    ) : (
                      <label>
                        {t('Access token')}
                        <input name="token" autoComplete="off" type="password" required maxLength={16384} />
                      </label>
                    )}
                  </>
                )}
              </>
            )}
            <div className="link-row">
              {pending && (
                <button
                  type="button"
                  className="dialog-button"
                  disabled={busy}
                  onClick={() => {
                    resume(false);
                    challenge(undefined);
                    fail('');
                  }}
                >
                  {t('Cancel')}
                </button>
              )}
              <button type="submit" className="dialog-button" disabled={busy}>
                {session ? t('Disconnect') : t('Sign in')}
                {resumeImport && !session && selected.length > 0 && ` → ${t('Import')} (${selected.length})`}
              </button>
            </div>
          </form>
        ) : (
          <p>{t('Use HTTPS to sign in.')}</p>
        )}
      </details>
      {!local && listing.isPending && <p role="status">{t('Loading')}…</p>}
      {blocked && <p role="alert">{fallback}</p>}
      {files.length > 0 && (
        <>
          <div className="link-row">
            <label>
              <input
                type="checkbox"
                disabled={busy}
                checked={!!selected.length && selected.length === available.length}
                onChange={(e) => choose(new Set(e.target.checked ? available.map((f) => f.id) : []))}
              />
              {t('Select All')}
            </label>
            <span>
              {selected.length} / {files.length}
            </span>
          </div>
          {available.length < files.length && <small>64 MiB / {t('Model')}</small>}
          <div className="link-files">
            {files.map((file) => (
              <div
                className="link-file"
                key={(local ? 'local' + batch + '-' : 'remote') + file.id + (session ? 'signed' : '')}
              >
                <ModelPreview queue={previews} file={file} disabled={busy || !available.includes(file)} />
                <label>
                  <input
                    disabled={busy || (!!file.size && file.size > 64 * 1024 * 1024)}
                    type="checkbox"
                    checked={selected.includes(file)}
                    onChange={(e) => {
                      const next = new Set(selected.map((f) => f.id));
                      if (e.target.checked) next.add(file.id);
                      else next.delete(file.id);
                      choose(next);
                    }}
                  />
                  <span>
                    {file.name}
                    {file.size !== undefined && (
                      <small>
                        {file.size < 1048576
                          ? Math.ceil(file.size / 1024) + ' KiB'
                          : (file.size / 1048576).toFixed(2) + ' MiB'}
                      </small>
                    )}
                  </span>
                </label>
              </div>
            ))}
          </div>
        </>
      )}
      {error && <p role="alert">{error}</p>}
      {progress && (
        <p role="status">
          {t('Import')} · {progress}
        </p>
      )}
      <div className="link-actions">
        <button
          type="button"
          className="dialog-button"
          disabled={busy}
          onClick={() => fileInput.current?.click()}
        >
          {t('Choose files')} / ZIP
        </button>
        <input
          ref={fileInput}
          hidden
          disabled={busy}
          type="file"
          multiple
          accept={MODEL_FILES + ',.zip'}
          onChange={(e) => {
            const batch = Array.from(e.target.files ?? []);
            e.target.value = '';
            if (batch.length) void pick(batch);
          }}
        />
        {local && (
          <button
            type="button"
            className="dialog-button"
            disabled={busy}
            onClick={() => {
              setLocal(undefined);
              choose(undefined);
              fail('');
            }}
          >
            {t('Clear')}
          </button>
        )}
        <button
          type="button"
          className="dialog-button dialog-button-ok"
          disabled={busy || !selected.length || selected.length > 100}
          onClick={() => void start()}
        >
          {t('Import')} ({selected.length})
        </button>
      </div>
    </>
  );
}
