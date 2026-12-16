import { beforeEach, describe, expect, it } from 'vitest';

import { latestRunning, useJobs, type Job } from './jobs';

const job = (id: string, overrides: Partial<Job> = {}): Job => ({
  id,
  kind: 'slice',
  info: {},
  state: 'running',
  percent: 0,
  message: '',
  warnings: [],
  created: Number(id),
  ...overrides,
});

const apply = (seq: number, type: string, data: object) => useJobs.getState().apply({ seq, type, data });

describe('jobs store', () => {
  beforeEach(() => useJobs.setState({ jobs: {} }));

  it('follows a job from start to finish', () => {
    apply(1, 'job.started', job('1'));
    apply(2, 'job.progress', { id: '1', percent: 40, message: 'Generating perimeters' });
    apply(3, 'job.warning', { id: '1', warning: { message: 'thin wall' } });
    let current = useJobs.getState().jobs['1']!;
    expect(current.percent).toBe(40);
    expect(current.message).toBe('Generating perimeters');
    expect(current.warnings).toHaveLength(1);
    apply(4, 'job.finished', job('1', { state: 'done', percent: 100 }));
    current = useJobs.getState().jobs['1']!;
    expect(current.state).toBe('done');
    // progress that arrives late does not reopen it
    apply(5, 'job.progress', { id: '1', percent: 90, message: 'late' });
    expect(useJobs.getState().jobs['1']!.percent).toBe(100);
  });

  it('keeps a finished job when an older list arrives', () => {
    apply(1, 'job.finished', job('1', { state: 'cancelled' }));
    useJobs.getState().replace([job('1'), job('2')]);
    expect(useJobs.getState().jobs['1']!.state).toBe('cancelled');
    expect(useJobs.getState().jobs['2']!.state).toBe('running');
  });

  it('keeps new jobs and progress received while loading the job list', () => {
    useJobs.getState().replace([job('1'), job('3')]);
    const before = useJobs.getState().jobs;
    apply(1, 'job.started', job('2'));
    apply(2, 'job.progress', { id: '1', percent: 40 });
    useJobs.getState().replace([job('1')], before);
    const jobs = useJobs.getState().jobs;
    expect(jobs['1']?.percent).toBe(40);
    expect(jobs['2']?.state).toBe('running');
    expect(jobs['3']).toBeUndefined();
  });

  it('ignores other events', () => {
    apply(1, 'project.changed', { id: '1' });
    expect(useJobs.getState().jobs).toEqual({});
  });

  it('picks the running job started last', () => {
    const jobs = { 1: job('1'), 2: job('2', { state: 'done' }), 3: job('3') };
    expect(latestRunning(jobs)?.id).toBe('3');
    expect(latestRunning({})).toBeUndefined();
  });
});
