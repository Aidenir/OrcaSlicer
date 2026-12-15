import { useMutation, useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { api, unwrap } from '../api/client';
import type { operations } from '../api/schema.gen';
import { useT } from '../i18n/store';
import { shortTime } from '../prepare/time';
import { Icon } from '../ui/Icon';
import { StorageBrowser } from './StorageBrowser';
import { devicesKey, type Devices } from './state';
import './device.css';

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

function Monitor({ device, refresh }: { device: Devices[number]; refresh: () => void }) {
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
  const units = [...new Set(state.slots?.map((slot) => Math.floor(slot.slot / 4)))];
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
      {state.firmware && (
        <span>
          {t('Firmware')} · {state.firmware}
        </span>
      )}
      <section className="device-overview">
        {!missing && (
          <img
            className="device-model"
            src={'/api/v1/bambu/models/' + encodeURIComponent(model) + '/image'}
            alt=""
            onError={() => setMissing(true)}
          />
        )}
        <div>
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
      </section>
      {(!!state.print_error || !!state.hms?.length) && (
        <section role="alert">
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
      )}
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
      <section>
        <h2>{t('Filament')}</h2>
        {!units.length && <p>{t('No loaded AMS slots reported.')}</p>}
        {units.map((unit) => (
          <div key={unit}>
            <h3>AMS {unit + 1}</h3>
            <div className="device-trays">
              {[0, 1, 2, 3].map((offset) => {
                const slot = state.slots?.find((s) => s.slot === unit * 4 + offset);
                return (
                  <div key={offset}>
                    <span className="device-spool" style={{ backgroundColor: slot?.color }} />
                    <div>
                      {t('Slot')} {offset + 1}
                      <strong>{slot?.type ?? '—'}</strong>
                    </div>
                    {slot?.remaining !== undefined && <span>{slot.remaining}%</span>}
                  </div>
                );
              })}
            </div>
          </div>
        ))}
      </section>
      <Notifications device={device} />
    </>
  );
}

export function DevicePage() {
  const { t } = useT();
  const [selected, setSelected] = useState<string>();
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
  const device = devices.data?.find((row) => row.id === selected) ?? devices.data?.[0];
  return (
    <div className="device-page">
      <div className="device-layout">
        <aside>
          <h2>{t('Printers')}</h2>
          <div className="device-picker">
            {devices.data?.map((row) => (
              <button
                type="button"
                key={row.id}
                aria-pressed={device?.id === row.id}
                onClick={() => setSelected(row.id)}
              >
                <Icon name="monitor_printer" size={26} />
                <span>
                  {row.name ?? row.model_id}
                  <small>
                    {row.simulated ? t('Simulation') : t('LAN')} · {row.model_id}
                  </small>
                </span>
              </button>
            ))}
          </div>
          <details>
            <summary>{t('Network plugin')}</summary>
            {plugins.error && <p>{plugins.error.message}</p>}
            {plugins.data?.map((p) => (
              <p key={p.series}>
                {p.series} · {p.files.length ? p.files.join(', ') : t('No files found')}
              </p>
            ))}
            <small>{t('File inventory only. Loading and compatibility are unverified.')}</small>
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
          {devices.data && !device && (
            <section className="device-empty">
              <Icon name="monitor_none_printer" size={96} />
              <h2>{t('No printer status available')}</h2>
              <p>{t('Use --bambu-monitor for LAN status or --bambu-replay for a simulation.')}</p>
              <p>{t('Storage-only connections do not report printer status.')}</p>
            </section>
          )}
          {device && (
            <>
              <div className="device-heading">
                <h1>{device.name ?? device.model_id}</h1>
                <strong>{device.simulated ? t('Simulation') : t('LAN') + ' · ' + t('Read only')}</strong>
              </div>
              <Monitor key={device.id} device={device} refresh={() => void devices.refetch()} />
            </>
          )}
          <StorageBrowser />
        </div>
      </div>
    </div>
  );
}
