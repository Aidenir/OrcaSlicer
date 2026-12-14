// A bare page around the WebAssembly build of libvgcode: an orbit camera, the layer range, the
// view type and the realistic-view switches, and timings. Not part of the client.
import createVGCodeModule from './vgcode.js';

// libvgcode's EViewType, in order (src/libvgcode/include/Types.hpp).
const VIEW_TYPES = ['Summary', 'Feature type', 'Color print', 'Speed', 'Actual speed', 'Height', 'Width',
  'Volumetric flow rate', 'Actual volumetric flow rate', 'Layer time (linear)', 'Layer time (logarithmic)', 'Fan speed',
  'Temperature', 'Pressure advance', 'Acceleration', 'Jerk', 'Tool'];
const OPTION_TRAVELS = 0;

const $ = (id) => document.getElementById(id);
const canvas = $('view');
const stats = { load: 0, frames: 0, benchmark: 0 };

const t0 = performance.now();
const Module = await createVGCodeModule();
const viewer = new Module.VGCodeViewer('#view');
stats.init = performance.now() - t0;

// ---- camera: orbit around the toolpaths' centre, column-major matrices ----
const camera = { yaw: -0.6, pitch: 0.9, distance: 150, target: [128, 128, 10] };

function lookAt(eye, target, up) {
  const sub = (a, b) => a.map((v, i) => v - b[i]);
  const norm = (v) => { const l = Math.hypot(...v) || 1; return v.map((x) => x / l); };
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const z = norm(sub(eye, target)), x = norm(cross(up, z)), y = cross(z, x);
  return [x[0], y[0], z[0], 0, x[1], y[1], z[1], 0, x[2], y[2], z[2], 0, -dot(x, eye), -dot(y, eye), -dot(z, eye), 1];
}

function perspective(fovy, aspect, near, far) {
  const f = 1 / Math.tan(fovy / 2);
  return [f / aspect, 0, 0, 0, 0, f, 0, 0, 0, 0, (far + near) / (near - far), -1, 0, 0, (2 * far * near) / (near - far), 0];
}

function matrices() {
  const { yaw, pitch, distance, target } = camera;
  const eye = [target[0] + distance * Math.cos(pitch) * Math.cos(yaw), target[1] + distance * Math.cos(pitch) * Math.sin(yaw),
    target[2] + distance * Math.sin(pitch)];
  return { view: lookAt(eye, target, [0, 0, 1]), projection: perspective(Math.PI / 4, canvas.width / canvas.height, 1, 5000) };
}

function frameToolpaths() {
  const b = viewer.getBoundingBox();
  if (!(b[3] > b[0])) return;
  camera.target = [(b[0] + b[3]) / 2, (b[1] + b[4]) / 2, (b[2] + b[5]) / 2];
  camera.distance = 1.6 * Math.hypot(b[3] - b[0], b[4] - b[1], b[5] - b[2]);
}

// ---- drawing ----
let pending = false;
function requestRender() {
  if (pending) return;
  pending = true;
  requestAnimationFrame(() => {
    pending = false;
    const dpr = window.devicePixelRatio || 1;
    const w = Math.round(canvas.clientWidth * dpr), h = Math.round(canvas.clientHeight * dpr);
    if (canvas.width !== w || canvas.height !== h) { canvas.width = w; canvas.height = h; }
    const { view, projection } = matrices();
    viewer.render(view, projection, w, h, [0.176, 0.176, 0.192]);
    stats.frames++;
    showStats();
  });
}

function showStats() {
  const mb = (bytes) => (bytes / 1048576).toFixed(1) + ' MB';
  $('stats').textContent = [
    `module init ${stats.init.toFixed(0)} ms`,
    `vertices ${viewer.getVerticesCount().toLocaleString()}`,
    stats.bytes ? `file ${mb(stats.bytes)}` : '',
    `load ${stats.load.toFixed(0)} ms`,
    stats.benchmark ? `benchmark ${stats.benchmark.toFixed(1)} ms a frame (${(1000 / stats.benchmark).toFixed(0)} fps)` : '',
    `CPU ${mb(viewer.getUsedCpuMemory())}, GPU ${mb(viewer.getUsedGpuMemory())}`,
    `wasm heap ${mb(Module.HEAPU8.length)}`,
  ].filter(Boolean).join('\n');
  window.vgcodeStats = { ...stats, vertices: viewer.getVerticesCount(), gpu: viewer.getUsedGpuMemory() };
}

function afterLoad(started) {
  stats.load = performance.now() - started;
  stats.frames = 0;
  stats.benchmark = 0;
  const layers = viewer.getLayersCount();
  for (const id of ['layer-min', 'layer-max']) $(id).max = String(Math.max(0, layers - 1));
  $('layer-min').value = '0';
  $('layer-max').value = String(Math.max(0, layers - 1));
  frameToolpaths();
  requestRender();
}

function loadDemo() {
  const started = performance.now();
  viewer.loadDemo(Number($('demo-layers').value), Number($('demo-segments').value));
  stats.bytes = 0;
  afterLoad(started);
}

async function loadBytes(bytes) {
  const started = performance.now();
  viewer.load(bytes);
  stats.bytes = bytes.length;
  afterLoad(started);
}

// Orbits the camera through 60 frames and times them from the first to the last, which covers the
// GPU's work as the browser presents each frame (a time taken around render() covers only its
// submission). Capped by the display's refresh rate.
async function benchmark(frames = 60) {
  const next = () => new Promise((resolve) => requestAnimationFrame(resolve));
  await next();
  const start = performance.now();
  for (let i = 0; i < frames; i++) {
    camera.yaw += (2 * Math.PI) / frames;
    requestRender();
    await next();
  }
  await next();
  stats.benchmark = (performance.now() - start) / frames;
  showStats();
  return stats.benchmark;
}

// ---- controls ----
VIEW_TYPES.forEach((name, i) => $('view-type').add(new Option(name, String(i))));
$('view-type').value = String(viewer.getViewType());
$('view-type').onchange = (e) => { viewer.setViewType(Number(e.target.value)); requestRender(); };
$('demo-load').onclick = loadDemo;
$('benchmark').onclick = () => benchmark();
$('file').onchange = async (e) => { const f = e.target.files[0]; if (f) await loadBytes(new Uint8Array(await f.arrayBuffer())); };
const range = () => {
  const lo = Number($('layer-min').value), hi = Number($('layer-max').value);
  viewer.setLayersViewRange(Math.min(lo, hi), Math.max(lo, hi));
  requestRender();
};
$('layer-min').oninput = range;
$('layer-max').oninput = range;
$('shadows').onchange = (e) => { viewer.setShadows(e.target.checked); requestRender(); };
$('gloss').onchange = (e) => { viewer.setGloss(e.target.checked); requestRender(); };
$('travels').checked = viewer.isOptionVisible(OPTION_TRAVELS);
$('travels').onchange = () => { viewer.toggleOptionVisibility(OPTION_TRAVELS); requestRender(); };

let drag = null;
canvas.onpointerdown = (e) => { drag = { x: e.clientX, y: e.clientY }; canvas.setPointerCapture(e.pointerId); };
canvas.onpointerup = () => { drag = null; };
canvas.onpointermove = (e) => {
  if (!drag) return;
  camera.yaw -= (e.clientX - drag.x) * 0.01;
  camera.pitch = Math.max(-1.5, Math.min(1.5, camera.pitch + (e.clientY - drag.y) * 0.01));
  drag = { x: e.clientX, y: e.clientY };
  requestRender();
};
canvas.onwheel = (e) => { e.preventDefault(); camera.distance *= Math.exp(e.deltaY * 0.001); requestRender(); };
window.onresize = requestRender;

// Hooks for automated runs (performance measurements, screenshots).
window.vgcode = { Module, viewer, loadDemo, loadBytes, requestRender, camera, benchmark,
  renderNow: () => new Promise((resolve) => { requestRender(); requestAnimationFrame(() => requestAnimationFrame(resolve)); }) };

const params = new URLSearchParams(location.search);
if (params.has('layers')) $('demo-layers').value = params.get('layers');
if (params.has('segments')) $('demo-segments').value = params.get('segments');
loadDemo();
