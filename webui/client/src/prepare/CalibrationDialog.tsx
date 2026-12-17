import { useEffect, useRef, useState } from 'react';
import { useEditedConfig } from '../api/presets';
import { useT } from '../i18n/store';
import type { components } from '../api/schema.gen';
type Calibration = components['schemas']['CalibrationOp'];
type Kind = Calibration['kind'];
const options: Record<Kind, { title: string; start: number; end: number; step: number; unit: string }> = {
  frequency: { title: 'Input shaping frequency', start: 15, end: 110, step: 1, unit: 'Hz' },
  damping: { title: 'Input shaping damping', start: 0, end: 0.4, step: 1, unit: '' },
  cornering: { title: 'Cornering', start: 1, end: 15, step: 1, unit: 'mm/s' },
  flow: { title: 'Flow rate · Pass 1', start: -20, end: 20, step: 5, unit: '%' },
  fine: { title: 'Flow rate · Pass 2', start: -9, end: 0, step: 1, unit: '%' },
  pressure: { title: 'Pressure advance tower', start: 0, end: 0.1, step: 0.002, unit: '' },
  temperature: { title: 'Temperature tower', start: 230, end: 190, step: 5, unit: '°C' },
  vfa: { title: 'VFA test', start: 40, end: 200, step: 10, unit: 'mm/s' },
  volumetric: { title: 'Max volumetric speed test', start: 5, end: 20, step: 0.5, unit: 'mm³/s' },
  retraction: { title: 'Retraction tower', start: 0, end: 2, step: 0.1, unit: 'mm' },
};
export function CalibrationDialog({
  close,
  busy,
  error,
  apply,
}: {
  close: () => void;
  busy: boolean;
  error?: string;
  apply: (op: Calibration) => void;
}) {
  const { t } = useT();
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    ref.current?.showModal();
  }, []);
  const [kind, setKind] = useState<Kind>('flow');
  const [range, setRange] = useState(options.flow);
  const printer = useEditedConfig('printer').data?.values;
  const flavor = printer?.gcode_flavor ?? '';
  const supported = ['klipper', 'marlin2', 'reprapfirmware'].includes(flavor);
  const junction = flavor === 'marlin2' && parseFloat(printer?.machine_max_junction_deviation ?? '') > 0;
  const [resize, setResize] = useState(false);
  const [extra, change] = useState({ frequency: 30, damping: 0.15, y_start: 15, y_end: 110 });
  const motion = ['cornering', 'frequency', 'damping'].includes(kind);
  const flow = kind === 'flow' || kind === 'fine';
  const speed = kind === 'vfa' || kind === 'volumetric';
  const invalid =
    (motion &&
      (!supported ||
        range.start >= range.end ||
        (kind === 'frequency' &&
          (range.end > 500 || (flavor !== 'reprapfirmware' && extra.y_start >= extra.y_end))) ||
        (kind === 'damping' && range.end > 1))) ||
    (speed &&
      (range.start <= (kind === 'vfa' ? 10 : 0) ||
        range.step <= 0 ||
        range.end < range.start + range.step ||
        range.end > (kind === 'vfa' ? 1000 : 200)));
  return (
    <dialog className="clone-dialog calibration" aria-label={t('Calibration')} ref={ref} onClose={close}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const { start, end, step } = range;
          if (!invalid)
            apply({
              op: 'plate.calibrate',
              kind,
              start,
              end,
              step,
              ...(kind === 'vfa' ? { resize } : {}),
              ...(motion ? extra : {}),
            });
        }}
      >
        <header className="dialog-header">
          <h2>{t('Calibration')}</h2>
        </header>
        <section>
          <label>
            {t('Test')}
            <select
              value={kind}
              onChange={(e) => {
                const key = e.target.value as Kind;
                setKind(key);
                setRange(
                  key === 'cornering' && junction
                    ? { ...options[key], start: 0, end: 0.25, unit: 'mm' }
                    : options[key],
                );
                change({ frequency: 30, damping: 0.15, y_start: key === 'damping' ? 30 : 15, y_end: 110 });
              }}
            >
              {(Object.keys(options) as Kind[]).map((k) => (
                <option
                  disabled={!supported && ['cornering', 'frequency', 'damping'].includes(k)}
                  key={k}
                  value={k}
                >
                  {t(options[k].title)}
                </option>
              ))}
            </select>
          </label>
          {flow ? (
            <p>
              {t('Compare the top surfaces and choose the smoothest sample.')} {range.start}% … {range.end}%
            </p>
          ) : (
            (['start', 'end', 'step'] as const)
              .filter((key) => !motion || key !== 'step')
              .map((key) => (
                <label key={key}>
                  {t({ start: 'Start', end: 'End', step: 'Step' }[key])} {range.unit}
                  <input
                    type="number"
                    step={kind === 'temperature' ? 5 : 'any'}
                    min={key === 'step' ? 0.0001 : 0}
                    value={range[key]}
                    disabled={key === 'step' && kind === 'temperature'}
                    onChange={(e) => setRange({ ...range, [key]: +e.target.value })}
                  />
                </label>
              ))
          )}
          {kind === 'vfa' && (
            <label>
              <input type="checkbox" checked={resize} onChange={(e) => setResize(e.target.checked)} />
              {t('Scale')} · {t('Nozzle diameter')} / 2
            </label>
          )}
          {motion &&
            (['frequency', 'damping', 'y_start', 'y_end'] as const).map((key) => {
              const visible =
                kind === 'frequency'
                  ? key === 'damping' || key.startsWith('y_')
                  : kind === 'damping' && (key === 'frequency' || key === 'y_start');
              if (!visible || (flavor === 'reprapfirmware' && key.startsWith('y_'))) return null;
              return (
                <label key={key}>
                  {key === 'damping'
                    ? t('Input shaping damping')
                    : key === 'frequency'
                      ? 'X (Hz)'
                      : kind === 'damping'
                        ? 'Y (Hz)'
                        : 'Y (Hz) · ' + t(key === 'y_start' ? 'Start' : 'End')}
                  <input
                    type="number"
                    step="any"
                    min={0}
                    max={key === 'damping' ? 0.999 : 500}
                    value={extra[key]}
                    onChange={(e) => change({ ...extra, [key]: +e.target.value })}
                  />
                </label>
              );
            })}
          {!supported && (
            <small>
              {t('Cornering')} · {t('Input shaping frequency')} · {t('Input shaping damping')} — Klipper /
              Marlin 2 / RepRapFirmware
            </small>
          )}
          <p>{t('Creates a new plate for filament 1. Slice it to preview the test.')}</p>
          <a
            target="_blank"
            rel="noopener noreferrer"
            href="https://www.orcaslicer.com/wiki/calibration_guide"
          >
            {t('Calibration Guide')} ↗
          </a>
          {invalid && <p role="alert">{t('Invalid value')}</p>}
          {error && <p role="alert">{error}</p>}
        </section>
        <footer className="dialog-buttons">
          <button className="dialog-button dialog-button-ok" disabled={busy || invalid}>
            {t('Create plate')}
          </button>
          <button type="button" className="dialog-button" onClick={close}>
            {t('Cancel')}
          </button>
        </footer>
      </form>
    </dialog>
  );
}
