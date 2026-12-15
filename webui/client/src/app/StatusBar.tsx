import { AppMenu, DarkModeToggle } from './TopBar';
import { UndoRedo } from './UndoRedo';
import { useCompact } from './useCompact';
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
  const compact = useCompact();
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
      {compact && (
        <>
          <AppMenu above />
          <UndoRedo />
        </>
      )}
      <span className="statusbar-connection" data-state={state} role="status">
        <span className="statusbar-dot" aria-hidden="true" />
        <span>{text}</span>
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
        <summary aria-label={t('Notifications') + ' (' + Object.keys(jobs).length + ')'}>
          {compact ? (
            <>
              <svg
                width="19"
                height="19"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.7"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M5 10a7 7 0 0 1 14 0c0 4 2 6 2 7H3c0-1 2-3 2-7M10 20a2.5 2.5 0 0 0 4 0" />
              </svg>
              {Object.keys(jobs).length > 0 && <b>{Object.keys(jobs).length}</b>}
            </>
          ) : (
            <>
              {t('Notifications')} ({Object.keys(jobs).length})
            </>
          )}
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
      {compact && <DarkModeToggle />}
      {health.data && (
        <span className="statusbar-version">
          {health.data.app} {health.data.version}
          {health.data.commit && ` (${health.data.commit})`}
        </span>
      )}
    </footer>
  );
}
