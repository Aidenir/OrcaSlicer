import { create } from 'zustand';

import { api, unwrap } from './client';
import type { ServerEvent } from './events';
import type { components } from './schema.gen';

export type Job = components['schemas']['Job'];

interface JobsState {
  lastFailure?: Job;
  /** By id; the running jobs and the latest finished ones. */
  jobs: Record<string, Job>;
  /** Replaces the jobs with the server's list. */
  replace(jobs: Job[], before?: Record<string, Job>): void;
  /** Applies a job.* event; other events are ignored. */
  apply(event: ServerEvent): void;
}

const finished = (job: Job | undefined) => job !== undefined && job.state !== 'running';

export const useJobs = create<JobsState>()((set) => ({
  jobs: {},
  replace: (list, before) =>
    set((state) => {
      const jobs: Record<string, Job> = {};
      // A list read while events arrived may be older than them: a job that has finished stays so.
      for (const job of list) jobs[job.id] = finished(state.jobs[job.id]) ? state.jobs[job.id]! : job;
      // WebSocket updates can beat the initial HTTP snapshot, including a new
      // job that is absent from the snapshot entirely.
      if (before) {
        for (const [id, current] of Object.entries(state.jobs)) {
          if (current !== before[id] && !finished(jobs[id])) jobs[id] = current;
        }
      }
      return { jobs };
    }),
  apply: (event) =>
    set((state) => {
      const data = event.data as Partial<Job> & { id?: string; warning?: Job['warnings'][number] };
      if (!data || typeof data.id !== 'string' || !event.type.startsWith('job.')) return state;
      const current = state.jobs[data.id];
      switch (event.type) {
        case 'job.started':
        case 'job.finished': {
          const job = data as Job;
          return {
            jobs: { ...state.jobs, [data.id]: job },
            lastFailure: job.state === 'failed' && current?.state !== 'failed' ? job : state.lastFailure,
          };
        }
        case 'job.progress':
          if (!current || finished(current)) return state;
          return {
            jobs: {
              ...state.jobs,
              [data.id]: {
                ...current,
                percent: data.percent ?? current.percent,
                message: data.message ?? current.message,
              },
            },
          };
        case 'job.warning':
          if (!current || data.warning === undefined) return state;
          return {
            jobs: { ...state.jobs, [data.id]: { ...current, warnings: [...current.warnings, data.warning] } },
          };
        default:
          return state;
      }
    }),
}));

export async function refreshJobs(): Promise<void> {
  const before = useJobs.getState().jobs;
  const { jobs } = await unwrap(api.GET('/api/v1/jobs'));
  useJobs.getState().replace(jobs, before);
}

export async function cancelJob(id: string): Promise<void> {
  await unwrap(api.POST('/api/v1/jobs/{id}/cancel', { params: { path: { id } } }));
}

/** The running job started last, which the status bar shows. */
export function latestRunning(jobs: Record<string, Job>): Job | undefined {
  let latest: Job | undefined;
  for (const job of Object.values(jobs))
    if (job.state === 'running' && (!latest || job.created >= latest.created)) latest = job;
  return latest;
}
