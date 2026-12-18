import { JobFailures } from './FailureNotice';
import { useEffect, useRef } from 'react';
import { useIsMutating } from '@tanstack/react-query';
import { usePreferences } from './preferences';
import { useSliceJob } from '../prepare/slicing';
import { useSlicePlate, useSliceResult, useSliceRequests, SLICE_PLATE } from '../api/projects';
import { ModelImport } from './ModelImport';
import { Projects } from './Projects';
import { useCurrentProject, useProject } from '../api/projects';
import { useAutosave } from '../api/recovery';
import { useServerEvents } from '../api/serverEvents';
import { DevicePage } from '../device/DevicePage';
import { PreparePage } from '../prepare/PreparePage';
import { StatusBar } from './StatusBar';
import { TopBar } from './TopBar';
import { useTab } from './routes';
import { useTabLabel } from './tabLabels';
import { useApplyTheme } from './theme';

function BackgroundSlice() {
  const id = useCurrentProject((s) => s.id);
  const plate = useCurrentProject((s) => s.plate);
  const scene = useProject().data;
  const revision = scene?.revision;
  const result = useSliceResult(id, plate);
  const running = useSliceJob(id, plate)?.state === 'running';
  const busy = useIsMutating({ mutationKey: SLICE_PLATE });
  const { mutate } = useSlicePlate();
  const last = useRef('');
  const requested = useSliceRequests((s) => s.revisions[`${id}/${plate}`]);
  const ready =
    !!scene?.objects.some((o) => o.instances.some((i) => i.plate === plate && i.printable)) &&
    result.isSuccess &&
    (result.data.state !== 'done' || result.data.stale);
  useEffect(() => {
    const key = `${id}/${plate}/${revision}`;
    if (!id || !ready || busy || running || requested === revision || last.current === key) return;
    const timer = setTimeout(() => {
      last.current = key;
      mutate({ id, plate });
    }, 5000);
    return () => clearTimeout(timer);
  }, [id, plate, revision, ready, busy, running, requested, mutate]);
  return null;
}

export function App() {
  useApplyTheme();
  const id = useCurrentProject((s) => s.id);
  const project = useProject().data;
  useAutosave(project);
  useServerEvents();
  const tab = useTab();
  const label = useTabLabel();
  const background = usePreferences((s) => s.backgroundSlice);
  return (
    <div className="shell">
      <TopBar />
      {background && tab === 'prepare' && <BackgroundSlice />}
      <ModelImport />
      <main className="page" data-tab={tab} aria-label={label(tab)}>
        {(tab === 'home' || tab === 'project') && <Projects />}
        {tab === 'device' && <DevicePage />}
        {(tab === 'prepare' || tab === 'preview') && <PreparePage key={id} preview={tab === 'preview'} />}
      </main>
      <JobFailures />
      <StatusBar />
    </div>
  );
}
