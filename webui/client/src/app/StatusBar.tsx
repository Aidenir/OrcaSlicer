import { useSaveState, useDrafts } from '../api/recovery';
import { useCurrentProject } from '../api/projects';
import { navigate } from './routes';
import { cancelJob, latestRunning, useJobs } from '../api/jobs';
import { useHealth } from '../api/queries';
import { useT } from '../i18n/store';

/** The connection to orca-server, which build it is, and the job it is working on. */
export function StatusBar() {
  const { t } = useT();
  const health = useHealth();
  const id = useCurrentProject((s) => s.id);
  const saved = useSaveState((s) => (id ? s[id] : undefined));
  const drafts = useDrafts();
  const label = saved || (drafts.data?.length ? 'Recovery copies' : '');
  const jobs = useJobs((s) => s.jobs);
  const job = useJobs((state) => latestRunning(state.jobs));

  const [state, text] = health.isPending
    ? (['connecting', t('Connecting...')] as const)
    : health.isError
      ? (['offline', t('Offline')] as const)
      : (['online', t('Online')] as const);

  return (
    <footer className="statusbar">
      <span className="statusbar-connection" data-state={state} role="status">
        <span className="statusbar-dot" aria-hidden="true" />
        {text}
      </span>
      {job && (
        <span className="statusbar-job">
          <progress max={100} value={job.percent} aria-label={job.message} />
          <span className="statusbar-job-message">{job.message}</span>
          <span className="statusbar-job-percent">{job.percent}%</span>
          <button
            type="button"
            className="statusbar-job-cancel"
            onClick={() => {
              cancelJob(job.id).catch(() => {
                // Finished meanwhile: job.finished says so.
              });
            }}
          >
            {t('Cancel')}
          </button>
        </span>
      )}
      {!job && label && (
        <button
          className={'save-status' + (saved === 'Save failed' ? ' failed' : '')}
          onClick={() => navigate('home')}
        >
          {t(label)}
        </button>
      )}
      <details className="job-notifications">
        <summary>
          {t('Notifications')} ({Object.keys(jobs).length})
        </summary>
        <section aria-label={t('Notifications')}>
          {Object.keys(jobs).length === 0 && <p>{t('No notifications')}</p>}
          {Object.values(jobs)
            .sort((a, b) => b.created - a.created)
            .map((item) => (
              <article key={item.id}>
                <strong>
                  {item.kind} · {t(item.state)}
                </strong>
                <time>{new Date(item.created).toLocaleTimeString()}</time>
                <div>{item.error || item.message}</div>
                {item.warnings.map((w, i) => (
                  <div key={i}>{String(w.message ?? w.text ?? JSON.stringify(w))}</div>
                ))}
              </article>
            ))}
        </section>
      </details>
      {health.data && (
        <span className="statusbar-version">
          {health.data.app} {health.data.version}
          {health.data.commit && ` (${health.data.commit})`}
        </span>
      )}
    </footer>
  );
}
