import { create } from 'zustand';
import { useT } from '../i18n/store';

interface InstallPrompt extends Event {
  prompt(): Promise<unknown>;
}
const useInstall = create<{ offer?: InstallPrompt; installed: boolean }>(() => ({
  installed:
    window.matchMedia('(display-mode: standalone)').matches ||
    !!(navigator as Navigator & { standalone?: boolean }).standalone,
}));

// The event can arrive before Home is mounted.
window.addEventListener('beforeinstallprompt', (event) => {
  event.preventDefault();
  useInstall.setState({ offer: event as InstallPrompt });
});
window.addEventListener('appinstalled', () => useInstall.setState({ installed: true, offer: undefined }));

export function Install() {
  const { t } = useT();
  const { offer, installed } = useInstall();
  if (installed) return null;
  return (
    <section className="install">
      <h2>{t('Install OrcaSlicer')}</h2>
      {!window.isSecureContext ? (
        <p>{t('Open this server over HTTPS to install the app.')}</p>
      ) : offer ? (
        <button
          className="primary"
          onClick={() => {
            useInstall.setState({ offer: undefined });
            void offer.prompt().catch(() => {
              /* Browser menu remains available. */
            });
          }}
        >
          {t('Install app')}
        </button>
      ) : (
        <p>
          {t(
            'On iPhone or iPad, use Share → Add to Home Screen in Safari. On Android, choose Install app or Add to Home screen from the browser menu.',
          )}
        </p>
      )}
    </section>
  );
}
