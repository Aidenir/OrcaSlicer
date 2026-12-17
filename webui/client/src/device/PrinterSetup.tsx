import { isCloud, disconnectCloud } from './elegooLink';
import { ElegooCloud } from './ElegooCloud';
import { WindowTitle } from '../ui/WindowTitle';
import { useQuery } from '@tanstack/react-query';
import { useRef, useState } from 'react';
import { api, ApiError, unwrap } from '../api/client';
import { useT } from '../i18n/store';
import { Icon } from '../ui/Icon';
import type { Devices } from './state';

export function PrinterSetup({
  device,
  devices,
  select,
  refresh,
}: {
  device?: Devices[number];
  devices: Devices;
  select: (id: string) => void;
  refresh: (id?: string) => void;
}) {
  const { t } = useT();
  const picker = useRef<HTMLDetailsElement>(null);
  const dialog = useRef<HTMLDialogElement>(null);
  const [editing, setEditing] = useState<{ id: string; name?: string }>();
  const [open, setOpen] = useState(false);
  const [transport, setTransport] = useState<'direct' | 'plugin' | 'centauri' | 'moonraker' | 'cloud'>(
    'direct',
  );
  const cloud = transport === 'cloud';
  const plugin = transport === 'plugin';
  const moon = transport === 'moonraker';
  const centauri = transport === 'centauri';
  const [updated, setUpdated] = useState(false);
  async function updatePlugin() {
    if (
      !window.confirm(
        t('Download and install the latest compatible Bambu Network Plug-in under the Bambu Lab terms?'),
      )
    )
      return;
    setBusy(true);
    setError('');
    try {
      await unwrap(api.POST('/api/v1/bambu/install', { body: { consent: true, update: true } }));
      setUpdated(true);
    } catch {
      setError(t('Plugin update failed.'));
    } finally {
      setBusy(false);
    }
  }
  const [manual, setManual] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const presets = useQuery({
    queryKey: ['physical-printers'],
    queryFn: () => unwrap(api.GET('/api/v1/printers/physical')),
    enabled: open && moon,
    retry: false,
    gcTime: 0,
  });
  const bonjour = useQuery({
    queryKey: ['moonraker-discover'],
    queryFn: ({ signal }) => unwrap(api.POST('/api/v1/printers/discover', { body: {}, signal })),
    enabled: open && moon,
    refetchOnWindowFocus: false,
    retry: false,
    gcTime: 0,
  });
  const discover = useQuery({
    queryKey: ['bambu-discover'],
    queryFn: () => unwrap(api.POST('/api/v1/bambu/discover', { body: {} })),
    enabled: open && (transport === 'direct' || plugin),
    retry: false,
    gcTime: 0,
  });
  const setup = useQuery({
    queryKey: ['bambu-setup'],
    queryFn: ({ signal }) => unwrap(api.GET('/api/v1/bambu/setup', { signal })),
    retry: false,
  });
  const models = useQuery({
    queryKey: ['bambu-models'],
    queryFn: ({ signal }) => unwrap(api.GET('/api/v1/bambu/models', { signal })),
    enabled: open && manual,
    select: (rows) => [...rows].sort((a, b) => a.display_name.localeCompare(b.display_name)),
  });
  const enabled = setup.data?.enabled;
  const install = plugin && !setup.data?.installed;

  async function add(form: HTMLFormElement, physical?: string) {
    if (transport === 'cloud') return;
    setBusy(true);
    setError('');
    const fields = new FormData(form);
    try {
      if (install) {
        await unwrap(api.POST('/api/v1/bambu/install', { body: { consent: true } }));
        await setup.refetch();
      }
      // Keep secrets in the form only. Never put them into the query cache.
      const value = (key: string) => String(fields.get(key) ?? '').trim();
      const { id } = await unwrap(
        api.POST('/api/v1/bambu/printers', {
          body: physical
            ? { physical, replace: editing?.id }
            : {
                replace: editing?.id,
                name: value('name'),
                model_id: value('model'),
                ip: value('ip'),
                serial: value('serial'),
                access_code: value('code'),
                ...(moon ? { port: Number(value('port')) } : {}),
                transport,
              },
        }),
      );
      dialog.current?.close();
      refresh(id);
    } catch (e) {
      if (e instanceof ApiError && e.code === 'identify_failed') {
        setManual(true);
        setError(
          t('Could not identify the printer. Check the IP address or enter the model and serial number.'),
        );
      } else if (e instanceof ApiError && e.code === 'connection_failed' && centauri)
        setError(
          t('Could not reach the printer. Check the IP address and access code, and that LAN mode is on.'),
        );
      else if (editing && e instanceof ApiError && e.code === 'invalid_printer')
        setError(t('Use the same address, port and protocol to update this printer.'));
      else if (e instanceof ApiError && e.code === 'duplicate_printer')
        setError(t('This printer is already saved.'));
      else if (e instanceof ApiError && e.code === 'install_failed')
        setError(t('Plugin installation failed. Retry or choose Direct LAN.'));
      else setError(t('Could not save the printer. Check the connection details and try again.'));
    } finally {
      setBusy(false);
    }
  }
  async function remove(id: string) {
    if (!window.confirm(t('Remove this printer and its saved access code from the server?'))) return;
    setBusy(true);
    setError('');
    try {
      await unwrap(api.DELETE('/api/v1/bambu/printers/{id}', { params: { path: { id } } }));
      refresh();
    } catch {
      setError(t('Could not remove the printer.'));
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <div className="printer-bar">
        <details ref={picker} className="printer-menu" key={device?.id}>
          <summary title={t('Printers')}>
            <Icon name="monitor_printer" size={20} />
            <span aria-hidden="true">›</span>
            <span>{device?.name ?? device?.model_id ?? t('No printer')}</span>
          </summary>
          <div className="device-picker">
            {devices.map((row) => (
              <button
                type="button"
                key={row.id}
                aria-pressed={device?.id === row.id}
                onClick={() => {
                  if (picker.current) picker.current.open = false;
                  select(row.id);
                }}
              >
                <Icon name="monitor_printer" size={26} />
                <span>
                  {row.name ?? row.model_id}
                  <small>
                    {isCloud(row.id)
                      ? 'Elegoo Cloud'
                      : row.transport === 'moonraker'
                        ? 'Klipper / Moonraker'
                        : row.transport === 'centauri'
                          ? 'Elegoo Centauri Carbon 2'
                          : row.simulated
                            ? t('Simulation')
                            : row.transport === 'plugin'
                              ? t('Network plugin')
                              : t('LAN') + ' · ' + row.model_id}
                  </small>
                </span>
              </button>
            ))}
          </div>
          {!devices.length && <small>{t('No saved printers.')}</small>}{' '}
          {enabled && isCloud(device?.id) && (
            <button
              type="button"
              onClick={() => {
                void disconnectCloud();
                refresh();
              }}
            >
              {t('Close cloud connection')}
            </button>
          )}
          {enabled && device?.transport === 'moonraker' && (
            <button
              disabled={busy}
              onClick={() => {
                if (picker.current) picker.current.open = false;
                setEditing({ id: device.id, name: device.name });
                setTransport('moonraker');
                setError('');
                setOpen(true);
                dialog.current?.showModal();
              }}
            >
              {t('Edit')} · {device.name ?? 'Moonraker'}
            </button>
          )}
          {enabled && device?.transport && !isCloud(device.id) && (
            <button disabled={busy} onClick={() => void remove(device.id)}>
              {t('Remove printer')}
            </button>
          )}
        </details>
        {enabled && (
          <button
            className="printer-plus"
            aria-label={t('Add printer')}
            title={t('Add printer')}
            disabled={busy}
            onClick={() => {
              if (picker.current) picker.current.open = false;
              setError('');
              void setup.refetch();
              setOpen(true);
              dialog.current?.showModal();
            }}
          >
            <span aria-hidden="true">+</span>
          </button>
        )}
      </div>
      {!open && error && <p role="alert">{error}</p>}
      <dialog
        className="printer-setup"
        aria-labelledby="printer-setup-title"
        ref={dialog}
        onCancel={(event) => {
          if (busy) event.preventDefault();
        }}
        onClose={() => {
          setEditing(undefined);
          setOpen(false);
          setManual(false);
          setTransport('direct');
          setError('');
        }}
      >
        <WindowTitle title={editing ? t('Edit') : t('Add printer')} busy={busy} id="printer-setup-title" />
        {open && (
          <form
            onSubmit={(event) => {
              event.preventDefault();
              void add(event.currentTarget);
            }}
          >
            <label>
              {t('Connection method')}
              <select
                disabled={busy || !!editing}
                value={transport}
                onChange={(event) => {
                  setTransport(event.target.value as typeof transport);
                  setManual(false);
                  setError('');
                }}
              >
                <option value="direct">{t('Direct LAN')}</option>
                <option value="moonraker">Klipper / Moonraker</option>
                <option value="centauri">Elegoo Centauri Carbon 2 (LAN)</option>
                <option value="cloud">Elegoo Cloud</option>
                {setup.data?.plugin && <option value="plugin">{t('Bambu Network Plug-in')}</option>}
              </select>
            </label>
            {cloud ? (
              <ElegooCloud
                select={select}
                busy={busy}
                setBusy={setBusy}
                close={() => dialog.current?.close()}
              />
            ) : (
              <>
                <p>{t('Make sure the printer and Orca server are on the same local network.')}</p>
                {!moon && !centauri && (
                  <details className="printer-help" open={!plugin && !manual}>
                    <summary>{t("Where to find your printer's IP and Access Code?")}</summary>
                    <img
                      src={import.meta.env.BASE_URL + 'app-icons/access-code.png'}
                      alt={t('Network settings on the printer screen')}
                    />
                  </details>
                )}
                {moon && (
                  <>
                    {presets.isError && <p role="alert">{t('Cannot load physical printer presets.')}</p>}
                    {!!presets.data?.length && (
                      <section>
                        <strong>{t('Physical printer presets')}</strong>
                        {presets.data.map((p) => (
                          <button
                            type="button"
                            className="dialog-button"
                            key={p.name}
                            disabled={busy}
                            onClick={(e) => void add(e.currentTarget.form!, p.name)}
                          >
                            {t('Connect')} · {p.name} · {p.https ? 'https' : 'http'}://{p.ip}:{p.port}
                          </button>
                        ))}
                      </section>
                    )}
                    <div className="control-row">
                      <button
                        type="button"
                        disabled={bonjour.isFetching || busy}
                        onClick={() => void bonjour.refetch()}
                      >
                        {bonjour.isFetching ? t('Searching LAN…') : t('Find printers')}
                      </button>
                      {bonjour.data?.map((row) => (
                        <button
                          type="button"
                          key={row.ip + ':' + row.port}
                          disabled={busy}
                          onClick={(event) => {
                            const form = event.currentTarget.form!;
                            for (const key of ['ip', 'port', 'name'] as const) {
                              (form.elements.namedItem(key) as HTMLInputElement).value = String(
                                row[key],
                              ).slice(0, 80);
                            }
                            (form.elements.namedItem('code') as HTMLInputElement).value = '';
                            setError('');
                          }}
                        >
                          {row.name} · {row.ip}:{row.port}
                        </button>
                      ))}
                      {!bonjour.isFetching && (bonjour.isError || bonjour.data?.length === 0) && (
                        <small>{t('No printers discovered. Enter an IP address manually.')}</small>
                      )}
                    </div>
                    <p>{t('Use a trusted LAN. Manual setup uses unencrypted HTTP.')}</p>
                    <label>
                      {t('Port')}
                      <input name="port" type="number" min={1} max={65535} defaultValue={7125} required />
                    </label>
                  </>
                )}
                {centauri && (
                  <p>
                    {t(
                      'Enable LAN mode, web access and an access code on the printer. No Elegoo account is required for this local connection. Use a trusted network because Centauri LAN connections are unencrypted.',
                    )}
                  </p>
                )}
                {install && (
                  <section>
                    <strong>{t('Install the Bambu Network Plug-in?')}</strong>
                    <p>
                      {t(
                        'Orca will download proprietary software from Bambu Lab and run it on this server. It will have access to your printer credentials.',
                      )}
                    </p>
                    <a href="https://bambulab.com/en/policies/terms" rel="noreferrer" target="_blank">
                      {t('Bambu Lab terms of use')}
                    </a>
                    <label>
                      <input type="checkbox" required disabled={busy} />
                      {t('I agree to the terms and authorize installation on this server.')}
                    </label>
                  </section>
                )}
                {plugin && !install && (
                  <section>
                    <small>
                      {updated
                        ? t('Plug-in updated. Existing workers use the update on restart.')
                        : t('The Bambu Network Plug-in is installed on this server.')}
                    </small>
                    <a href="https://bambulab.com/en/policies/terms" rel="noreferrer" target="_blank">
                      {t('Bambu Lab terms of use')}
                    </a>
                    <button type="button" disabled={busy || updated} onClick={() => void updatePlugin()}>
                      {t('Update plug-in')}
                    </button>
                  </section>
                )}
                {!moon && !centauri && (
                  <div className="control-row">
                    <button
                      type="button"
                      disabled={discover.isFetching}
                      onClick={() => void discover.refetch()}
                    >
                      {discover.isFetching ? t('Searching LAN…') : t('Find printers')}
                    </button>
                    {discover.data?.map((ip) => (
                      <button
                        type="button"
                        key={ip}
                        onClick={(e) => {
                          const input =
                            e.currentTarget.form?.querySelector<HTMLInputElement>('input[name=ip]');
                          if (input) {
                            input.value = ip;
                            setManual(false);
                            setError('');
                          }
                        }}
                      >
                        {ip}
                      </button>
                    ))}
                    {!discover.isFetching && (discover.isError || discover.data?.length === 0) && (
                      <small>{t('No printers discovered. Enter an IP address manually.')}</small>
                    )}
                  </div>
                )}
                <div className="printer-fields">
                  <label>
                    {t('IP address')}
                    <input name="ip" required inputMode="decimal" autoComplete="off" maxLength={15} />
                  </label>
                  <label>
                    {moon ? t('API key (optional)') : t('Access Code')}
                    <input
                      key={moon || centauri ? transport : 'bambu'}
                      name="code"
                      type="password"
                      autoComplete="new-password"
                      required={!moon}
                      minLength={moon ? 0 : centauri ? 1 : 8}
                      maxLength={moon ? 128 : centauri ? 64 : 8}
                    />
                  </label>
                </div>
                <label>
                  {t('Printer name (optional)')}
                  <input name="name" defaultValue={editing?.name} maxLength={80} />
                </label>
                {!moon && !centauri && (
                  <label>
                    <input
                      type="checkbox"
                      checked={manual}
                      disabled={busy}
                      onChange={(event) => setManual(event.target.checked)}
                    />
                    {t('Manual Setup')}
                  </label>
                )}
                {manual && (
                  <>
                    <label>
                      {t('Printer model')}
                      <select name="model" defaultValue="" required>
                        <option value="" disabled>
                          {t('Select a printer model')}
                        </option>
                        {models.data?.map((row) => (
                          <option key={row.model_id} value={row.model_id}>
                            {row.display_name} · {row.model_id}
                          </option>
                        ))}
                      </select>
                    </label>
                    {models.error && <p role="alert">{t('Could not load printer models.')}</p>}
                    <label>
                      {t('Serial number')}
                      <input
                        name="serial"
                        required
                        autoComplete="off"
                        pattern="[A-Za-z0-9]+"
                        maxLength={63}
                      />
                    </label>
                  </>
                )}
                <small>
                  {t(
                    'Use a trusted connection. The server stores the access code in its private data directory.',
                  )}
                </small>
                {error && <p role="alert">{error}</p>}
                <footer>
                  <button type="button" disabled={busy} onClick={() => dialog.current?.close()}>
                    {t('Cancel')}
                  </button>
                  <button
                    className="add-printer"
                    disabled={busy || (manual && !models.data?.length)}
                    type="submit"
                  >
                    {busy
                      ? install
                        ? t('Installing…')
                        : t('Connecting…')
                      : install
                        ? t('Install and connect')
                        : t('Connect')}
                  </button>
                </footer>
              </>
            )}
          </form>
        )}
      </dialog>
    </>
  );
}
