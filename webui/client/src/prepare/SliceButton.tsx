import { useCurrentProject, useProject, useSlicePlate } from '../api/projects';
import { useT } from '../i18n/store';
import { useSliceJob } from './slicing';

/** The desktop's "Slice plate" button, at the right of the top bar. */
export function SliceButton() {
  const { t } = useT();
  const id = useCurrentProject((s) => s.id);
  const plate = useCurrentProject((s) => s.plate);
  const project = useProject();
  const slice = useSlicePlate();
  const job = useSliceJob(id, plate);
  const running = job?.state === 'running';
  const empty = !project.data?.objects.some((o) => o.instances.some((i) => i.plate === plate));

  return (
    <button
      type="button"
      className="topbar-slice"
      disabled={id === undefined || empty || running || slice.isPending}
      onClick={() => id !== undefined && slice.mutate({ id, plate })}
    >
      {running ? `${t('Slicing')} ${job.percent}%` : t('Slice plate')}
    </button>
  );
}
