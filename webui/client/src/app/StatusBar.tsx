import { useState } from 'react';
import { PasswordDialog } from './Access';
import { DarkModeToggle } from './TopBar';
import { palettes, useThemePreference } from './theme';
import { useCompact } from './useCompact';
import { useSaveState, useDrafts } from '../api/recovery';
import { useCurrentProject } from '../api/projects';
import { navigate } from './routes';
import { cancelJob, latestRunning, useJobs } from '../api/jobs';
import { useHealth } from '../api/queries';
import { useI18n, useT } from '../i18n/store';

/** The connection to orca-server, which build it is, and the job it is working on. */
export function StatusBar() {
  const { t } = useT();
  const health = useHealth();
  const compact = useCompact();
  const [password, setPassword] = useState(false);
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

  const connection = (
    <span className="statusbar-connection" data-state={state} role="status">
      <span className="statusbar-dot" aria-hidden="true" />
      <span>{text}</span>
    </span>
  );
  const activity = job && (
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
  );
  const save = label && (
    <button
      className={'save-status' + (saved === 'Save failed' ? ' failed' : '')}
      onClick={(e) => {
        e.currentTarget.closest<HTMLElement>('[popover]')?.hidePopover();
        navigate('home');
      }}
    >
      {t(label)}
    </button>
  );
  const notifications = (
    <details className="job-notifications">
      <summary aria-label={t('Notifications') + ' (' + Object.keys(jobs).length + ')'}>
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
  );

  if (compact) {
    return (
      <>
        {password && <PasswordDialog onClose={() => setPassword(false)} />}
        <div id="orca-menu" className="orca-menu" popover="auto" role="dialog" aria-label="OrcaSlicer">
          <div className="orca-menu-heading">
            <strong>OrcaSlicer</strong>
            {connection}
          </div>
          <AppearancePreferences />
          <button
            type="button"
            className="preset-dialog-button"
            popoverTarget="orca-menu"
            popoverTargetAction="hide"
            onClick={() => setPassword(true)}
          >
            {t('Password')}
          </button>
          {notifications}
          {save}
        </div>
        {job ? (
          <div className="mobile-activity">{activity}</div>
        ) : (
          saved === 'Save failed' && (
            <div className="mobile-activity" role="alert">
              {save}
            </div>
          )
        )}
      </>
    );
  }
  return (
    <footer className="statusbar">
      {connection}
      {activity}
      {!job && save}
      {notifications}
      {health.data && (
        <span className="statusbar-version">
          {health.data.app} {health.data.version}
          {health.data.commit && ` (${health.data.commit})`}
        </span>
      )}
    </footer>
  );
}

export function AppearancePreferences() {
  const { t } = useT();
  const palette = useThemePreference((s) => s.palette);
  const languages = useI18n((state) => state.languages);
  const language = useI18n((state) => state.language);
  const setLanguage = useI18n((state) => state.setLanguage);
  return (
    <>
      <div className="palette-options" role="radiogroup" aria-label={t('Theme')}>
        {palettes.map((name) => (
          <label key={name}>
            <input
              type="radio"
              name="palette"
              value={name}
              checked={palette === name}
              onChange={() => useThemePreference.setState({ palette: name })}
            />
            <span data-palette={name}>{name}</span>
          </label>
        ))}
      </div>
      <label>
        {t('Language')}
        <select
          value={language}
          disabled={!languages.length}
          onChange={(e) => void setLanguage(e.target.value)}
        >
          {languages.map((l) => (
            <option key={l.code} value={l.code}>
              {l.name}
            </option>
          ))}
        </select>
      </label>
      <label>
        {t('Enable dark Mode')}
        <DarkModeToggle />
      </label>
    </>
  );
}
