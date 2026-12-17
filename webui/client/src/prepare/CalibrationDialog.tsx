import { useEffect, useRef, useState } from 'react';
import { useT } from '../i18n/store';
import type { components } from '../api/schema.gen';
type Calibration = components['schemas']['CalibrationOp'];
type Kind = Calibration['kind'];
const options: Record<Kind, { title: string; start: number; end: number; step: number; unit: string }> = {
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
  const flow = kind === 'flow' || kind === 'fine';
  const speed = kind === 'vfa' || kind === 'volumetric';
  const invalid =
    speed &&
    (range.start <= (kind === 'vfa' ? 10 : 0) ||
      range.step <= 0 ||
      range.end < range.start + range.step ||
      range.end > (kind === 'vfa' ? 1000 : 200));
  return (
    <dialog className="clone-dialog calibration" aria-label={t('Calibration')} ref={ref} onClose={close}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const { start, end, step } = range;
          apply({ op: 'plate.calibrate', kind, start, end, step });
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
                setRange(options[key]);
              }}
            >
              {(Object.keys(options) as Kind[]).map((k) => (
                <option key={k} value={k}>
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
            (['start', 'end', 'step'] as const).map((key) => (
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
