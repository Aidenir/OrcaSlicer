import { useCurrentProject, useSliceResult, type SliceResult } from '../api/projects';
import { format } from '../i18n/format';
import { useT } from '../i18n/store';
import { canSwitchTimeMode, formatCompactWeight, formatMetres } from '../preview/legend';
import { useSliceJob } from './slicing';
import { shortTime } from './time';

type GcodeWarning = NonNullable<SliceResult['gcode_warnings']>[number];

/**
 * What the preview warns of once the G-code is processed, in the desktop's words
 * (GLCanvas3D::_set_warning_notification), and whether it is an error that keeps the plate from printing.
 */
function gcodeWarning(t: (msgid: string) => string, warning: GcodeWarning): { text: string; error: boolean } {
  switch (warning.kind) {
    case 'conflict':
      return {
        text: format(
          t(
            'Conflicts of G-code paths have been found at layer %d, Z = %.2lfmm. Please separate the conflicted objects farther (%s <-> %s).',
          ),
          warning.layer ?? 0,
          warning.height ?? 0,
          warning.objects?.[0] ?? '',
          warning.objects?.[1] ?? '',
        ),
        error: false,
      };
    case 'outside_height':
      return { text: t('A G-code path goes beyond the max print height.'), error: true };
    case 'outside_plate':
      return { text: t('A G-code path goes beyond plate boundaries.'), error: true };
  }
}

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
export function SlicedInfo() {
  const { t } = useT();
  const id = useCurrentProject((s) => s.id);
  const plate = useCurrentProject((s) => s.plate);
  const result = useSliceResult(id, plate).data;
  const job = useSliceJob(id, plate);
  const warnings = job?.state === 'running' ? [] : (job?.warnings ?? []);
  const done = result?.state === 'done' && !result.stale && id !== undefined;
  const processed = done ? (result.gcode_warnings ?? []).map((w) => gcodeWarning(t, w)) : [];

  if (!done && job?.state !== 'failed' && warnings.length === 0) return null;
  const times = (result?.time_modes ?? []).map((m) => m.time);
  const perFilament = done ? filamentUse(result) : [];
  return (
    <section className="sidebar-section" aria-label={t('Sliced Info')}>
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
