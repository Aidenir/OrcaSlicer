import { useHealth } from '../api/queries';
import { useT } from '../i18n/store';

/** The connection to orca-server, and which build it is. */
export function StatusBar() {
  const { t } = useT();
  const health = useHealth();

  const [state, text] = health.isPending
    ? (['connecting', t('Connecting...')] as const)
    : health.isError
      ? (['offline', t('Offline')] as const)
      : (['online', t('Online')] as const);

  return (
    <footer className="statusbar">
      <span className="statusbar-connection" data-state={state} role="status">
        <span className="statusbar-dot" aria-hidden="true" />
        {text}
      </span>
      {health.data && (
        <span className="statusbar-version">
          {health.data.app} {health.data.version}
        </span>
      )}
    </footer>
  );
}
