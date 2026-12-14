import { useJobs, type Job } from '../api/jobs';

/** The latest slice job of a project's plate (from 0), running or finished. */
export function useSliceJob(project: string | undefined, plate: number): Job | undefined {
  return useJobs((state) => {
    let latest: Job | undefined;
    for (const job of Object.values(state.jobs)) {
      const info = job.info as { project?: string; plate?: number };
      if (job.kind === 'slice' && info.project === project && info.plate === plate)
        if (!latest || job.created >= latest.created) latest = job;
    }
    return latest;
  });
}
