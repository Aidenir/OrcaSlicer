import { useState } from 'react';

import {
  gcodeUrl,
  useExportSlicedPlate,
  useCurrentProject,
  useProject,
  useSlicePlate,
  useSliceResult,
} from '../api/projects';
import { useJobs } from '../api/jobs';
import { format } from '../i18n/format';
import { navigate } from '../app/routes';
import { useT } from '../i18n/store';
import { PrintDialog } from './PrintDialog';
import { SplitButton } from './SplitButton';

type SliceMode = 'plate' | 'all';
type PrintMode =
  'print_plate' | 'print_all' | 'send' | 'send_all' | 'export_sliced' | 'export_all_sliced' | 'export_gcode';

// The desktop remembers the chosen print mode (app config "print_select_type"); so does the browser.
function useRemembered<T extends string>(key: string, fallback: T): [T, (value: T) => void] {
  const [value, setValue] = useState<T>(() => (localStorage.getItem(key) as T | null) ?? fallback);
  return [
    value,
    (next) => {
      localStorage.setItem(key, next);
      setValue(next);
    },
  ];
}

/** The desktop's "Slice plate" and "Print plate" buttons, at the right of the top bar. */
export function SliceButtons() {
  const { t } = useT();
  const id = useCurrentProject((s) => s.id);
  const plate = useCurrentProject((s) => s.plate);
  const project = useProject();
  const slice = useSlicePlate();
  const archive = useExportSlicedPlate();
  // The selected plate can finish while the server is still working through Slice all.
  const job = useJobs((state) => {
    let active;
    for (const candidate of Object.values(state.jobs)) {
      const info = candidate.info as { project?: string };
      if (candidate.kind !== 'slice' || candidate.state !== 'running' || info.project !== id) continue;
      if (!active || candidate.percent > active.percent) active = candidate;
    }
    return active;
  });
  const result = useSliceResult(id, plate).data;
  const [sliceMode, setSliceMode] = useRemembered<SliceMode>('orca.sliceMode', 'plate');
  const [review, setReview] = useState<{ plate: number | null; sendOnly: boolean }>();
  const [printMode, setPrintMode] = useRemembered<PrintMode>('orca.printMode', 'export_gcode');

  const objects = project.data?.objects ?? [];
  const filled = (index: number) =>
    objects.some((o) => o.instances.some((i) => i.plate === index && i.printable));
  const plates = (project.data?.plates ?? []).map((p) => p.index).filter(filled);
  const running = job !== undefined;
  const progress =
    job &&
    (plates.length > 1
      ? format(t('Slicing plate %1%: %2%'), (job.info as { plate: number }).plate + 1, job.percent + '%')
      : `${t('Slicing')} ${job.percent}%`);
  const sliced = result?.state === 'done' && !result.stale;
  // Paths beyond the plate keep the desktop from printing or exporting the plate.
  const printable = sliced && result.printable !== false;

  const runSlice = async (mode: SliceMode) => {
    if (id === undefined) return;
    // Plater::priv::on_action_slice_plate(): the desktop shows the Preview while it slices.
    navigate('preview');
    // The server slices one plate at a time; it queues the others.
    const targets = mode === 'all' ? plates : [plate];
    if (!targets.includes(plate) && targets.length) useCurrentProject.getState().setPlate(targets[0]!);
    for (const index of targets) {
      // useSlicePlate records each rejection for Review. Still submit the remaining plates.
      await slice.mutateAsync({ id, plate: index }).catch(() => undefined);
    }
  };
  const runPrint = (mode: PrintMode) => {
    if (id === undefined) return;
    if (mode === 'export_all_sliced') {
      archive.mutate({ id, all: true });
      return;
    }
    if (mode === 'print_plate' || mode === 'print_all' || mode === 'send' || mode === 'send_all') {
      setReview({
        plate: mode === 'print_all' || mode === 'send_all' ? null : plate,
        sendOnly: mode === 'send' || mode === 'send_all',
      });
      return;
    }
    if (mode === 'export_sliced' && result?.slice_id) {
      archive.mutate({ id, plate, slice: result.slice_id });
      return;
    }
    if (mode !== 'export_gcode') return;
    const a = document.createElement('a');
    a.href = gcodeUrl(id, plate);
    a.download = result?.gcode_name ?? '';
    a.click();
  };

  return (
    <>
      <SplitButton<SliceMode>
        compactLabel={t('Slice')}
        compactIcon={<path d="M12 2 2 7l10 5 10-5-10-5ZM2 12l10 5 10-5M2 17l10 5 10-5" />}
        menuLabel={t('Slice plate')}
        arrowLabel={t('Options')}
        options={[
          { value: 'all', label: t('Slice all') },
          { value: 'plate', label: t('Slice plate') },
        ]}
        mode={sliceMode}
        onMode={setSliceMode}
        onRun={(mode) => void runSlice(mode)}
        label={progress}
        isDisabled={(mode) =>
          id === undefined ||
          running ||
          slice.isPending ||
          (mode === 'all' ? plates.length === 0 : !filled(plate))
        }
      />
      <SplitButton<PrintMode>
        compactLabel={t('Export')}
        compactIcon={<path d="M12 16V3m-5 5 5-5 5 5M3 14v5a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-5" />}
        menuLabel={t('Print plate')}
        arrowLabel={t('Options')}
        options={[
          { value: 'print_plate', label: t('Print plate') },
          { value: 'print_all', label: t('Print all') },
          { value: 'send', label: t('Send') },
          { value: 'send_all', label: t('Send all') },
          { value: 'export_sliced', label: t('Export plate sliced file') },
          { value: 'export_all_sliced', label: t('Export all sliced file') },
          { value: 'export_gcode', label: t('Export G-code file') },
        ]}
        mode={printMode}
        onMode={setPrintMode}
        onRun={runPrint}
        label={archive.isPending ? t('Exporting sliced file…') : undefined}
        isDisabled={(mode) =>
          archive.isPending ||
          (mode === 'print_all' || mode === 'send_all' || mode === 'export_all_sliced'
            ? !plates.length || running
            : !printable || (mode === 'export_sliced' && !result?.slice_id))
        }
      />
      {archive.error && (
        <div className="archive-error" role="alert">
          {archive.error.message}
          <button type="button" onClick={() => archive.reset()}>
            {t('Close')}
          </button>
        </div>
      )}
      {review !== undefined && id && (
        <PrintDialog
          sendOnly={review.sendOnly}
          id={id}
          plate={review.plate}
          onClose={() => setReview(undefined)}
        />
      )}
    </>
  );
}
