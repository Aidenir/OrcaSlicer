import { useEffect, useState, type ComponentType } from 'react';
import { useMutation } from '@tanstack/react-query';
import { strToU8, zipSync } from 'fflate';
import {
  extension,
  useExtensions,
  type Plugin,
  type Profile,
  type Subscription,
  type ExtensionResult,
} from '../api/extensions';
import { usePresets, usePresetArchive, useEditedConfig, useEditConfig } from '../api/presets';
import { useT } from '../i18n/store';
import { joinStrings, splitStrings } from '../settings/values';
import './extensions.css';

export function PluginAsset({
  accept,
  kind,
  pick,
}: {
  kind: 'Texture' | 'PrinterAsset';
  accept: RegExp;
  pick: (file: File) => void;
}) {
  const { t } = useT();
  const plugins = useExtensions();
  const load = useMutation({
    mutationFn: async ({ id, name, file }: { id: string; name: string; file: string }) => {
      const { content } = await extension({ action: 'asset', id, name, file });
      if (!content) throw new Error();
      pick(new File([Uint8Array.from(atob(content), (c) => c.charCodeAt(0))], file));
    },
  });
  return (
    <>
      {plugins.data?.plugins
        ?.filter((p) => p.enabled)
        .flatMap((p) =>
          p.capabilities
            .filter((c) => c.kind === kind)
            .flatMap((c) =>
              c.assets
                .filter((file) => accept.test(file))
                .map((file) => (
                  <button
                    type="button"
                    className="dialog-button"
                    key={p.id + c.name + file}
                    disabled={load.isPending}
                    onClick={() => load.mutate({ id: p.id, name: c.name, file })}
                  >
                    {c.name} · {file}
                  </button>
                )),
            ),
        )}
      {load.isError && <span role="alert">{t('Load failed')}</span>}
    </>
  );
}

function Hook({ name }: { name: string }) {
  const { t } = useT();
  const config = useEditedConfig('print');
  const edit = useEditConfig('print');
  const names = splitStrings(config.data?.values.slicing_pipeline_plugin ?? '').filter(Boolean);
  return (
    <label>
      <input
        type="checkbox"
        disabled={!config.data || edit.isPending}
        checked={names.includes(name)}
        onChange={(e) =>
          edit.mutate({
            changes: [
              {
                key: 'slicing_pipeline_plugin',
                value: joinStrings(e.target.checked ? [...names, name] : names.filter((n) => n !== name)),
              },
            ],
          })
        }
      />
      {t('Slicing Pipeline Plugin')} · posSlice {edit.error && <span role="alert">{edit.error.message}</span>}
    </label>
  );
}

function Profiles({ rows, close }: { rows: Profile[]; close: () => void }) {
  const { t } = useT();
  const presets = usePresets().data;
  const save = usePresetArchive();
  const [selected, select] = useState<number[]>([]);
  const [copies, rename] = useState<Record<number, string>>({});
  const nameAt = (i: number) => (copies[i] ?? rows[i]!.name).trim();
  if (!presets) return null;
  const groups = [presets.printer, presets.print, presets.filament];
  const existing = new Set(groups.flatMap((g) => g.presets.map((p) => p.name)));
  const dirty = new Set(groups.filter((g) => g.dirty).flatMap((g) => g.selected));
  const blocked = (name: string) => !name || existing.has(name) || dirty.has(name) || /[\\/]/.test(name);
  const choices = selected.filter((n) => !blocked(nameAt(n)));
  return (
    <fieldset>
      <legend>{t('Sync Presets')}</legend>
      {dirty.size > 0 && (
        <p role="alert">
          {t('Unsaved Changes')} · {[...dirty].join(', ')}
        </p>
      )}
      {rows.map((r, i) => (
        <div key={i}>
          <label>
            <input
              type="checkbox"
              disabled={blocked(nameAt(i)) || save.isPending || !!dirty.size}
              checked={choices.includes(i)}
              onChange={(e) => select(e.target.checked ? [...selected, i] : selected.filter((n) => n !== i))}
            />
            {r.name}{' '}
            {dirty.has(r.name) ? t('Unsaved Changes') : existing.has(r.name) ? t('Keep existing') : ''}
          </label>
          {existing.has(r.name) && (
            <label>
              {t('Save as')}
              <input
                value={copies[i] ?? r.name}
                onChange={(event) => rename({ ...copies, [i]: event.target.value })}
              />
            </label>
          )}
          <details>
            <summary>{t('Settings')}</summary>
            <pre>{JSON.stringify(r, null, 2)}</pre>
          </details>
        </div>
      ))}
      {!rows.length && t('No results')}
      <div>
        <button
          disabled={
            save.isPending ||
            !!dirty.size ||
            !choices.length ||
            new Set(choices.map(nameAt)).size !== choices.length
          }
          onClick={() => {
            const entries = Object.fromEntries(
              choices.map((i) => {
                const profile: Profile = { ...rows[i]!, name: nameAt(i), from: 'User' };
                for (const key of ['print_settings_id', 'printer_settings_id', 'filament_settings_id']) {
                  if (key in profile)
                    profile[key] = Array.isArray(profile[key]) ? [profile.name] : profile.name;
                }
                return [i + '.json', strToU8(JSON.stringify(profile))];
              }),
            );
            save.mutate([new File([new Uint8Array(zipSync(entries))], 'profiles.zip')]);
          }}
        >
          {t('Import')} ({choices.length})
        </button>
        <button disabled={save.isPending} onClick={close}>
          {t('Close')}
        </button>
      </div>
      {save.error && <p role="alert">{save.error.message}</p>}
      {save.data && (
        <p role="status">
          {t('Imported %s, skipped %s', String(save.data.imported), String(save.data.skipped))}
        </p>
      )}
    </fieldset>
  );
}

type Frame = ComponentType<{ name: string; html: string; plugin?: string }>;
export function Extensions({ Page, expanded }: { Page: Frame; expanded?: boolean }) {
  const { t } = useT();
  const inventory = useExtensions();
  const [review, show] = useState<ExtensionResult>();
  const [session, connect] = useState<string>();
  useEffect(
    () => () => {
      if (session) void extension({ action: 'disconnect', session }).catch(() => undefined);
    },
    [session],
  );
  const [subscriptions, update] = useState<Subscription[]>();
  const [profiles, compare] = useState<Profile[]>();
  const [output, display] = useState<{ id: string; name: string; result: ExtensionResult }>();
  const [keep, retain] = useState(true);
  const [remove, confirm] = useState<string>();
  const [offline, setOffline] = useState(false);
  const task = useMutation({
    mutationFn: async (fn: () => Promise<void>) => fn(),
    onError: (e) => {
      if (e.message === 'expired') {
        connect(undefined);
        update(undefined);
        compare(undefined);
      }
    },
  });
  const busy = task.isPending;
  const list = inventory.data?.plugins ?? [];
  async function refresh(key: string) {
    try {
      update((await extension({ action: 'subscriptions', session: key })).subscriptions);
      setOffline(false);
    } catch (e) {
      setOffline(true);
      throw e;
    }
  }
  function change(body: Parameters<typeof extension>[0]) {
    task.mutate(async () => {
      await extension(body);
      show(undefined);
      display(undefined);
      confirm(undefined);
      await inventory.refetch();
    });
  }
  function status(plugin: Plugin) {
    if (!plugin.source) return t('Local');
    if (!subscriptions || offline) return 'Orca Cloud';
    const sub = subscriptions.find((s) => s.id === plugin.source);
    return !sub ? t('Orphaned') : sub.version !== plugin.version ? t('Update available') : t('Subscribed');
  }
  if (inventory.isPending) return null;
  if (inventory.data?.disabled) return <p>{t('Extension manager disabled by operator.')}</p>;
  if (inventory.isError) return <p>{t('Page worker unavailable.')}</p>;
  const info = review?.review;
  return (
    <details className="extensions" open={expanded || undefined}>
      <summary>{t('Manage plugins')} · Orca Cloud</summary>
      <fieldset disabled={busy}>
        <label>
          {t('Install')} (.py / .whl)
          <input
            type="file"
            accept=".py,.whl"
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = '';
              if (!file) return;
              show(undefined);
              task.mutate(async () => {
                if (file.size > 8 * 1024 * 1024) throw new Error();
                const payload = await new Promise<string>((resolve, reject) => {
                  const reader = new FileReader();
                  reader.onload = () => resolve(String(reader.result).split(',')[1]!);
                  reader.onerror = reject;
                  reader.readAsDataURL(file);
                });
                show(await extension({ action: 'preview', payload }));
              });
            }}
          />
        </label>
        <small>{t('Credentials are used for this session only.')}</small>
        {!session ? (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const form = e.currentTarget;
              const token = String(new FormData(form).get('token')).trim();
              form.reset();
              task.mutate(async () => {
                const result = await extension({ action: 'connect', token });
                if (!result.session) throw new Error();
                connect(result.session);
                await refresh(result.session);
              });
            }}
          >
            <label>
              Orca Cloud · {t('Access token')}
              <input
                type="password"
                autoComplete="off"
                disabled={!window.isSecureContext}
                name="token"
                required
              />
            </label>
            <button disabled={!window.isSecureContext}>{t('Sign in')}</button>
          </form>
        ) : (
          <>
            <div>
              <button onClick={() => task.mutate(() => refresh(session))}>{t('Refresh')}</button>
              <button
                onClick={() =>
                  task.mutate(async () => {
                    compare((await extension({ action: 'pull', session })).profiles);
                  })
                }
              >
                {t('Sync Presets')}
              </button>
              <button
                onClick={() =>
                  task.mutate(async () => {
                    connect(undefined);
                    update(undefined);
                    compare(undefined);
                    show(undefined);
                  })
                }
              >
                {t('Disconnect')}
              </button>
            </div>
            {offline && <span>{t('Offline')}</span>}
            {subscriptions?.map((s) => (
              <div key={s.id}>
                {s.name} · {s.version}
                <button
                  disabled={offline}
                  onClick={() =>
                    task.mutate(async () =>
                      show(await extension({ action: 'download', session, source: s.id })),
                    )
                  }
                >
                  {t('Review')}
                </button>
                <button
                  disabled={offline}
                  onClick={() =>
                    task.mutate(async () => {
                      await extension({ action: 'unsubscribe', session, source: s.id });
                      await refresh(session);
                    })
                  }
                >
                  {t('Unsubscribe')}
                </button>
              </div>
            ))}
            {profiles && <Profiles rows={profiles} close={() => compare(undefined)} />}
          </>
        )}
        {info && (
          <fieldset>
            <legend>
              {info.name} · {info.version}
            </legend>
            <small>SHA-256 · {info.digest}</small>
            <p>{info.kinds.join(', ')}</p>
            <p>
              {t('Permissions')} · {info.permissions.join(', ') || t('Private storage only')}
            </p>
            <p>
              {t('Dependencies')} · {info.dependencies.join(', ') || '—'}
            </p>
            {info.blocked.length > 0 && (
              <p role="alert">
                {t('Unsupported')} · {info.blocked.join(', ')}
              </p>
            )}
            <button
              disabled={!!info.blocked.length}
              onClick={() => change({ action: 'install', ticket: review.ticket, approve: info.digest })}
            >
              {t('Approve and install')}
            </button>
            <button onClick={() => show(undefined)}>{t('Cancel')}</button>
          </fieldset>
        )}
        {list.map((p) => (
          <fieldset key={p.id + p.digest}>
            <legend>
              {p.name} · {p.version} · {status(p)}
            </legend>
            <div>
              <button onClick={() => change({ action: p.enabled ? 'disable' : 'enable', id: p.id })}>
                {p.enabled ? t('Disable') : t('Enable')}
              </button>
              {remove !== p.id ? (
                <button onClick={() => confirm(p.id)}>{t('Uninstall')}</button>
              ) : (
                <>
                  <label>
                    <input type="checkbox" checked={keep} onChange={(e) => retain(e.target.checked)} />
                    {t('Keep settings')}
                  </label>
                  <button onClick={() => change({ action: 'uninstall', id: p.id, keep })}>
                    {t('Confirm')}
                  </button>
                  <button onClick={() => confirm(undefined)}>{t('Cancel')}</button>
                </>
              )}
            </div>
            {p.capabilities.map((c) => (
              <details key={c.name}>
                <summary>
                  {c.kind} · {c.name}
                </summary>
                {p.enabled && (
                  <>
                    {c.kind === 'Pipeline' && <Hook name={c.name} />}
                    {c.assets.map((file) => (
                      <p key={file}>{file}</p>
                    ))}
                    {(c.kind === 'Script' || c.kind === 'Page') && (
                      <button
                        onClick={() =>
                          task.mutate(async () =>
                            display({
                              id: p.id,
                              name: c.name,
                              result: await extension({ action: 'run', id: p.id, name: c.name }),
                            }),
                          )
                        }
                      >
                        {c.kind === 'Script' ? t('Run script') : t('Open')}
                      </button>
                    )}
                    {output?.id === p.id &&
                      output.name === c.name &&
                      (output.result.html ? (
                        <Page plugin={p.id} name={c.name} html={output.result.html} />
                      ) : (
                        <p role="status">{output.result.message || output.result.status}</p>
                      ))}
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        const raw = String(new FormData(e.currentTarget).get('config'));
                        task.mutate(async () => {
                          await extension({
                            action: 'configure',
                            id: p.id,
                            config: { [c.name]: JSON.parse(raw) },
                          });
                          await inventory.refetch();
                        });
                      }}
                    >
                      <label>
                        {t('Settings')} · JSON
                        <textarea name="config" defaultValue={JSON.stringify(c.config, null, 2)} />
                      </label>
                      <button>{t('Save')}</button>
                    </form>
                  </>
                )}
              </details>
            ))}
          </fieldset>
        ))}
      </fieldset>
      {busy && <p role="status">{t('Loading')}…</p>}
      {task.error && (
        <p role="alert">
          {task.error.message === 'expired'
            ? t('Sign in again.')
            : t('Operation failed. Check dependencies and permissions.')}
        </p>
      )}
    </details>
  );
}
