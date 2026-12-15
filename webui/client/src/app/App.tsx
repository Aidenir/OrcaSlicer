import { useServerEvents } from '../api/serverEvents';
import { PreparePage } from '../prepare/PreparePage';
import { StatusBar } from './StatusBar';
import { TopBar } from './TopBar';
import { useTab } from './routes';
import { useTabLabel } from './tabLabels';
import { useApplyTheme } from './theme';

export function App() {
  useApplyTheme();
  useServerEvents();
  const tab = useTab();
  const label = useTabLabel();
  return (
    <div className="shell">
      <TopBar />
      <main className="page" data-tab={tab} aria-label={label(tab)}>
        {(tab === 'prepare' || tab === 'preview') && <PreparePage preview={tab === 'preview'} />}
      </main>
      <StatusBar />
    </div>
  );
}
