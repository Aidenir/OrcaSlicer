import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { usePresets } from '../api/presets';
import { useT } from '../i18n/store';
import { WindowTitle } from '../ui/WindowTitle';
import { joinStrings, splitStrings } from './values';
import { readCurve, validCurve, writeCurve, type Point } from './curves';

interface Props {
  name: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
}

export function SpecialSetting({ id, disabled, ...props }: Props & { id: string; disabled: boolean }) {
  const { t } = useT();
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        className="dialog-button"
        type="button"
        disabled={disabled}
        id={id}
        onClick={() => setOpen(true)}
      >
        {t('Set...')}
      </button>
      {open && createPortal(<Editor {...props} close={() => setOpen(false)} />, document.body)}
    </>
  );
}

function Editor({ name, label, value, onChange, close }: Props & { close: () => void }) {
  const { t } = useT();
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => ref.current?.showModal(), []);
  const presets = usePresets().data;
  const compatibility = name === 'compatible_printers' || name === 'compatible_prints';
  const list = name === 'compatible_printers' ? presets?.printer.presets : presets?.print.presets;
  const [chosen, setChosen] = useState(() => new Set(splitStrings(value)));
  const [all, setAll] = useState(chosen.size === 0);
  const ramming = name === 'filament_ramming_parameters';
  const [curve, setCurve] = useState(() => readCurve(compatibility ? '' : value, ramming));
  const { points, width, spacing } = curve;
  const valid = compatibility
    ? all || chosen.size > 0
    : validCurve(points, ramming) &&
      (!ramming || [width, spacing].every((x) => Number.isInteger(x) && x >= 10 && x <= 300));
  const maxX = Math.max(1, ...points.map((p) => p[0]));
  const maxY = Math.max(1, ...points.map((p) => p[1]));
  function update(points: Point[]) {
    setCurve({ ...curve, points });
  }
  const numeric = (n: number, change: (x: number) => void, title: string) => (
    <input
      type="number"
      step="any"
      min={0}
      required
      aria-label={title}
      value={Number.isFinite(n) ? n : ''}
      onChange={(event) => change(event.currentTarget.valueAsNumber)}
    />
  );
  return (
    <dialog
      className="printer-dialog special-setting"
      aria-label={label}
      ref={ref}
      onClose={close}
      onClick={(e) => e.stopPropagation()}
    >
      <WindowTitle title={label} onClose={close} />
      <form
        onSubmit={(event) => {
          event.preventDefault();
          event.stopPropagation();
          if (!valid) return;
          const next = compatibility
            ? all
              ? ''
              : joinStrings([...chosen])
            : writeCurve(value, ramming, points, width, spacing);
          if (next !== value) onChange(next);
          close();
        }}
      >
        <section>
          {compatibility ? (
            <>
              <label>
                <input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} />
                {t('All')}
              </label>
              {[...new Set([...chosen, ...(list ?? []).map((p) => p.name)])].sort().map((item) => (
                <label key={item}>
                  <input
                    type="checkbox"
                    disabled={all}
                    checked={all || chosen.has(item)}
                    onChange={(e) => {
                      const next = new Set(chosen);
                      if (e.target.checked) next.add(item);
                      else next.delete(item);
                      setChosen(next);
                    }}
                  />
                  {item}
                </label>
              ))}
            </>
          ) : (
            <>
              {ramming && (
                <>
                  {(['width', 'spacing'] as const).map((key) => (
                    <label key={key}>
                      {key === 'width' ? t('Width') : t('Spacing')} (%){' '}
                      {numeric(
                        curve[key],
                        (n) => setCurve({ ...curve, [key]: n }),
                        key === 'width' ? t('Width') : t('Spacing'),
                      )}
                    </label>
                  ))}
                </>
              )}
              {valid && (
                <svg viewBox="0 0 310 106" aria-label={label} role="img">
                  <polyline
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    points={points
                      .map(([x, y]) => [5 + (300 * x) / maxX, 102 - (98 * y) / maxY].join(','))
                      .join(' ')}
                  />
                </svg>
              )}
              <table>
                <thead>
                  <tr>
                    <th>
                      {ramming ? t('Time') : t('Length')} ({ramming ? 's' : 'mm'})
                    </th>
                    <th>{ramming ? 'mm³/s' : t('Flow ratio')}</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {points.map(([x, y], i) => (
                    <tr key={i}>
                      <td>
                        {ramming
                          ? x
                          : numeric(
                              x,
                              (n) => update(points.map((p, j) => (i === j ? [n, y] : p))),
                              t('Length') + ' ' + (i + 1),
                            )}
                      </td>
                      <td>
                        {numeric(
                          y,
                          (n) => update(points.map((p, j) => (i === j ? [x, n] : p))),
                          (ramming ? 'mm³/s' : t('Flow ratio')) + ' ' + (i + 1),
                        )}
                      </td>
                      <td>
                        <button
                          className="dialog-button"
                          type="button"
                          aria-label={t('Delete') + ' ' + (i + 1)}
                          onClick={() =>
                            update(
                              points
                                .filter((_, j) => i !== j)
                                .map((p, j) => (ramming ? [(j + 1) * 0.25, p[1]] : p)),
                            )
                          }
                        >
                          −
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <button
                className="dialog-button"
                type="button"
                disabled={ramming && points.length >= 20}
                onClick={() =>
                  update([
                    ...points,
                    [
                      ramming ? (points.length + 1) * 0.25 : (points.at(-1)?.[0] ?? 0) + 1,
                      points.at(-1)?.[1] ?? 1,
                    ],
                  ])
                }
              >
                {t('Add')}
              </button>
              {!valid && <p role="alert">{t('Invalid value')}</p>}
            </>
          )}
        </section>
        <footer className="dialog-buttons">
          <button
            className="dialog-button"
            type="button"
            onClick={() => {
              setCurve(readCurve(compatibility ? '' : value, ramming));
              setChosen(new Set(splitStrings(value)));
              setAll(!value);
            }}
          >
            {t('Reset')}
          </button>
          <button className="dialog-button" type="button" onClick={close}>
            {t('Cancel')}
          </button>
          <button disabled={!valid} className="dialog-button dialog-button-ok" type="submit">
            {t('OK')}
          </button>
        </footer>
      </form>
    </dialog>
  );
}
