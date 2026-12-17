import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { api, ApiError, unwrap } from '../api/client';
import { queryClient } from '../api/queryClient';
import type { components } from '../api/schema.gen';
import { useT } from '../i18n/store';
import { Icon } from '../ui/Icon';
import { WindowTitle } from '../ui/WindowTitle';
import './access.css';

type State = components['schemas']['Access']['state'];

export function Access({ children }: { children: ReactNode }) {
  const { t } = useT();
  const access = useQuery({
    queryKey: ['access'],
    queryFn: ({ signal }) => unwrap(api.GET('/api/v1/auth', { signal })),
    retry: false,
    refetchInterval: 30000,
  });
  const state = access.data?.state;
  if (state === 'authenticated' || state === 'disabled') return children;
  return (
    <main className="access-screen">
      <section>
        <div className="access-brand">
          <Icon name="OrcaSlicer" size={32} />
          OrcaSlicer
        </div>
        {state ? (
          <PasswordForm key={state} state={state} />
        ) : access.isError ? (
          <>
            <p role="alert">{t('Unable to connect to the server.')}</p>
            <button type="button" className="preset-dialog-button" onClick={() => void access.refetch()}>
              {t('Retry')}
            </button>
          </>
        ) : (
          <p>{t('Connecting...')}</p>
        )}
      </section>
    </main>
  );
}

export function PasswordDialog({ onClose }: { onClose: () => void }) {
  const { t } = useT();
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => ref.current?.showModal(), []);
  const state = queryClient.getQueryData<components['schemas']['Access']>(['access'])!.state;
  return (
    <dialog ref={ref} className="access-dialog" aria-label={t('Password')} onClose={onClose}>
      <WindowTitle title={t('Password')} onClose={onClose} />
      <PasswordForm key={state} state={state} onClose={onClose} />
    </dialog>
  );
}

function PasswordForm({ state, onClose }: { state: State; onClose?: () => void }) {
  const { t } = useT();
  const [disabling, setDisabling] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const enabled = state === 'authenticated';
  const login = state === 'login';
  const title = login
    ? t('Sign in')
    : disabling
      ? t('Disable password')
      : enabled
        ? t('Change password')
        : t('Set password');

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const logout = (event.nativeEvent as SubmitEvent).submitter?.id === 'sign-out';
    const action = logout ? 'logout' : login ? 'login' : disabling ? 'disable' : enabled ? 'change' : 'setup';
    const password = form.get('password')?.toString();
    const next = form.get('new_password')?.toString();
    if (!logout && next !== form.get('confirm')?.toString()) {
      setError(t('Passwords do not match.'));
      return;
    }
    setBusy(true);
    setError('');
    try {
      const result = await unwrap(
        api.POST('/api/v1/auth', { body: logout ? { action } : { action, password, new_password: next } }),
      );
      if (logout) {
        window.location.reload();
        return;
      }
      await queryClient.cancelQueries({ queryKey: ['access'] });
      queryClient.setQueryData(['access'], result);
      onClose?.();
    } catch (e) {
      if (e instanceof ApiError && e.status === 409)
        void queryClient.invalidateQueries({ queryKey: ['access'] });
      setError(e instanceof ApiError ? t(e.message) : t('Unable to connect to the server.'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="access-form" onSubmit={(event) => void submit(event)}>
      <h1>{title}</h1>
      {state === 'setup' && (
        <p>{t('Create a password to protect your projects and printer controls on this server.')}</p>
      )}
      {disabling && (
        <p role="alert">
          {t(
            'Anyone who can reach this server will be able to access projects and control connected printers.',
          )}
        </p>
      )}
      {(enabled || login) && (
        <label>
          {login ? t('Password') : t('Current password')}
          <input type="password" name="password" autoComplete="current-password" required />
        </label>
      )}
      {!login && !disabling && (
        <>
          <label>
            {t('New password')}
            <input
              type="password"
              name="new_password"
              autoComplete="new-password"
              minLength={8}
              placeholder={t('At least 8 characters')}
              required
            />
          </label>
          <label>
            {t('Confirm password')}
            <input type="password" name="confirm" autoComplete="new-password" required />
          </label>
        </>
      )}
      {error && <p role="alert">{error}</p>}
      <button className="access-submit" type="submit" disabled={busy}>
        {title}
      </button>
      {enabled && (
        <div>
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              setDisabling(!disabling);
              setError('');
            }}
          >
            {disabling ? t('Cancel') : t('Disable password')}
          </button>
          <button type="submit" id="sign-out" disabled={busy} formNoValidate>
            {t('Sign out')}
          </button>
        </div>
      )}
    </form>
  );
}
