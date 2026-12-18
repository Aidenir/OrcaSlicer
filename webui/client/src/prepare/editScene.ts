import * as T from 'three';
import type { cutFrame } from './cutFrame';
import { decodeMesh } from './meshBlob';
import { paintOverlay, type PaintPatch } from './paintOverlay';
import type { SceneView } from './sceneView';
import type { ModelObject } from '../api/projects';
import { geometry } from '../scene/geometry';

export type Hit = { point: T.Vector3; face: number; normal?: T.Vector3 };
export type Preview = {
  colors: Map<number, string>;
  patches: Map<number, PaintPatch[]>;
  markers: T.Vector3[];
  plane?: number;
  movePlane?: (height: number) => void;
  frame: ReturnType<typeof cutFrame>;
  radii: number[];
  snap: boolean;
  connect: boolean;
  brush: boolean;
  interactive: boolean;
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

/** Circumcenter in the plane of three picked rim vertices. */
export function circleCenter(a: T.Vector3, b: T.Vector3, c: T.Vector3) {
  const u = b.clone().sub(a),
    v = c.clone().sub(a),
    n = u.clone().cross(v);
  if (n.lengthSq() <= 1e-12 * u.lengthSq() * v.lengthSq()) return;
  return a
    .clone()
    .addScaledVector(v.clone().cross(n), u.lengthSq() / (2 * n.lengthSq()))
    .addScaledVector(n.clone().cross(u), v.lengthSq() / (2 * n.lengthSq()));
}

/** Fill enclosed unpainted islands. Only material painting can interpolate multiple boundary colors. */
export function enclosedGaps(
  g: T.BufferGeometry,
  neighbors: number[][],
  states: Map<number, number>,
  limit: number,
  multicolor = false,
) {
  const position = g.getAttribute('position');
  const tri = new T.Triangle();
  const visited = new Uint8Array(neighbors.length);
  const rows: number[][] = [];
  for (let seed = 0; seed < neighbors.length; seed++) {
    if (visited[seed] || states.get(seed)) continue;
    const region = [seed];
    visited[seed] = 1;
    const seeds = new Map<number, number>();
    let border = 0,
      area = 0,
      enclosed = true;
    for (const f of region) {
      const adjacent = neighbors[f]!;
      if (adjacent.length !== 3) enclosed = false;
      if (enclosed) {
        tri.a.fromBufferAttribute(position, f * 3);
        tri.b.fromBufferAttribute(position, f * 3 + 1);
        tri.c.fromBufferAttribute(position, f * 3 + 2);
        area += tri.getArea();
        if (area > limit) enclosed = false;
      }
      for (const next of adjacent) {
        const color = states.get(next);
        if (color) {
          if (color < 0 || (!multicolor && border && border !== color)) enclosed = false;
          if (multicolor && enclosed) {
            // Prefer a two-edge majority, using the first neighbor for ties.
            const majority = adjacent.filter((face) => states.get(face) === color).length >= 2;
            if (majority || !seeds.has(f)) seeds.set(f, color);
          }
          border = color;
        } else if (!visited[next]) {
          visited[next] = 1;
          region.push(next);
        }
      }
    }
    if (!enclosed || !border) continue;
    if (multicolor) {
      // Grow from every painted boundary at once. Stay inside this island.
      const queue = [...seeds.keys()];
      for (const f of queue)
        for (const next of neighbors[f]!)
          if (!states.get(next) && !seeds.has(next)) {
            seeds.set(next, seeds.get(f)!);
            queue.push(next);
          }
    }
    for (const f of region) rows.push([f, seeds.get(f) ?? border]);
  }
  return rows;
}

export type SelectFaces = (
  radius: number,
  fill: boolean,
  angle?: number,
  states?: Map<number, number>,
  areaLimit?: number,
) => number[];

export function stroke(
  g: T.BufferGeometry,
  neighbors: number[][],
  hit: Hit,
  radius: number,
  fill: boolean,
  angle?: number,
  states?: Map<number, number>,
  areaLimit?: number,
) {
  const threshold = angle === undefined ? 0.999 : Math.cos(T.MathUtils.degToRad(angle)) - 1e-6;
  let area = 0;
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
      if (states && (states.get(f) ?? 0) !== (states.get(hit.face) ?? 0)) continue;
      if (angle === undefined && seed.dot(p.fromBufferAttribute(normal, f * 3)) < threshold) continue;
      if (areaLimit !== undefined) {
        tri.a.fromBufferAttribute(position, f * 3);
        tri.b.fromBufferAttribute(position, f * 3 + 1);
        tri.c.fromBufferAttribute(position, f * 3 + 2);
        area += tri.getArea();
        if (area > areaLimit) return [];
      }
    } else {
      tri.a.fromBufferAttribute(position, f * 3);
      tri.b.fromBufferAttribute(position, f * 3 + 1);
      tri.c.fromBufferAttribute(position, f * 3 + 2);
      if (tri.closestPointToPoint(hit.point, p).distanceTo(hit.point) > radius) continue;
    }
    selected.push(f);
    if (fill && angle !== undefined) {
      // Smart fill follows gradual curvature. Only reject this edge, since another path may reach the face.
      seed.fromBufferAttribute(normal, 3 * f);
      for (const adjacent of neighbors[f]!)
        if (!seen.has(adjacent) && seed.dot(p.fromBufferAttribute(normal, 3 * adjacent)) >= threshold)
          queue.push(adjacent);
    } else queue.push(...neighbors[f]!);
  }
  return selected;
}

export async function editScene(
  view: SceneView,
  index: number,
  isolate: boolean,
  colorHex: string,
  model: ModelObject,
  volume: number,
  signal: AbortSignal,
  onPick: (hit: Hit, select: SelectFaces) => void,
) {
  const part = model.volumes[volume]!;
  const source = await geometry(part.mesh, signal);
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
  const { scene, canvas, camera, render } = view.beginEdit(index, volume, isolate, signal);
  const colors = new T.Float32BufferAttribute(new Float32Array(g.getAttribute('position').count * 3), 3);
  g.setAttribute('color', colors);
  const material = new T.MeshStandardMaterial({ vertexColors: true, side: T.DoubleSide, roughness: 0.72 });
  const mesh = new T.Mesh(g, material);
  const displaced = new T.Mesh(
    new T.BufferGeometry(),
    new T.MeshPhongMaterial({ color: colorHex, flatShading: true, side: T.DoubleSide }),
  );
  displaced.matrixAutoUpdate = false;
  displaced.matrix.copy(world);
  displaced.visible = false;
  scene.add(displaced);
  function texture(buffer?: ArrayBuffer) {
    displaced.geometry.dispose();
    displaced.geometry = new T.BufferGeometry();
    if (buffer) {
      const data = decodeMesh(buffer);
      displaced.geometry.setAttribute('position', new T.BufferAttribute(data.positions, 3));
      displaced.geometry.setIndex(new T.BufferAttribute(data.indices, 1));
    }
    displaced.visible = !!buffer;
    mesh.visible = !buffer;
    render();
  }
  const overlay = paintOverlay(scene, g, world);
  scene.add(mesh);
  const cut = { axis: { value: new T.Vector3() }, offset: { value: 0 }, active: { value: false } };
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, { cutAxis: cut.axis, cutOffset: cut.offset, cutActive: cut.active });
    shader.vertexShader =
      'varying vec3 modelPoint;\n' +
      shader.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\nmodelPoint=position;');
    shader.fragmentShader =
      'varying vec3 modelPoint; uniform vec3 cutAxis; uniform float cutOffset; uniform bool cutActive;\n' +
      shader.fragmentShader.replace(
        '#include <color_fragment>',
        `
      #include <color_fragment>
      if(cutActive){
        float d=dot(modelPoint,cutAxis)-cutOffset;
        diffuseColor.rgb=abs(d)<max(fwidth(d)*1.3,0.02)?vec3(1.):d>0.?vec3(0.,0.6,0.58):vec3(0.82,0.01,0.63);
      }`,
      );
  };
  const plane = new T.Mesh(
    new T.CircleGeometry(size * 0.62, 64),
    new T.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.16,
      depthWrite: false,
      side: T.DoubleSide,
    }),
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
  let snap = false,
    interactive = false;
  const ring = new T.RingGeometry(0.92, 1, 48);
  accent.side = T.DoubleSide;
  let brush = false,
    neighbors: number[][] | undefined;
  function pick(e: PointerEvent) {
    const r = canvas.getBoundingClientRect();
    const ray = new T.Raycaster();
    ray.setFromCamera(
      new T.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, 1 - ((e.clientY - r.top) / r.height) * 2),
      camera(),
    );
    const result = ray.intersectObject(mesh)[0];
    if (result?.faceIndex == null) return;
    const hit = { point: result.point, face: result.faceIndex, normal: result.face?.normal };
    if (snap) {
      const vertices = [0, 1, 2].map((i) =>
        new T.Vector3().fromBufferAttribute(g.getAttribute('position'), 3 * hit.face + i),
      );
      hit.point = vertices.reduce((a, b) => (a.distanceTo(hit.point) < b.distanceTo(hit.point) ? a : b));
    }
    onPick(hit, (...args) => stroke(g, (neighbors ??= neighborhoods(source)), hit, ...args));
    return true;
  }
  // Claim only presses that hit the model. The same orbit, pan and zoom controls
  // remain available around the part throughout the edit.
  let pointer: number | undefined;
  let span = 0,
    minimum = 0;
  let movePlane: Preview['movePlane'];
  let drag: ((e: PointerEvent) => void) | undefined;
  // Project one millimetre of travel along the active cut axis onto the screen.
  // When looking straight down the axis, vertical movement controls depth.
  function planeDrag(start: PointerEvent, move: (height: number) => void) {
    const from = plane.position.clone().project(camera());
    const to = plane.position.clone().add(cut.axis.value).project(camera());
    const direction = new T.Vector2(
      ((to.x - from.x) * canvas.clientWidth) / 2,
      ((from.y - to.y) * canvas.clientHeight) / 2,
    );
    const initial = cut.offset.value - minimum;
    if (direction.length() < 0.5) direction.set(0, -canvas.clientHeight / Math.max(1, span));
    return (event: PointerEvent) => {
      const delta = new T.Vector2(event.clientX - start.clientX, event.clientY - start.clientY);
      const value = initial + delta.dot(direction) / direction.lengthSq();
      move(Number(T.MathUtils.clamp(value, 0.01, span - 0.01).toFixed(2)));
    };
  }
  canvas.addEventListener(
    'pointerdown',
    (e) => {
      if (view.rig.panMode || !interactive || e.button !== 0 || !pick(e)) return;
      e.stopImmediatePropagation();
      pointer = e.pointerId;
      drag = movePlane ? planeDrag(e, movePlane) : undefined;
      canvas.setPointerCapture(pointer);
    },
    { capture: true, signal },
  );
  canvas.addEventListener(
    'pointermove',
    (e) => {
      if (pointer !== e.pointerId || e.buttons !== 1) return;
      if (drag) drag(e);
      else if (brush) pick(e);
    },
    { signal },
  );
  canvas.addEventListener(
    'lostpointercapture',
    () => {
      pointer = undefined;
    },
    { signal },
  );
  signal.addEventListener('abort', () => {
    displaced.geometry.dispose();
    displaced.material.dispose();
    overlay.dispose();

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
  const base = new T.Color(colorHex);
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
    interactive = state.interactive;
    movePlane = state.movePlane;
    for (const f of last.keys()) if (!state.colors.has(f)) paint(f, base);
    for (const [f, c] of state.colors) if (c !== last.get(f)) paint(f, color.set(c));
    last = state.colors;
    colors.needsUpdate = true;
    plane.visible = state.plane !== undefined;
    cut.active.value = plane.visible;
    const { normal, min } = state.frame;
    span = state.frame.span;
    minimum = min;
    cut.axis.value.copy(normal);
    cut.offset.value = min + (state.plane ?? 0);
    plane.position.copy(center).addScaledVector(normal, cut.offset.value - center.dot(normal));
    plane.quaternion.setFromUnitVectors(new T.Vector3(0, 0, 1), normal);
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
  function gaps(states: Map<number, number>, limit: number, multicolor = false) {
    return enclosedGaps(g, (neighbors ??= neighborhoods(source)), states, limit, multicolor);
  }
  return { bounds, faces: colors.count / 3, preview, texture, gaps };
}
