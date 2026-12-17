import { Vector3 } from 'three';
import type { VGCodeViewer, Vertex } from './vgcode/vgcode';

type Sample = Pick<Vertex, 'position' | 'type' | 'width' | 'height' | 'role'> & { gcodeId?: number };
interface Source {
  getVertex(id: number): Sample;
  getViewVisibleRange(): [number, number];
  isExtrusionRoleVisible(role: number): boolean;
}
const extrude = 10; // libvgcode::EMoveType::Extrude
const z = new Vector3(0, 0, 1);

function axes(a: Sample, b: Sample, source: Source) {
  if (a.type !== extrude || b.type !== extrude || !source.isExtrusionRoleVisible(b.role)) return;
  const forward = new Vector3().fromArray(b.position).sub(new Vector3().fromArray(a.position)).normalize();
  const right = forward.clone().cross(z).normalize();
  return { forward, right, up: right.clone().cross(forward) };
}

// ToolpathsObjExporter in GCodeViewer.cpp. A section is ordered right, top, left, bottom.
// Share adjacent rings, adding two faces on each side of the outer edge at a bend.
export function toolpathObj(view: Source) {
  const [first, last] = view.getViewVisibleRange();
  const parts: string[] = [];
  let text = '# OrcaSlicer toolpaths (mm)\n',
    count = 0;
  function vertex(p: Vector3) {
    text +=
      'v ' +
      p
        .toArray()
        .map((n) => Number(n.toPrecision(6)))
        .join(' ') +
      '\n';
    return ++count;
  }
  function face(a: number, b: number, c: number) {
    text += 'f ' + a + ' ' + b + ' ' + c + '\n';
  }
  function cap(p: Sample, dir: Vector3, ring: number[], sign: number) {
    const tip = vertex(new Vector3().fromArray(p.position).addScaledVector(dir, sign * p.width * 0.25));
    for (let i = 0; i < 4; i++) face(tip, ring[i]!, ring[(i - sign + 4) % 4]!);
  }
  function section(p: Sample, right: Vector3, up: Vector3) {
    const center = new Vector3().fromArray(p.position);
    return [right, up, right, up].map((axis, i) =>
      vertex(center.clone().addScaledVector(axis, (i < 2 ? 0.5 : -0.5) * (i % 2 ? p.height : p.width))),
    );
  }
  let ring: number[] | undefined;
  let a = view.getVertex(first);
  let b = first < last ? view.getVertex(first + 1) : a;
  let current = axes(a, b, view);
  for (let i = first; i < last; i++) {
    const c = i + 2 <= last ? view.getVertex(i + 2) : undefined;
    const next = c && axes(b, c, view);
    if (current) {
      const { forward, right, up } = current;
      // Desktop starts a rounded cap wherever two consecutive vertices
      // refer to the same G-code line, including subdivided arc moves.
      if (!ring || (a.gcodeId !== undefined && a.gcodeId === b.gcodeId)) {
        ring = section(a, right, up);
        cap(a, forward, ring, -1);
      }
      const turn = next ? up.dot(forward.clone().cross(next.forward)) : 0;
      const bent = next && Math.abs(Math.abs(forward.dot(next.forward)) - 1) >= 1e-4;
      const end = section(b, bent ? right.clone().add(next.right).normalize() : right, up);
      const outgoing = end.slice();
      if (bent) {
        const outside = turn >= 0 ? 0 : 2;
        const sign = turn >= 0 ? 1 : -1;
        const center = new Vector3().fromArray(b.position);
        const mid = end[outside]!;
        const startEdge = (end[outside] = vertex(
          center.clone().addScaledVector(right, (sign * b.width) / 2),
        ));
        const endEdge = (outgoing[outside] = vertex(
          center.addScaledVector(next.right, (sign * b.width) / 2),
        ));
        const above = end[(outside + 1) % 4]!,
          below = end[(outside + 3) % 4]!;
        face(mid, above, startEdge);
        face(mid, endEdge, above);
        face(mid, startEdge, below);
        face(mid, below, endEdge);
      }
      for (let j = 0; j < 4; j++) {
        const k = (j + 1) % 4;
        face(ring[j]!, end[j]!, end[k]!);
        face(ring[j]!, end[k]!, ring[k]!);
      }
      if (!next) cap(b, forward, end, 1);
      ring = next ? outgoing : undefined;
      if (text.length > 262144) {
        parts.push(text);
        text = '';
      }
    }
    current = next;
    a = b;
    if (c) b = c;
  }
  if (!count) return;
  parts.push(text);
  return new Blob(parts, { type: 'model/obj' });
}

export function downloadToolpaths(view: VGCodeViewer, plate: number) {
  const file = toolpathObj(view);
  if (!file) return false;
  const link = document.createElement('a');
  link.href = URL.createObjectURL(file);
  link.download = 'plate-' + (plate + 1) + '.obj';
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
  return true;
}
