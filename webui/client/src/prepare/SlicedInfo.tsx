import { useCurrentProject, useSliceResult, type SliceResult } from '../api/projects';
import { format } from '../i18n/format';
import { useT } from '../i18n/store';
import { canSwitchTimeMode, formatCompactWeight, formatMetres } from '../preview/legend';
import { gcodeWarning } from './gcodeWarning';
import { useSliceJob } from './slicing';
import { shortTime } from './time';

/** Each filament's use, model, support, flushing and tower together, in metres and grams. */
function filamentUse(result: SliceResult): { filament: number; m: number; g: number }[] {
  return (result.legend?.filaments ?? []).map((f) => {
    const uses = [f.model, f.support, f.flushed, f.tower];
    return {
      filament: f.filament,
      m: uses.reduce((sum, u) => sum + (u?.[0] ?? 0), 0),
      g: uses.reduce((sum, u) => sum + (u?.[1] ?? 0), 0),
    };
  });
}

/**
 * What the latest slice of the plate gives, as the desktop's "Sliced Info" panel: the filament, also per
 * filament when there are several, the cost, the time of each mode the printer has, the layers, and what
 * slicing and the G-code processor warn of.
 */
export function SlicedInfo({ showEmpty = false }: { showEmpty?: boolean }) {
  const { t } = useT();
  const id = useCurrentProject((s) => s.id);
  const plate = useCurrentProject((s) => s.plate);
  const result = useSliceResult(id, plate).data;
  const job = useSliceJob(id, plate);
  const warnings = job?.state === 'running' ? [] : (job?.warnings ?? []);
  const done = result?.state === 'done' && !result.stale && id !== undefined;
  const processed = done ? (result.gcode_warnings ?? []).map((w) => gcodeWarning(t, w)) : [];

  if (!done && job?.state !== 'failed' && warnings.length === 0)
    return showEmpty ? (
      <p className="settings-note">
        {job?.state === 'running'
          ? t('Slicing') + ' ' + job.percent + '%'
          : t('No current slice for this plate.')}
      </p>
    ) : null;
  const times = (result?.time_modes ?? []).map((m) => m.time);
  const perFilament = done ? filamentUse(result) : [];
  return (
    <section className="sidebar-section summary-section" aria-label={t('Sliced Info')}>
      <header className="sidebar-title">
        <span>{t('Sliced Info')}</span>
      </header>
      {job?.state === 'failed' && (
        <p className="sidebar-error" role="alert">
          {job.error}
        </p>
      )}
      {processed.map((w, i) =>
        w.error ? (
          <p className="sidebar-error" role="alert" key={`gcode-${i}`}>
            {w.text}
          </p>
        ) : (
          <p className="sliced-warning" key={`gcode-${i}`}>
            {w.text}
          </p>
        ),
      )}
      {warnings.map((w, i) => (
        <p className="sliced-warning" key={i}>
          {String((w as { message?: unknown }).message ?? '')}
        </p>
      ))}
      {done && (
        <dl className="sliced-info">
          <dt>{t('Used Filament (m)')}</dt>
          <dd>{((result.filament_used_mm ?? 0) / 1000).toFixed(2)}</dd>
          <dt>{t('Used Filament (g)')}</dt>
          <dd>{(result.filament_weight_g ?? 0).toFixed(2)}</dd>
          {perFilament.length > 1 &&
            perFilament.map((f) => (
              <div className="sliced-info-sub" key={f.filament}>
                <dt>{format(t('Filament %d'), f.filament + 1)}</dt>
                <dd>{`${formatMetres(f.m)}  ${formatCompactWeight(f.g)}`}</dd>
              </div>
            ))}
          {(result.filament_cost ?? 0) > 0 && (
            <>
              <dt>{t('Cost')}</dt>
              <dd>{(result.filament_cost ?? 0).toFixed(2)}</dd>
            </>
          )}
          <dt>{t('Estimated time')}</dt>
          {/* With a stealth mode that takes another time, each mode's time is on a line of its own. */}
          <dd>{canSwitchTimeMode(times) ? '' : shortTime(result.print_time ?? 0)}</dd>
          {canSwitchTimeMode(times) && (
            <>
              <div className="sliced-info-sub">
                <dt>{t('Normal mode')}</dt>
                <dd>{shortTime(times[0] ?? 0)}</dd>
              </div>
              <div className="sliced-info-sub">
                <dt>{t('Stealth mode')}</dt>
                <dd>{shortTime(times[1] ?? 0)}</dd>
              </div>
            </>
          )}
          {result.layers !== undefined && (
            <>
              <dt>{t('Layers')}</dt>
              <dd>{result.layers}</dd>
            </>
          )}
        </dl>
      )}
    </section>
  );
}
