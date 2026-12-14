// Opens the demo page of the WebAssembly build of libvgcode (webui/wasm/vgcode) in headless
// Chromium and checks that it draws the synthetic toolpaths, with and without shadows, without
// errors:   node scripts/vgcode-smoke.mjs <wasm build dir>
import { chromium } from '@playwright/test';
import { createReadStream, existsSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join, resolve } from 'node:path';

const root = resolve(process.argv[2] ?? 'build-wasm');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.wasm': 'application/wasm' };
const server = createServer((req, res) => {
  const file = join(root, new URL(req.url, 'http://x').pathname.replace(/^\/$/, '/index.html'));
  if (!file.startsWith(root) || !existsSync(file)) return res.writeHead(404).end();
  res.writeHead(200, { 'Content-Type': types[extname(file)] ?? 'application/octet-stream' });
  createReadStream(file).pipe(res);
});
await new Promise((ok) => server.listen(0, '127.0.0.1', ok));

const browser = await chromium.launch({ args: ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const failures = [];
try {
  const page = await browser.newPage({ viewport: { width: 800, height: 600 } });
  page.on('pageerror', (e) => failures.push(`page error: ${e.message}`));
  page.on('console', (m) => m.type() === 'error' && failures.push(`console: ${m.text()}`));
  await page.goto(`http://127.0.0.1:${server.address().port}/index.html?layers=60&segments=90`);
  await page.waitForFunction(() => window.vgcodeStats?.frames > 0, null, { timeout: 60000 });

  // Share of the canvas that is not background, read back from the drawn frame.
  const coverage = () =>
    page.evaluate(async () => {
      await window.vgcode.renderNow();
      const canvas = document.getElementById('view');
      const gl = canvas.getContext('webgl2');
      window.vgcode.requestRender();
      await new Promise((r) => requestAnimationFrame(r));
      const px = new Uint8Array(canvas.width * canvas.height * 4);
      gl.readPixels(0, 0, canvas.width, canvas.height, gl.RGBA, gl.UNSIGNED_BYTE, px);
      let drawn = 0;
      for (let i = 0; i < px.length; i += 4)
        if (Math.abs(px[i] - 45) + Math.abs(px[i + 1] - 45) + Math.abs(px[i + 2] - 49) > 12) drawn++;
      return drawn / (px.length / 4);
    });

  const stats = await page.evaluate(() => window.vgcodeStats);
  if (!(stats.vertices > 1000)) failures.push(`expected toolpaths, got ${stats.vertices} vertices`);
  const plain = await coverage();
  await page.evaluate(() => window.vgcode.viewer.setShadows(true));
  const shadowed = await coverage();
  console.log(
    `vertices ${stats.vertices}, drawn ${(plain * 100).toFixed(1)}% of the canvas, ${(shadowed * 100).toFixed(1)}% with shadows`,
  );
  if (plain < 0.05) failures.push('nothing drawn');
  if (shadowed < 0.05) failures.push('nothing drawn with shadows');
} finally {
  await browser.close();
  server.close();
}
if (failures.length) {
  console.error(failures.join('\n'));
  process.exit(1);
}
