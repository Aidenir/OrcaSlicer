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

export function App() {
  useApplyTheme();
  const id = useCurrentProject((s) => s.id);
  const project = useProject().data;
  useAutosave(project);
  useServerEvents();
  const tab = useTab();
  const label = useTabLabel();
  return (
    <div className="shell">
      <TopBar />
      <ModelImport />
      <main className="page" data-tab={tab} aria-label={label(tab)}>
        {(tab === 'home' || tab === 'project') && <Projects />}
        {tab === 'device' && <DevicePage />}
        {(tab === 'prepare' || tab === 'preview') && <PreparePage key={id} preview={tab === 'preview'} />}
      </main>
      <StatusBar />
    </div>
  );
}
