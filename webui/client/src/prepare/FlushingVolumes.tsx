import { useMutation, useQuery } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { api, unwrap } from '../api/client';
import { presetsChanged } from '../api/presets';
import { useT } from '../i18n/store';
import { WindowTitle } from '../ui/WindowTitle';
import './flush.css';

const load = () => unwrap(api.GET('/api/v1/presets/flush'));
type Volumes = Awaited<ReturnType<typeof load>>;

export function FlushingVolumes({ onClose }: { onClose: () => void }) {
  const { t } = useT();
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => ref.current?.showModal(), []);
  const query = useQuery({
    queryKey: ['flush-volumes'],
    queryFn: load,
    staleTime: Infinity,
    gcTime: 0,
    retry: false,
  });
  return (
    <dialog
      ref={ref}
      className="printer-dialog flush-dialog"
      onClose={onClose}
      aria-label={t('Flushing volumes')}
    >
      <WindowTitle title={t('Flushing volumes')} />
      {query.isPending ? (
        <p>{t('Loading')}…</p>
      ) : query.error ? (
        <p role="alert">{query.error.message}</p>
      ) : (
        <Matrix initial={query.data} onClose={onClose} />
      )}
    </dialog>
  );
}

function Matrix({ initial, onClose }: { initial: Volumes; onClose: () => void }) {
  const { t } = useT();
  const [nozzle, select] = useState(0);
  const [cells, setCells] = useState(() => initial.matrix.map(String));
  const [factors, setFactors] = useState(() => initial.multipliers.map(String));
  const { project, version, colors, slots, calculated } = initial;
  const n = colors.length;
  const offset = nozzle * n * n;
  const invalid = (v: string, max: number) =>
    !v.trim() || !Number.isFinite(Number(v)) || Number(v) < 0 || Number(v) > max;
  const blocked = factors.some((v) => invalid(v, 3)) || cells.some((v) => invalid(v, 20000));
  const save = useMutation({
    mutationFn: () =>
      unwrap(
        api.PUT('/api/v1/presets/flush', {
          body: { project, version, matrix: cells.map(Number), multipliers: factors.map(Number) },
        }),
      ),
    onSuccess: (state) => {
      presetsChanged(state);
      onClose();
    },
  });
  const label = (index: number) => (
    <>
      <i style={{ backgroundColor: colors[index] }} />
      {index + 1}
    </>
  );
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (!blocked && !save.isPending) save.mutate();
      }}
    >
      <div className="flush-controls">
        {factors.length > 1 && (
          <label>
            {t('Nozzle')}{' '}
            <select value={nozzle} onChange={(e) => select(Number(e.target.value))}>
              {factors.map((_, i) => (
                <option key={i} value={i}>
                  {i + 1}
                </option>
              ))}
            </select>
          </label>
        )}
        <label>
          {initial.fast ? t('Fast purge multiplier') : t('Multiplier')}{' '}
          <input
            type="number"
            min="0"
            max="3"
            required
            step="any"
            value={factors[nozzle]}
            onChange={(e) => setFactors(factors.map((v, i) => (i === nozzle ? e.target.value : v)))}
          />
        </label>
        <button
          type="button"
          className="preset-dialog-button"
          onClick={() =>
            setCells(cells.map((v, i) => (i >= offset && i < offset + n * n ? String(calculated[i]) : v)))
          }
        >
          {t('Recalculate')}
        </button>
      </div>
      <p>
        {t(
          'Rows show the old filament and columns show the new filament. Values below each entry include the multiplier (mm³).',
        )}
      </p>
      <div className="flush-grid">
        <table>
          <thead>
            <tr>
              <th>{t('From / To')}</th>
              {slots.map((i) => (
                <th key={i} scope="col">
                  {label(i)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {slots.map((from) => (
              <tr key={from}>
                <th scope="row">{label(from)}</th>
                {slots.map((to) => {
                  const index = offset + from * n + to;
                  return (
                    <td key={to}>
                      {from === to ? (
                        '—'
                      ) : (
                        <>
                          <input
                            type="number"
                            required
                            step="any"
                            min="0"
                            max="20000"
                            aria-label={t('From filament %d to filament %d', from + 1, to + 1)}
                            value={cells[index]}
                            onChange={(e) => {
                              const next = cells.slice();
                              next[index] = e.target.value;
                              setCells(next);
                            }}
                          />
                          <small>
                            {Math.round(Number(cells[index]) * Number(factors[nozzle]) * 100) / 100}
                          </small>
                        </>
                      )}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {blocked && <p role="alert">{t('Use volumes from 0 to 20000 mm³ and multipliers from 0 to 3.')}</p>}
      {save.error && <p role="alert">{save.error.message}</p>}
      <footer>
        <button type="button" className="preset-dialog-button" disabled={save.isPending} onClick={onClose}>
          {t('Cancel')}
        </button>
        <button className="preset-dialog-button primary" disabled={blocked || save.isPending}>
          {t('Apply')}
        </button>
      </footer>
    </form>
  );
}
