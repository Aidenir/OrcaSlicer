import { BackgroundAlerts } from './BackgroundAlerts';
import { PrinterInterfaces } from './PrinterInterfaces';
import { PrintJobs, SkipObjects } from './PrintJobs';
import { useWithCloud, isCloud } from './elegooLink';
import { amsSlotLabel, trayInk } from '../prepare/ams';
import { FirmwareRefresh } from './BambuSettings';
import { CentauriFiles } from './CentauriFiles';
import { PrinterFiles } from './PrinterFiles';
import { useMutation, useQuery } from '@tanstack/react-query';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { api, unwrap } from '../api/client';
import type { operations } from '../api/schema.gen';
import { useT } from '../i18n/store';
import { shortTime } from '../prepare/time';
import { Icon } from '../ui/Icon';
import { StorageBrowser } from './StorageBrowser';
import { devicesKey, type Devices } from './state';
import { DeviceControls } from './DeviceControls';
import { PrinterSetup } from './PrinterSetup';
import './device.css';
import './controls.css';

type Action = operations['controlBambuReplay']['requestBody']['content']['application/json']['action'];

function Notifications({ device }: { device: Devices[number] }) {
  const { t } = useT();
  const [enabled, setEnabled] = useState(false);
  const [denied, setDenied] = useState(false);
  const status = device.state.gcode_state;
  const previous = useRef(status);
  useEffect(() => {
    const changed = status !== previous.current;
    previous.current = status;
    if (!changed || !enabled || (status !== 'FINISH' && status !== 'FAILED')) return;
    try {
      new Notification((device.simulated ? t('Simulation') + ' · ' : '') + (device.name ?? device.model_id), {
        body: status === 'FINISH' ? t('Print finished') : t('Print failed'),
      });
    } catch {
      console.warn('The browser could not display the print notification.');
    }
  }, [status, enabled, device, t]);
  if (!('Notification' in window) || !window.isSecureContext) return null;
  if (denied) return <small>{t('Browser notifications unavailable.')}</small>;
  return (
    <label>
      <input
        type="checkbox"
        checked={enabled}
        onChange={async (event) => {
          if (!event.target.checked) {
            setEnabled(false);
            return;
          }
          try {
            const granted = await Notification.requestPermission();
            setEnabled(granted === 'granted');
            setDenied(granted === 'denied');
          } catch {
            setDenied(true);
          }
        }}
      />{' '}
      {t('Notify when a print finishes or fails while this tab is open')}
    </label>
  );
}

function PrinterAlerts({ device, showEmpty = false }: { device: Devices[number]; showEmpty?: boolean }) {
  const { t } = useT();
  const { state } = device;
  if (!state.print_error && !state.hms?.length)
    return showEmpty ? (
      <section>
        <h2>{t('Assistant(HMS)')}</h2>
        <p>
          {state.connection && state.connection !== 'online'
            ? t('Waiting for printer reports')
            : t('No printer alerts reported.')}
        </p>
      </section>
    ) : null;
  return (
    <section id="printer-alerts" role="alert">
      <h2>{t('Printer alerts')}</h2>
      {!!state.print_error && (
        <p>
          {t('Print error')} · {state.print_error.toString(16).padStart(8, '0').toUpperCase()}
        </p>
      )}
      {state.hms?.map((alert, index) => (
        <p key={index}>
          <code>{alert.code}</code> {alert.message}
        </p>
      ))}
    </section>
  );
}

function Monitor({
  device,
  refresh,
  children,
}: {
  device: Devices[number];
  refresh: () => void;
  children?: ReactNode;
}) {
  const { t } = useT();
  const { state, revision, model_id: model, simulated } = device;
  const [missing, setMissing] = useState(false);
  const control = useMutation({
    mutationFn: (action: Action) => unwrap(api.POST('/api/v1/bambu/replay', { body: { action, revision } })),
    onSettled: refresh,
    retry: false,
  });
  const labels: Record<string, string> = {
    IDLE: t('Idle'),
    PREPARE: t('Preparing'),
    RUNNING: t('Printing'),
    PAUSE: t('Paused'),
    FINISH: t('Finished'),
    FAILED: t('Failed'),
    STOPPED: t('Stopped'),
  };
  const status = state.gcode_state ?? '';
  const row = state.uploads?.find((item) => item.thumbnail && item.name === state.uploaded_name);
  const playing = status === 'RUNNING' || status === 'PREPARE';
  const actions: Action[] = playing
    ? ['pause', 'stop']
    : status === 'PAUSE'
      ? ['resume', 'stop']
      : ['restart'];
  const actionLabels = {
    pause: t('Pause'),
    resume: t('Resume'),
    stop: t('Stop'),
    restart: t('Restart simulation'),
  };
  const sensors = [
    [t('Nozzle'), 'monitor_nozzle_temp', state.nozzle_temper, state.nozzle_target_temper],
    [t('Bed'), 'monitor_bed_temp', state.bed_temper, state.bed_target_temper],
    [t('Chamber'), 'monitor_frame_temp', state.chamber_temper, undefined],
  ] as const;
  const connectionLabels = {
    connecting: t('Connecting...'),
    waiting: t('Waiting for printer reports'),
    online: t('Online'),
    offline: t('Offline'),
    refused: t('Connection refused'),
  };
  return (
    <>
      {state.connection === 'refused' && (
        <section role="alert">
          {t(
            'The printer refused LAN access. Check the access code and firmware permissions, then restart the monitor.',
          )}
        </section>
      )}
      {state.connection === 'offline' && (
        <section role="alert">
          {t(
            'No printer reports. Check LAN connectivity, the printer serial and the trusted certificate. Retrying automatically.',
          )}
        </section>
      )}
      <section className="progress-panel">
        {device.controls && <h2>{t('Printing progress')}</h2>}
        <div className="device-overview">
          {row && (
            <img
              key={row.slice}
              width={90}
              height={90}
              alt={t('Plate') + ' ' + (row.plate + 1)}
              onError={(e) => {
                e.currentTarget.hidden = true;
              }}
              src={
                import.meta.env.BASE_URL +
                'api/v1/projects/' +
                encodeURIComponent(row.project) +
                '/plates/' +
                (row.plate + 1) +
                '/sliced/' +
                encodeURIComponent(row.slice) +
                '/thumbnail'
              }
            />
          )}
          {!row && !missing && device.transport !== 'moonraker' && device.transport !== 'centauri' && (
            <img
              className="device-model"
              src={'/api/v1/bambu/models/' + encodeURIComponent(model) + '/image'}
              alt=""
              onError={() => setMissing(true)}
            />
          )}
          <div className="device-job">
            {state.uploaded_name && (playing || status === 'PAUSE') && (
              <strong className="job-name" title={state.uploaded_name}>
                {state.uploaded_name}
              </strong>
            )}
            <div className="device-heading">
              <h2>
                {state.connection && state.connection !== 'online'
                  ? connectionLabels[state.connection]
                  : (labels[status] ?? (status || t('Waiting for status')))}
              </h2>
              <strong>{state.percent === undefined ? '—' : state.percent + '%'}</strong>
            </div>
            <progress value={state.percent ?? 0} max={100} aria-label={t('Print progress')} />
            <div className="device-heading">
              <span>
                {t('Layer')} {state.layer_num ?? '—'} / {state.total_layer_num ?? '—'}
              </span>
              <span>
                {t('Remaining time')} ·{' '}
                {state.remaining_seconds === undefined ? '—' : shortTime(state.remaining_seconds)}
              </span>
            </div>
            {simulated && (
              <div className="device-actions">
                {actions.map((action) => (
                  <button
                    type="button"
                    className={'preset-dialog-button' + (action === 'stop' ? '' : ' preset-dialog-primary')}
                    key={action}
                    disabled={control.isPending}
                    onClick={() => control.mutate(action)}
                  >
                    {actionLabels[action]}
                  </button>
                ))}
              </div>
            )}
            {control.error && <p role="alert">{control.error.message}</p>}
          </div>
          {children}
        </div>
      </section>
      {(state.wifi_dbm != null || state.speed_percent != null || state.stage != null || state.firmware) && (
        <div className="device-readings">
          {state.wifi_dbm != null && (
            <span>
              {t('Wi-Fi')} · {state.wifi_dbm} dBm
            </span>
          )}
          {state.speed_percent != null && (
            <span>
              {t('Speed')} · {state.speed_percent}%
            </span>
          )}
          {state.stage != null && (
            <span>
              {t('Stage')} · {state.stage}
            </span>
          )}
          {state.firmware && (
            <span>
              {t('Firmware')} · {state.firmware}
            </span>
          )}
        </div>
      )}
      {device.controls &&
        ['direct', 'plugin'].includes(device.transport ?? '') &&
        state.connection === 'online' &&
        state.uploaded_name &&
        (status === 'RUNNING' || status === 'PAUSE') && (
          <SkipObjects key={state.uploaded_name} device={device} />
        )}
      <PrinterAlerts device={device} />
      {!device.controls && (
        <section>
          <h2>{t('Temperature')}</h2>
          <div className="device-sensors">
            {sensors.map(([name, icon, actual, target]) => (
              <div key={icon}>
                <Icon name={icon} size={32} />
                <div>
                  {name}
                  {icon === 'monitor_nozzle_temp' && state.nozzle_diameter
                    ? ' · ' + state.nozzle_diameter + ' mm'
                    : ''}
                  <strong>
                    {actual ?? '—'}
                    {target !== undefined && <small> / {target}</small>} °C
                  </strong>
                </div>
              </div>
            ))}
          </div>
        </section>
      )}
      {!device.controls && device.transport !== 'moonraker' && device.transport !== 'centauri' && (
        <Filament device={device} />
      )}
    </>
  );
}

function Filament({
  device,
  selected,
  select,
}: {
  device: Devices[number];
  selected?: string;
  select?: (slot: string) => void;
}) {
  const { t } = useT();
  const { state } = device;
  const units = [
    ...new Set([
      ...(state.ams_units ?? []).map((unit) => unit.id),
      ...(state.slots ?? []).map((slot) => Math.floor(slot.slot / 4)),
    ]),
  ];
  return (
    <section>
      <h2>{t('Filament')}</h2>
      {!units.length && <p>{t('No loaded AMS slots reported.')}</p>}
      {state.active_tray === 254 && <p>{t('External spool active')}</p>}
      {units.map((unit) => {
        const info = state.ams_units?.find((row) => row.id === unit);
        return (
          <div key={unit}>
            <h3>
              {unit >= 128 ? 'AMS HT ' + (unit - 127) : 'AMS ' + (unit + 1)}
              {info?.temp !== undefined && <small> · {info.temp} °C</small>}
              {info?.humidity_raw !== undefined ? (
                <small>
                  {' '}
                  · {t('Humidity')} {info.humidity_raw}%
                </small>
              ) : (
                info?.humidity !== undefined && (
                  <small>
                    {' '}
                    · {t('Humidity level')} {info.humidity}
                  </small>
                )
              )}
            </h3>
            <div className="device-trays">
              {(unit >= 128 ? [0] : [0, 1, 2, 3]).map((offset) => {
                const slot = state.slots?.find((s) => s.slot === unit * 4 + offset);
                return (
                  <div
                    key={offset}
                    className={slot && selected === String(slot.slot) ? 'selected-tray' : undefined}
                  >
                    {slot && select && (
                      <button
                        className="slot-hit"
                        aria-label={t('Select AMS slot %s', amsSlotLabel(slot.slot))}
                        aria-pressed={selected === String(slot.slot)}
                        onClick={() => select(String(slot.slot))}
                      />
                    )}
                    {slot && state.active_tray === (unit >= 128 ? unit : slot.slot) && (
                      <small>{t('Active')}</small>
                    )}
                    <span
                      className="device-spool"
                      style={{ backgroundColor: slot?.color, color: trayInk(slot?.color) }}
                    >
                      {device.controls && <strong>{slot?.type ?? '—'}</strong>}
                    </span>
                    <div>
                      {amsSlotLabel(unit * 4 + offset)}
                      {!device.controls && <strong>{slot?.type ?? '—'}</strong>}
                    </div>
                    {slot?.remaining !== undefined && <span>{slot.remaining}%</span>}
                  </div>
                );
              })}
            </div>
          </div>
        );
      })}
    </section>
  );
}

export function DevicePage() {
  const { t } = useT();
  const destinations = {
    status: t('Status'),
    storage: t('Storage'),
    jobs: t('Print jobs'),
    update: t('Update'),
    hms: t('Assistant(HMS)'),
  };
  const [view, setView] = useState<keyof typeof destinations>('status');
  const [selected, setSelected] = useState<string | undefined>(() => window.history.state?.device);
  const devices = useQuery({
    queryKey: devicesKey,
    queryFn: ({ signal }) => unwrap(api.GET('/api/v1/bambu/devices', { signal })),
    retry: false,
    refetchInterval: 15000,
  });
  const plugins = useQuery({
    queryKey: ['bambu-plugin'],
    queryFn: ({ signal }) => unwrap(api.GET('/api/v1/bambu/plugin', { signal })),
    retry: false,
  });
  const pluginSeries = plugins.data?.find((p) => p.files.length)?.series;
  const all = useWithCloud(devices.data);
  const device = all.find((row) => row.id === selected) ?? all[0];
  return (
    <div className={device?.controls ? 'device-page managed' : 'device-page'}>
      <div className="device-layout">
        <aside>
          <PrinterSetup
            devices={all}
            select={(id) => {
              setSelected(id);
              setView('status');
            }}
            device={device}
            refresh={(id) => {
              setSelected(id);
              setView('status');
              void devices.refetch();
              void plugins.refetch();
            }}
          />
          <PrinterInterfaces />
          <nav className="device-nav" aria-label={t('Device')}>
            {(Object.keys(destinations) as (keyof typeof destinations)[]).map((key) =>
              key === 'jobs' &&
              (!device?.controls || !['direct', 'plugin'].includes(device.transport ?? '')) ? null : (
                <button
                  key={key}
                  aria-label={destinations[key]}
                  aria-current={view === key ? 'page' : undefined}
                  onClick={() => setView(key)}
                >
                  {destinations[key]}
                </button>
              ),
            )}
          </nav>
          <details className="plugin-info">
            <summary>
              {t('Network plug-in')}{' '}
              {pluginSeries ? 'v' + pluginSeries : plugins.data ? t('Not installed') : '—'}
            </summary>
            {plugins.error && <p>{plugins.error.message}</p>}
            {plugins.data?.map((p) => (
              <p key={p.series}>
                {p.series} · {p.files.length ? p.files.join(', ') : t('No files found')}
              </p>
            ))}
            <small>
              {t('These files are on the server. Select the plug-in when adding a printer to use it.')}
            </small>
          </details>
        </aside>
        <div className="device-body">
          {devices.isPending && <p>{t('Loading')}…</p>}
          {devices.error && (
            <p role="alert">
              {devices.error.message}{' '}
              <button type="button" onClick={() => void devices.refetch()}>
                {t('Retry')}
              </button>
            </p>
          )}
          {view === 'jobs' && device && <PrintJobs key={device.id} device={device} />}
          {view === 'storage' ? (
            device?.transport === 'centauri' && device.controls ? (
              <CentauriFiles device={device} key={device.id} />
            ) : device?.controls && (device.transport === 'direct' || device.transport === 'plugin') ? (
              <PrinterFiles uploads={device.state.uploads} key={'files-' + device.id} id={device.id} />
            ) : (
              <StorageBrowser />
            )
          ) : !device && view !== 'status' ? (
            <section>{t('No printer')}</section>
          ) : null}
          {device && view === 'update' && (
            <section>
              <h2>{t('Update')}</h2>
              <p>{device.name ?? device.model_id}</p>
              <p>
                {t('Firmware')} · {device.state.firmware ?? t('Not reported')}
              </p>
              {device.controls && (device.transport === 'direct' || device.transport === 'plugin') && (
                <FirmwareRefresh key={device.id} device={device} />
              )}
              <p>{t('Use the printer screen to check for firmware updates.')}</p>
            </section>
          )}
          {device && view === 'hms' && <PrinterAlerts device={device} showEmpty />}
          {view === 'status' && devices.data && !device && (
            <section className="device-empty">
              <Icon name="monitor_none_printer" size={96} />
              <h2>{t('No printer status available')}</h2>
              <p>
                {t(
                  'Use Bind with Access Code to monitor a LAN printer. If the option is missing, enable --bambu-printers on the server.',
                )}
              </p>
              <p>{t('Storage-only connections do not report printer status.')}</p>
            </section>
          )}
          {view === 'status' && device && (
            <>
              <div className="device-heading">
                <h1>{device.name ?? device.model_id}</h1>
                <strong>
                  {isCloud(device.id)
                    ? 'Elegoo Cloud'
                    : device.simulated
                      ? t('Simulation')
                      : device.transport === 'moonraker'
                        ? 'Klipper / Moonraker'
                        : device.transport === 'centauri'
                          ? 'Elegoo Centauri Carbon 2'
                          : device.controls
                            ? t('LAN')
                            : t('LAN') + ' · ' + t('Read only')}
                </strong>
              </div>
              {device.controls ? (
                <DeviceControls
                  key={device.id}
                  device={device}
                  refresh={() => void devices.refetch()}
                  filament={(selected, select) => (
                    <Filament device={device} selected={selected} select={select} />
                  )}
                >
                  {(actions) => (
                    <Monitor device={device} refresh={() => void devices.refetch()}>
                      {actions}
                    </Monitor>
                  )}
                </DeviceControls>
              ) : (
                <Monitor key={device.id} device={device} refresh={() => void devices.refetch()} />
              )}
            </>
          )}
          {device && <Notifications key={'notifications-' + device.id} device={device} />}
          {device && !device.simulated && <BackgroundAlerts key={device.id} device={device.id} />}
        </div>
      </div>
    </div>
  );
}
