import { useEffect, useState, type ReactNode } from 'react';
import { useJobs, type Job } from '../api/jobs';
import { useCurrentProject } from '../api/projects';
import { useT } from '../i18n/store';
import { tabFromPath } from './routes';

export function FailureNotice({
  label,
  message,
  dismiss,
}: {
  label: ReactNode;
  message: string;
  dismiss(): void;
}) {
  const { t } = useT();
  return (
    <div className="failure-notice">
      {label}
      <span role="alert">{message || t('failed')}</span>
      <button type="button" aria-label={t('Dismiss')} onClick={dismiss}>
        ×
      </button>
    </div>
  );
}

// Show new failures wherever the user is working. Historical jobs stay in Notifications.
export function JobFailures() {
  const { t } = useT();
  const [failures, setFailures] = useState<Job[]>([]);
  useEffect(
    () =>
      useJobs.subscribe((next, previous) => {
        const job = next.lastFailure;
        if (!job || job === previous.lastFailure) return;
        const tab = tabFromPath(location.pathname);
        const info = job.info as { project?: string; plate?: number };
        if (
          job.kind === 'slice' &&
          info.project &&
          info.project === useCurrentProject.getState().id &&
          (tab === 'prepare' || tab === 'preview')
        )
          return;
        setFailures((items) => [...items, job]);
      }),
    [],
  );
  if (!failures.length) return null;
  return (
    <div className="job-failures">
      {failures.map((job) => {
        const { plate } = job.info as { plate?: number };
        return (
          <FailureNotice
            key={job.id}
            label={
              <strong>
                {job.kind === 'slice' && plate !== undefined ? `${t('Plate')} ${plate + 1}` : job.kind}
              </strong>
            }
            message={job.error || job.message}
            dismiss={() => setFailures((items) => items.filter((item) => item !== job))}
          />
        );
      })}
    </div>
  );
}
