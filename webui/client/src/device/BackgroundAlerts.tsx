import { useEffect, useState } from 'react';
import { useT } from '../i18n/store';

async function request(action: string, device: string, endpoint?: string) {
  const response = await fetch('/api/v1/notifications', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action, device, endpoint }),
  });
  if (!response.ok) throw new Error('Subscription failed');
  return response.json() as Promise<{ key: string; enabled: boolean }>;
}

export function BackgroundAlerts({ device }: { device: string }) {
  const { t } = useT();
  const [enabled, setEnabled] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const supported = window.isSecureContext && 'PushManager' in window && 'serviceWorker' in navigator;
  useEffect(() => {
    if (!supported) return;
    let current = true;
    void navigator.serviceWorker.ready
      .then(async (registration) => {
        const sub = await registration.pushManager.getSubscription();
        if (!sub) return;
        const info = await request('status', device, sub.endpoint);
        if (current) setEnabled(info.enabled);
      })
      .catch(() => undefined);
    return () => {
      current = false;
    };
  }, [device, supported]);
  if (!supported) return null;
  async function change(checked: boolean) {
    setBusy(true);
    setFailed(false);
    try {
      if (checked && (await Notification.requestPermission()) !== 'granted') throw new Error();
      const registration = await navigator.serviceWorker.getRegistration();
      if (!registration) throw new Error();
      const push = registration.pushManager;
      let subscription = await push.getSubscription();
      if (checked && !subscription) {
        const { key } = await request('key', device);
        const bytes = Uint8Array.from(atob(key.replace(/-/g, '+').replace(/_/g, '/')), (c) =>
          c.charCodeAt(0),
        );
        subscription = await push.subscribe({ userVisibleOnly: true, applicationServerKey: bytes });
      }
      if (subscription) {
        const result = await request(checked ? 'subscribe' : 'unsubscribe', device, subscription.endpoint);
        setEnabled(result.enabled);
      } else setEnabled(false);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div>
      <label>
        <input
          type="checkbox"
          checked={enabled}
          disabled={busy}
          onChange={(e) => void change(e.target.checked)}
        />{' '}
        {t('Notify me when printing finishes or fails, even with this tab closed')}
      </label>
      {failed && (
        <small role="alert">
          {t('Background notifications unavailable. Check site permissions and browser support.')}
        </small>
      )}
    </div>
  );
}
