import * as T from 'three';
import { paintOverlay, type PaintPatch } from './paintOverlay';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import type { ModelObject } from '../api/projects';
import { geometry } from '../scene/geometry';

export type Hit = { point: T.Vector3; face: number };
export type Preview = {
  colors: Map<number, string>;
  patches: Map<number, PaintPatch[]>;
  markers: T.Vector3[];
  plane?: number;
  axis: number;
  radii: number[];
  snap: boolean;
  connect: boolean;
  brush: boolean;
};

// Topology uses original indices, while the display mesh needs independent colors per triangle.
export function neighborhoods(source: T.BufferGeometry) {
  const index = source.getIndex()!;
  const edges = new Map<string, number>();
  const neighbors = Array.from({ length: index.count / 3 }, () => [] as number[]);
  for (let i = 0; i < index.count; i++) {
    const face = Math.floor(i / 3),
      a = index.getX(i),
      b = index.getX(face * 3 + ((i + 1) % 3));
    const id = a < b ? a + ':' + b : b + ':' + a;
    const other = edges.get(id);
    if (other === undefined) edges.set(id, face);
    else {
      neighbors[face]!.push(other);
      neighbors[other]!.push(face);
    }
  }
  return neighbors;
}

export function stroke(g: T.BufferGeometry, neighbors: number[][], hit: Hit, radius: number, fill: boolean) {
  const position = g.getAttribute('position'),
    normal = g.getAttribute('normal');
  const seed = new T.Vector3().fromBufferAttribute(normal, 3 * hit.face);
  const tri = new T.Triangle(),
    p = new T.Vector3();
  const seen = new Set<number>(),
    selected: number[] = [],
    queue = [hit.face];
  while (queue.length) {
    const f = queue.pop()!;
    if (seen.has(f)) continue;
    seen.add(f);
    if (fill) {
      if (seed.dot(p.fromBufferAttribute(normal, f * 3)) < 0.999) continue;
    } else {
      tri.a.fromBufferAttribute(position, f * 3);
      tri.b.fromBufferAttribute(position, f * 3 + 1);
      tri.c.fromBufferAttribute(position, f * 3 + 2);
      if (tri.closestPointToPoint(hit.point, p).distanceTo(hit.point) > radius) continue;
    }
    selected.push(f);
    queue.push(...neighbors[f]!);
  }
  return selected;
}

export async function editScene(
  canvas: HTMLCanvasElement,
  model: ModelObject,
  volume: number,
  signal: AbortSignal,
  onPick: (hit: Hit, select: (radius: number, fill: boolean) => number[]) => void,
) {
  const part = model.volumes[volume]!;
  const source = await geometry(part.mesh);
  if (signal.aborted) return;
  const g = source.toNonIndexed();
  const world = new T.Matrix4()
    .fromArray(model.instances[0]!.transform)
    .multiply(new T.Matrix4().fromArray(part.transform));
  g.applyMatrix4(world);
  g.computeVertexNormals();
  g.computeBoundingBox();
  const bounds = g.boundingBox!,
    center = bounds.getCenter(new T.Vector3()),
    size = bounds.getSize(new T.Vector3()).length();
  const renderer = new T.WebGLRenderer({ canvas, antialias: true, alpha: true });
  renderer.setPixelRatio(Math.min(2, window.devicePixelRatio));
  const scene = new T.Scene(),
    camera = new T.PerspectiveCamera(36, 1, size / 1000, size * 100);
  camera.up.set(0, 0, 1);
  camera.position.copy(center).add(new T.Vector3(0.9, -1.3, 1.1).multiplyScalar(size));
  const controls = new OrbitControls(camera, canvas);
  controls.target.copy(center);
  controls.update();
  controls.mouseButtons = { LEFT: T.MOUSE.PAN, RIGHT: T.MOUSE.ROTATE, MIDDLE: T.MOUSE.DOLLY };
  controls.enablePan = false;
  const colors = new T.Float32BufferAttribute(new Float32Array(g.getAttribute('position').count * 3), 3);
  g.setAttribute('color', colors);
  const material = new T.MeshStandardMaterial({ vertexColors: true, side: T.DoubleSide, roughness: 0.72 });
  const mesh = new T.Mesh(g, material);
  const light = new T.DirectionalLight(0xffffff, 2);
  light.position.set(1, -2, 4);
  const overlay = paintOverlay(scene, g, world);
  scene.add(mesh, light, new T.HemisphereLight(0xffffff, 0xacc2d8, 1.65));
  const plane = new T.Mesh(
    new T.PlaneGeometry(size * 1.1, size * 1.1),
    new T.MeshBasicMaterial({ color: 0x00ae81, transparent: true, opacity: 0.46, side: T.DoubleSide }),
  );
  plane.position.copy(center);
  scene.add(plane);
  const dots = new T.Group();
  scene.add(dots);
  const ball = new T.SphereGeometry(size * 0.012),
    accent = new T.MeshBasicMaterial({ color: 0xff9a32, depthTest: false });
  const line = new T.Line(
    new T.BufferGeometry(),
    new T.LineBasicMaterial({ color: 0xff9a32, depthTest: false }),
  );
  scene.add(line);
  line.renderOrder = 2;
  function render() {
    renderer.render(scene, camera);
  }
  const resize = new ResizeObserver(() => {
    const { clientWidth: w, clientHeight: h } = canvas;
    if (!w || !h) return;
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    renderer.setSize(w, h, false);
    render();
  });
  resize.observe(canvas);
  controls.addEventListener('change', render);
  let snap = false;
  const ring = new T.RingGeometry(0.92, 1, 48);
  accent.side = T.DoubleSide;
  let brush = false,
    neighbors: number[][] | undefined;
  function pick(e: PointerEvent) {
    const r = canvas.getBoundingClientRect();
    const ray = new T.Raycaster();
    ray.setFromCamera(
      new T.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, 1 - ((e.clientY - r.top) / r.height) * 2),
      camera,
    );
    const result = ray.intersectObject(mesh)[0];
    if (result?.faceIndex == null) return;
    const hit = { point: result.point, face: result.faceIndex };
    if (snap) {
      const vertices = [0, 1, 2].map((i) =>
        new T.Vector3().fromBufferAttribute(g.getAttribute('position'), 3 * hit.face + i),
      );
      hit.point = vertices.reduce((a, b) => (a.distanceTo(hit.point) < b.distanceTo(hit.point) ? a : b));
    }
    onPick(hit, (radius, fill) => stroke(g, (neighbors ??= neighborhoods(source)), hit, radius, fill));
  }
  canvas.addEventListener(
    'pointerdown',
    (e) => {
      if (e.button === 0) pick(e);
    },
    { signal },
  );
  canvas.addEventListener(
    'pointermove',
    (e) => {
      if (brush && e.buttons === 1) pick(e);
    },
    { signal },
  );
  signal.addEventListener('abort', () => {
    resize.disconnect();
    controls.dispose();
    overlay.dispose();
    renderer.dispose();
    for (const item of [
      g,
      material,
      ball,
      accent,
      plane.geometry,
      plane.material,
      ring,
      line.geometry,
      line.material,
    ])
      item.dispose();
  });
  const base = new T.Color('#90adc0');
  const color = new T.Color();
  function paint(face: number, c: T.Color) {
    for (let j = 0; j < 3; j++) colors.setXYZ(3 * face + j, c.r, c.g, c.b);
  }
  for (let i = 0; i < colors.count / 3; i++) paint(i, base);
  let last = new Map<number, string>();
  function preview(state: Preview) {
    overlay.draw(state.patches);
    snap = state.snap;
    brush = state.brush;
    for (const f of last.keys()) if (!state.colors.has(f)) paint(f, base);
    for (const [f, c] of state.colors) if (c !== last.get(f)) paint(f, color.set(c));
    last = state.colors;
    colors.needsUpdate = true;
    plane.visible = state.plane !== undefined;
    plane.position
      .copy(center)
      .setComponent(state.axis, bounds.min.getComponent(state.axis) + (state.plane ?? 0));
    plane.quaternion.setFromUnitVectors(new T.Vector3(0, 0, 1), new T.Vector3().setComponent(state.axis, 1));
    dots.clear();
    for (const [i, p] of state.markers.entries()) {
      const radius = state.radii[i];
      const dot = new T.Mesh(radius ? ring : ball, accent);
      if (radius) {
        dot.scale.setScalar(radius);
        dot.quaternion.copy(plane.quaternion);
      }
      dot.renderOrder = 3;
      dot.position.copy(p);
      dots.add(dot);
    }
    line.visible = state.connect && state.markers.length >= 2;
    if (line.visible) {
      line.geometry.dispose();
      line.geometry = new T.BufferGeometry().setFromPoints(state.markers);
    }
    render();
  }
  return { bounds, faces: colors.count / 3, preview };
}
