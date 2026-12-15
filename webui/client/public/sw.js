// Only top-level app navigation gets a fallback. No API interception or stale assets.
self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.mode !== 'navigate' || request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || !/^\/(home|project|prepare|preview|device)?$/.test(url.pathname))
    return;
  event.respondWith(
    fetch(request).catch(
      () =>
        new Response(
          `<!doctype html><html lang="en"><meta name="viewport" content="width=device-width, initial-scale=1">
    <title>OrcaSlicer offline</title><style>body{background:#303134;color:white;font:16px/1.6 system-ui;padding:10%;max-width:32rem;margin:auto}a{display:inline-block;background:#00695c;color:white;padding:12px 24px;text-decoration:none;border-radius:6px}</style>
    <h1>OrcaSlicer offline</h1><p>Connect to your slicer server to open projects and slice. Recovery copies stay in this browser.</p><a href="/home">Try again</a></html>`,
          { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } },
        ),
    ),
  );
});
