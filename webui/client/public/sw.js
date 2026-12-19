// Only top-level app navigation gets a fallback. No API interception or stale assets.
// `base` is where the client is served from: '/', or a sub-path such as '/api/ingress/orca/'.
const base = new URL(self.registration.scope).pathname;
self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.mode !== 'navigate' || request.method !== 'GET') return;
  const url = new URL(request.url);
  if (
    url.origin !== self.location.origin ||
    !url.pathname.startsWith(base) ||
    !/^(home|project|prepare|preview|device)?$/.test(url.pathname.slice(base.length))
  )
    return;
  event.respondWith(
    fetch(request).catch(
      () =>
        new Response(
          `<!doctype html><html lang="en"><meta name="viewport" content="width=device-width, initial-scale=1">
    <title>OrcaSlicer offline</title><style>body{background:#303134;color:white;font:16px/1.6 system-ui;padding:10%;max-width:32rem;margin:auto}a{display:inline-block;background:#00695c;color:white;padding:12px 24px;text-decoration:none;border-radius:6px}</style>
    <h1>OrcaSlicer offline</h1><p>Connect to your slicer server to open projects and slice. Recovery copies stay in this browser.</p><a href="${base}home">Try again</a></html>`,
          { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } },
        ),
    ),
  );
});

self.addEventListener('push', (event) => {
  event.waitUntil(
    (async () => {
      let body = 'Check your printer status.';
      try {
        const sub = await self.registration.pushManager.getSubscription();
        if (sub) {
          const response = await fetch(`${base}api/v1/notifications`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'status', endpoint: sub.endpoint }),
          });
          if (response.ok) {
            const { status } = await response.json();
            if (status === 'FINISH') body = 'Print finished';
            if (status === 'FAILED') body = 'Print failed';
          }
        }
      } catch {
        // The service must still display the alert if the server is unreachable.
      }
      await self.registration.showNotification('OrcaSlicer', { body });
    })(),
  );
});
self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(self.clients.openWindow(`${base}device`));
});
