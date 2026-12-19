import { getCloud, isCloud } from './elegooLink';
import { CloudCamera } from './CloudCamera';
import { amsSlotLabel } from '../prepare/ams';
import { BambuSettings } from './BambuSettings';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { usePresets } from '../api/presets';
import { api, unwrap } from '../api/client';
import type { operations } from '../api/schema.gen';
import { Icon } from '../ui/Icon';
import { useT } from '../i18n/store';
import type { Devices } from './state';

type Command = operations['controlPrinter']['requestBody']['content']['application/json'];
type Action = Command['action'];
type Device = Devices[number];

// The preview picture carries the Bambu Lab logo, so only Bambu printers get it.
function Camera({ id, bambu }: { id: string; bambu: boolean }) {
  const { t } = useT();
  const [playing, setPlaying] = useState(false);
  const [failed, setFailed] = useState(false);
  const [hasFrame, setHasFrame] = useState(false);
  const image = useRef<HTMLImageElement>(null);
  useEffect(() => {
    if (!playing) return;
    const controller = new AbortController();
    let retries = 0,
      url = '',
      timer = 0,
      last = Date.now();
    // Allow time for printer TLS, the MQTT certificate chain and the first keyframe.
    const timeout = bambu ? 60000 : 15000;
    const update = async () => {
      try {
        const { response, data } = await api.POST('/api/v1/bambu/printers/{id}/camera', {
          params: { path: { id } },
          headers: { 'Content-Type': 'application/json' },
          parseAs: 'blob',
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        if (response.status === 200 && data instanceof Blob && data.type === 'image/jpeg') {
          retries = 0;
          if (url) URL.revokeObjectURL(url);
          url = URL.createObjectURL(data);
          if (image.current) image.current.src = url;
          last = Date.now();
        } else if (response.status !== 202 || Date.now() - last > timeout) throw new Error();
        timer = window.setTimeout(() => void update(), 180);
      } catch {
        if (controller.signal.aborted) return;
        if (++retries <= 3 && Date.now() - last < timeout) {
          timer = window.setTimeout(() => void update(), retries * 500);
        } else {
          setFailed(true);
          setPlaying(false);
        }
      }
    };
    void update();
    return () => {
      controller.abort();
      window.clearTimeout(timer);
      if (url) URL.revokeObjectURL(url);
    };
  }, [playing, id, bambu]);
  return (
    <section className="live-camera">
      <h2>{t('Camera')}</h2>
      {playing ? (
        <>
          {!hasFrame && <div className="camera-empty">{t('Connecting to camera…')}</div>}
          {/* Hidden until the first frame: an image without one shows as broken. */}
          <img
            className="camera-frame"
            ref={image}
            alt={t('Camera')}
            hidden={!hasFrame}
            onLoad={() => setHasFrame(true)}
          />
        </>
      ) : (
        <button
          className={bambu ? 'camera-preview bambu' : 'camera-preview'}
          aria-label={t('View live video')}
          onClick={() => {
            setFailed(false);
            setHasFrame(false);
            setPlaying(true);
          }}
        >
          <span className="play-video" aria-hidden="true" />
          {!bambu && t('View live video')}
        </button>
      )}
      <div className="camera-bar">
        <button
          onClick={() => {
            setFailed(false);
            setHasFrame(false);
            setPlaying(!playing);
          }}
        >
          {playing ? <span aria-hidden="true">■</span> : <Icon name="monitor_play" size={18} />}
          {playing ? t('Close camera') : t('Open camera')}
        </button>
      </div>
      {failed && (
        <p role="alert">{t('Camera unavailable. Check LAN streaming and the printer connection.')}</p>
      )}
    </section>
  );
}

export function DeviceControls({
  device,
  refresh,
  children,
  filament,
}: {
  device: Device;
  refresh: () => void;
  children: (actions: ReactNode) => ReactNode;
  filament: (selected: string, select: (slot: string) => void) => ReactNode;
}) {
  const { t } = useT();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [step, setStep] = useState(1);
  const presets = usePresets();
  const [slot, setSlot] = useState<string>('');
  const [jogConfirmed, setJogConfirmed] = useState(false);
  const { id, revision, state, controls } = device;

  const cc = device.transport === 'centauri';
  const moon = device.transport === 'moonraker';
  const online = state.connection === 'online';
  const idle =
    online && (state.gcode_state === 'IDLE' || state.gcode_state === 'FINISH') && !state.print_error;
  if (!idle && jogConfirmed) setJogConfirmed(false);
  if (!controls) return null;
  const paused = state.gcode_state === 'PAUSE';
  const running = state.gcode_state === 'RUNNING' || state.gcode_state === 'PREPARE';
  const send = async (
    action: Action,
    value?: number,
    confirmation?: string,
    options?: Pick<Command, 'module' | 'sensitivity' | 'preset' | 'color'>,
  ) => {
    if (!online || busy || (confirmation && !window.confirm(confirmation))) return;
    setBusy(true);
    setError('');
    try {
      if (isCloud(id)) await getCloud(id).control({ action, revision, value, ...options });
      else
        await unwrap(
          api.POST('/api/v1/bambu/printers/{id}/command', {
            params: { path: { id } },
            body: { action, revision, value, ...options },
          }),
        );
    } catch (e) {
      setError(e instanceof Error ? e.message : t('Unable to send command.'));
      refresh();
    } finally {
      setBusy(false);
    }
  };
  const temperatures = [
    ['nozzle', t('Nozzle'), state.nozzle_target_temper, state.nozzle_temper, 'monitor_nozzle_temp'],
    ['bed', t('Bed'), state.bed_target_temper, state.bed_temper, 'monitor_bed_temp'],
    ['chamber', t('Chamber'), state.chamber_target_temper, state.chamber_temper, 'monitor_frame_temp'],
  ] as const;
  const fans = [
    ['part', t('Part fan'), state.part_fan],
    ['aux', t('Auxiliary fan'), state.aux_fan],
    ['exhaust', t('Chamber fan'), state.exhaust_fan],
  ] as const;
  const jog = (axis: 'X' | 'Y' | 'Z', distance: number) => {
    if (!jogConfirmed) {
      if (!window.confirm(t('Check that the printer is homed and the motion path is clear. Move now?')))
        return;
      setJogConfirmed(true);
    }
    void send(axis, distance);
  };
  const slots = cc
    ? state.canvas?.map((row) => ({ ...row, slot: row.unit * 4 + row.tray, remaining: undefined }))
    : state.slots;
  const selected = slots?.find((s) => String(s.slot) === slot);
  return (
    <div className="live-device">
      <div id="printer-status">
        {controls.camera &&
          (isCloud(id) ? online && <CloudCamera id={id} /> : <Camera id={id} bambu={!cc && !moon} />)}
        {children(
          (running || paused) && (
            <fieldset className="job-buttons" disabled={!online || busy}>
              {paused ? (
                <button
                  disabled={state.local_resume_only}
                  onClick={() => void send('resume', undefined, t('Resume the print on this printer?'))}
                >
                  {t('Resume')}
                </button>
              ) : (
                <button onClick={() => void send('pause')}>{t('Pause')}</button>
              )}
              <button
                className="stop-print"
                onClick={() => void send('stop', undefined, t('Stop this print? It cannot be resumed.'))}
              >
                {t('Stop')}
              </button>
              {paused && state.local_resume_only && <span>{t('Resume on the printer screen.')}</span>}
            </fieldset>
          ),
        )}
        {running && (
          <fieldset disabled={!online || busy} className="control-row job-speed">
            <strong>{t('Speed')}</strong>
            {(moon
              ? ['50%', '100%', '125%', '150%']
              : cc
                ? [t('Silent'), t('Balanced'), t('Sport'), t('Ludicrous')]
                : [t('Silent'), t('Standard'), t('Sport'), t('Ludicrous')]
            ).map((label, index) => (
              <button
                key={index}
                aria-pressed={!moon ? state.speed_mode === index : undefined}
                onClick={() => void send('speed', index + 1)}
              >
                {label}
              </button>
            ))}
          </fieldset>
        )}
      </div>
      <div id="printer-controls">
        <section>
          <div className="device-heading">
            <strong>{t('Control')}</strong>
            <span className={online ? 'device-online' : undefined}>
              {online ? t('Online') : t('Waiting for printer reports')}
            </span>
          </div>
          <fieldset disabled={busy || !online}>
            {!cc && (
              <div className="control-row">
                <strong>
                  {t('Extruder')}{' '}
                  {(state.extruder_count ?? 1) > 1 &&
                    state.active_extruder !== undefined &&
                    state.active_extruder >= 0 &&
                    state.active_extruder + 1}
                </strong>
                {(['extrude', 'retract'] as const).map((action) => (
                  <button
                    key={action}
                    disabled={
                      !idle ||
                      (state.nozzle_temper ?? 0) < 180 ||
                      ((state.extruder_count ?? 1) > 1 && !state.active_tool_hot)
                    }
                    onClick={() =>
                      void send(action, undefined, t('Move 10 mm of filament through the hot nozzle?'))
                    }
                  >
                    {action === 'extrude' ? t('Extrude') : t('Retract')}
                  </button>
                ))}
                {(state.nozzle_temper ?? 0) < 180 && <small>{t('Heat nozzle to at least 180 °C.')}</small>}
              </div>
            )}
            <div className="control-grid">
              <div className="instrument-list">
                {temperatures.map(([action, label, target, actual, icon]) =>
                  !controls[action] ? (
                    <div key={action} className="sensor">
                      <Icon name={icon} size={19} />
                      {label} {actual ?? '—'} °C
                    </div>
                  ) : (
                    <form
                      key={action}
                      onSubmit={(e) => {
                        e.preventDefault();
                        const n = Number(new FormData(e.currentTarget).get('value'));
                        void send(
                          action,
                          n,
                          n > 0 ? t('Apply this heater target on the printer?') : undefined,
                        );
                      }}
                    >
                      <label>
                        <Icon name={icon} size={19} />
                        <span className="sensor-label">{label}</span>{' '}
                        <span className="sensor-target">
                          {actual ?? '—'} /
                          <input
                            type="number"
                            name="value"
                            min={0}
                            aria-label={label + ' (°C)'}
                            max={controls[action]}
                            step={1}
                            placeholder={String(target ?? '—')}
                            required
                          />
                          °C
                        </span>
                      </label>
                      <button>{t('Set')}</button>
                    </form>
                  ),
                )}
                <details>
                  <summary>
                    <Icon name="monitor_fan" size={18} /> {t('Fan')} · {state.part_fan ?? '—'}%
                  </summary>
                  {fans.map(([action, label, current]) =>
                    action !== 'part' && !controls[action] ? null : (
                      <form
                        key={action}
                        onSubmit={(e) => {
                          e.preventDefault();
                          void send(action, Number(new FormData(e.currentTarget).get('value')));
                        }}
                      >
                        <label>
                          {label} (%)
                          <input
                            type="number"
                            name="value"
                            min={0}
                            max={100}
                            step={1}
                            placeholder={String(current ?? '—')}
                            required
                          />
                        </label>
                        <button>{t('Set')}</button>
                      </form>
                    ),
                  )}
                </details>
                {!moon && (
                  <div className="control-row">
                    <Icon name={state.lamp ? 'monitor_lamp_on' : 'monitor_lamp_off'} size={19} />
                    <strong>{t('Chamber light')}</strong>
                    <button aria-pressed={state.lamp === true} onClick={() => void send('lamp', 1)}>
                      {t('On')}
                    </button>
                    <button aria-pressed={state.lamp === false} onClick={() => void send('lamp', 0)}>
                      {t('Off')}
                    </button>
                  </div>
                )}
              </div>
              <fieldset className="motion" disabled={!idle}>
                <div className="jog">
                  {(['X', 'Y'] as const).flatMap((axis) =>
                    [-1, 1].map((sign) => (
                      <button
                        key={axis + sign}
                        className={axis + (sign === 1 ? 'plus' : 'minus')}
                        onClick={() => jog(axis, sign * step)}
                      >
                        {sign === 1 ? '+' : '−'}
                        {axis}
                      </button>
                    )),
                  )}
                  <button
                    className="home"
                    aria-label={t('Home all axes')}
                    title={t('Home all axes')}
                    onClick={() =>
                      void send('home', undefined, t('Make sure the bed is clear. Home all axes?'))
                    }
                  >
                    <Icon name="monitor_axis_home" size={28} />
                  </button>
                </div>
                <div className="steps">
                  {[1, 10].map((n) => (
                    <button key={n} aria-pressed={step === n} onClick={() => setStep(n)}>
                      {n} mm
                    </button>
                  ))}
                </div>
                <div className="bed-jog">
                  <button onClick={() => jog('Z', -step)}>−Z</button>
                  {t('Bed')}
                  <button onClick={() => jog('Z', step)}>+Z</button>
                </div>
              </fieldset>
            </div>
            {cc && (
              <fieldset className="control-row" disabled={!idle || busy}>
                <button
                  onClick={() => void send('level', undefined, t('Clear the bed and start bed leveling?'))}
                >
                  {t('Bed leveling')}
                </button>
                <button
                  onClick={() =>
                    void send('vibration', undefined, t('Clear the bed and start vibration calibration?'))
                  }
                >
                  {t('Vibration calibration')}
                </button>
              </fieldset>
            )}
            {!idle && (
              <small>
                {t('Motion and filament controls require an idle printer without a print error.')}
              </small>
            )}
          </fieldset>
        </section>
        <div id="printer-filament">
          {!cc && !moon && filament(slot, setSlot)}
          {cc && state.canvas && (
            <section>
              <strong>Canvas</strong>
              {state.canvas.map((row) => (
                <button
                  type="button"
                  className="canvas-tray"
                  key={row.unit + '-' + row.tray}
                  aria-pressed={slot === String(row.unit * 4 + row.tray)}
                  onClick={() => setSlot(String(row.unit * 4 + row.tray))}
                >
                  <i style={{ backgroundColor: row.color }} />
                  {row.unit + 1} · {row.tray + 1} · {row.type}{' '}
                  {row.active ? t('Active') : row.loaded ? t('Loaded') : ''}
                </button>
              ))}
              <label>
                <input
                  type="checkbox"
                  disabled={busy || !online}
                  checked={!!state.auto_refill}
                  onChange={(event) => void send('refill', Number(event.target.checked))}
                />
                {t('Automatic refill')}
              </label>
            </section>
          )}
          <fieldset disabled={!idle || busy}>
            {!!slots?.length && (
              <div className="control-row">
                <select
                  aria-label={cc ? t('Canvas tray') : t('AMS slot')}
                  value={slot}
                  onChange={(e) => setSlot(e.target.value)}
                >
                  <option value="">{t('Select a slot')}</option>
                  {slots
                    .filter((s) => s.slot < 64 || (s.slot >= 512 && s.slot < 544 && s.slot % 4 === 0))
                    .map((s) => (
                      <option key={s.slot} value={s.slot}>
                        {cc
                          ? 'Canvas ' + (Math.floor(s.slot / 4) + 1) + ' · ' + ((s.slot % 4) + 1)
                          : amsSlotLabel(s.slot)}{' '}
                        · {s.type}
                      </option>
                    ))}
                </select>
                <button
                  disabled={!selected}
                  onClick={() =>
                    void send('load', Number(slot), t('Heat the nozzle and load the selected filament?'))
                  }
                >
                  {t('Load')}
                </button>
                <button
                  disabled={
                    !selected ||
                    (!cc &&
                      state.active_tray !== undefined &&
                      state.active_tray !== (selected.slot >= 512 ? selected.slot / 4 : selected.slot)) ||
                    (cc &&
                      !state.canvas?.some(
                        (row) => row.unit * 4 + row.tray === selected.slot && (row.active || row.loaded),
                      ))
                  }
                  onClick={() =>
                    void send('unload', Number(slot), t('Heat the nozzle and unload the active filament?'))
                  }
                >
                  {t('Unload')}
                </button>
                {!cc && !moon && (
                  <button disabled={!selected} onClick={() => void send('rfid', Number(slot))}>
                    {t('Read RFID')}
                  </button>
                )}
              </div>
            )}
            {selected && (
              <details className="tray-editor" key={selected.slot}>
                <summary>{t('Edit tray filament')}</summary>
                <form
                  className="control-row"
                  onSubmit={(e) => {
                    e.preventDefault();
                    const fields = new FormData(e.currentTarget);
                    void send(
                      'tray',
                      selected.slot,
                      t('Update the material and colour on this printer tray?'),
                      {
                        preset: String(fields.get('preset')),
                        color: String(fields.get('color')).toUpperCase(),
                      },
                    );
                  }}
                >
                  <input
                    aria-label={t('Tray colour')}
                    type="color"
                    name="color"
                    defaultValue={selected.color ?? '#FFFFFF'}
                  />
                  <select required name="preset" aria-label={t('Tray preset')} defaultValue="">
                    <option value="">{t('Select a filament preset')}</option>
                    {presets.data?.filament.presets
                      .filter((p) => p.tray)
                      .map((p) => (
                        <option key={p.name} value={p.name}>
                          {p.name}
                        </option>
                      ))}
                  </select>
                  <button>{t('Apply')}</button>
                </form>
                <small>
                  {t(
                    'Presets come from the active printer profile. Verify the loaded material before applying.',
                  )}
                </small>
              </details>
            )}
          </fieldset>
          {state.remote_dry &&
            state.dryers?.map((d) => {
              const configured =
                !!d.material && d.hours >= 1 && d.hours <= 24 && d.temperature >= 35 && d.temperature <= 65;
              return (
                <div className="control-row" key={d.id}>
                  <span>
                    {d.id >= 128 ? 'AMS HT ' + (d.id - 127) : 'AMS ' + (d.id + 1)} ·{' '}
                    {configured && (
                      <>
                        {d.material} · {d.temperature} °C ·{' '}
                      </>
                    )}
                    {d.minutes > 0
                      ? d.minutes + ' min'
                      : configured
                        ? d.hours + ' h'
                        : t('Set drying material, temperature and duration on the printer.')}
                  </span>
                  <button
                    disabled={!idle || busy || d.blocked || d.minutes !== 0 || !configured}
                    onClick={() =>
                      void send(
                        'dry',
                        d.id,
                        t('Check that all spools are suitable for the displayed settings. Start drying?'),
                      )
                    }
                  >
                    {t('Start drying')}
                  </button>
                  <button
                    disabled={!online || busy || d.minutes <= 0}
                    onClick={() => void send('stop_drying', d.id, t('Stop drying this AMS?'))}
                  >
                    {t('Stop drying')}
                  </button>
                </div>
              );
            })}
          {!cc && !moon && <BambuSettings device={device} busy={busy} idle={idle} send={send} />}
        </div>
        {error && <p role="alert">{error}</p>}
      </div>
    </div>
  );
}
