import { gcodeUrl, useCurrentProject, useSliceResult } from '../api/projects';
import { useT } from '../i18n/store';
import { useSliceJob } from './slicing';
import { shortTime } from './time';

/** What the latest slice of the plate gives, as the desktop's "Sliced Info" panel, and its G-code. */
export function SlicedInfo() {
  const { t } = useT();
  const id = useCurrentProject((s) => s.id);
  const plate = useCurrentProject((s) => s.plate);
  const result = useSliceResult(id, plate).data;
  const job = useSliceJob(id, plate);
  const warnings = job?.state === 'running' ? [] : (job?.warnings ?? []);
  const done = result?.state === 'done' && !result.stale && id !== undefined;

  if (!done && job?.state !== 'failed' && warnings.length === 0) return null;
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
      {warnings.map((w, i) => (
        <p className="sliced-warning" key={i}>
          {String((w as { message?: unknown }).message ?? '')}
        </p>
      ))}
      {done && (
        <>
          <dl className="sliced-info">
            <dt>{t('Used Filament (m)')}</dt>
            <dd>{((result.filament_used_mm ?? 0) / 1000).toFixed(2)}</dd>
            <dt>{t('Used Filament (g)')}</dt>
            <dd>{(result.filament_weight_g ?? 0).toFixed(2)}</dd>
            {(result.filament_cost ?? 0) > 0 && (
              <>
                <dt>{t('Cost')}</dt>
                <dd>{(result.filament_cost ?? 0).toFixed(2)}</dd>
              </>
            )}
            <dt>{t('Estimated time')}</dt>
            <dd>{shortTime(result.print_time ?? 0)}</dd>
          </dl>
          <a className="sidebar-button" href={gcodeUrl(id, plate)} download={result.gcode_name}>
            {t('Export G-code file')}
          </a>
        </>
      )}
    </section>
  );
}
