import { useState } from 'react';

import {
  gcodeUrl,
  useExportSlicedPlate,
  useCurrentProject,
  useProject,
  useSlicePlate,
  useSliceResult,
} from '../api/projects';
import { navigate } from '../app/routes';
import { useT } from '../i18n/store';
import { PrintDialog } from './PrintDialog';
import { SplitButton } from './SplitButton';
import { useSliceJob } from './slicing';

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
  const job = useSliceJob(id, plate);
  const result = useSliceResult(id, plate).data;
  const [sliceMode, setSliceMode] = useRemembered<SliceMode>('orca.sliceMode', 'plate');
  const [review, setReview] = useState<number | null>();
  const [printMode, setPrintMode] = useRemembered<PrintMode>('orca.printMode', 'export_gcode');

  const objects = project.data?.objects ?? [];
  const filled = (index: number) => objects.some((o) => o.instances.some((i) => i.plate === index));
  const plates = (project.data?.plates ?? []).map((p) => p.index).filter(filled);
  const running = job?.state === 'running';
  const sliced = result?.state === 'done' && !result.stale;
  // Paths beyond the plate keep the desktop from printing or exporting the plate.
  const printable = sliced && result.printable !== false;

  const runSlice = async () => {
    if (id === undefined) return;
    // Plater::priv::on_action_slice_plate(): the desktop shows the Preview while it slices.
    navigate('preview');
    // The server slices one plate at a time; it queues the others.
    for (const index of sliceMode === 'all' ? plates : [plate]) await slice.mutateAsync({ id, plate: index });
  };
  const runPrint = () => {
    if (id === undefined) return;
    if (printMode === 'export_all_sliced') {
      archive.mutate({ id, all: true });
      return;
    }
    if (
      printMode === 'print_plate' ||
      printMode === 'print_all' ||
      printMode === 'send' ||
      printMode === 'send_all'
    ) {
      setReview(printMode === 'print_all' || printMode === 'send_all' ? null : plate);
      return;
    }
    if (printMode === 'export_sliced' && result?.slice_id) {
      archive.mutate({ id, plate, slice: result.slice_id });
      return;
    }
    if (printMode !== 'export_gcode') return;
    const a = document.createElement('a');
    a.href = gcodeUrl(id, plate);
    a.download = result?.gcode_name ?? '';
    a.click();
  };

  return (
    <>
      <SplitButton<SliceMode>
        menuLabel={t('Slice plate')}
        arrowLabel={t('Options')}
        options={[
          { value: 'all', label: t('Slice all') },
          { value: 'plate', label: t('Slice plate') },
        ]}
        mode={sliceMode}
        onMode={setSliceMode}
        onRun={() => void runSlice().catch(() => undefined)}
        label={running ? `${t('Slicing')} ${job.percent}%` : undefined}
        disabled={
          id === undefined ||
          running ||
          slice.isPending ||
          (sliceMode === 'all' ? plates.length === 0 : !filled(plate))
        }
      />
      <SplitButton<PrintMode>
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
        disabled={
          archive.isPending ||
          (printMode === 'print_all' || printMode === 'send_all' || printMode === 'export_all_sliced'
            ? !plates.length || running
            : !printable || (printMode === 'export_sliced' && !result?.slice_id))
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
          sendOnly={printMode === 'send' || printMode === 'send_all'}
          id={id}
          plate={review}
          onClose={() => setReview(undefined)}
        />
      )}
    </>
  );
}
