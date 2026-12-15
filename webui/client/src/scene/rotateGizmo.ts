import * as THREE from 'three';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import { LineSegments2 } from 'three/addons/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js';

/** The axes of the Rotate gizmo, in the desktop's order. */
export type Axis = 0 | 1 | 2;
export const AXIS_NAMES = ['X', 'Y', 'Z'] as const;

// GLGizmoRotate's constants.
/** How far the circle is from the selection's bounding sphere, in millimetres. */
const OFFSET = 5;
const SCALE_STEPS = 72;
const SCALE_LONG_EVERY = 2;
/** The long ticks of the scale, as a share of the radius. */
const SCALE_LONG_TOOTH = 0.1;
const SNAP_REGIONS = 8;
/** How far out the grabber is, as a share of the radius. */
const GRABBER_OFFSET = 0.15;
const ANGLE_RESOLUTION = 64;
// GLGizmoBase::Grabber.
const GRABBER_SIZE_FACTOR = 0.05;
const GRABBER_MIN_HALF_SIZE = 1.5;
/** How near a grabber the pointer must be to take it, in CSS pixels. */
const PICK_PX = 14;

// The axes' colours as the object operations panel shows them (ColorRGBA::X(), Y() and Z()), lighter
// under the pointer (AXES_HOVER_COLOR); the drag colour is the desktop's DEFAULT_DRAG_COLOR.
const AXIS_COLORS = [0xe64d4d, 0x33b333, 0x4d80e6];
const AXIS_HOVER_COLORS = [0xff8080, 0x80e680, 0x80b3ff];
const DRAG_COLOR = 0xffffff;
const CONNECTION_COLOR = 0x999999;

/**
 * GLGizmoRotate::local_transform(): the plane of each axis's circle, as its in-plane X and Y directions
 * in the scene. Angles count from the in-plane X, turning about the axis.
 */
const PLANES: readonly [THREE.Vector3, THREE.Vector3][] = [
  [new THREE.Vector3(0, -1, 0), new THREE.Vector3(0, 0, -1)],
  [new THREE.Vector3(0, 0, 1), new THREE.Vector3(1, 0, 0)],
  [new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 1, 0)],
];
const NORMALS = [new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 0, 1)];

/**
 * GLGizmoRotate::on_dragging()'s snapping: within the middle third of the radius (the snap radii) to
 * 45°, on the scale's band to 5°, elsewhere none. `x` and `y` are the pointer in the circle's plane,
 * relative to its middle; the angle is in radians, from 0 up to 2π.
 */
export function snappedAngle(x: number, y: number, radius: number, stepDegrees?: number): number {
  let theta = Math.atan2(y, x);
  if (theta < 0) theta += 2 * Math.PI;
  const len = Math.hypot(x, y);
  const snap = (steps: number) => {
    const step = (2 * Math.PI) / steps;
    theta = step * Math.round(theta / step);
  };
  if (stepDegrees !== undefined) {
    if (stepDegrees > 0) snap(360 / stepDegrees);
  } else if (radius / 3 <= len && len <= (2 * radius) / 3) snap(SNAP_REGIONS);
  else if (radius <= len && len <= radius * (1 + SCALE_LONG_TOOTH)) snap(SCALE_STEPS);
  if (Math.abs(theta - 2 * Math.PI) < 1e-9) theta = 0;
  return theta;
}

/** Lines a few pixels wide: WebGL draws its own only one pixel wide, too faint over the bed. */
const lineMaterial = (color: number, width: number) =>
  new LineMaterial({ color, linewidth: width, depthTest: false, depthWrite: false, transparent: true });
const lines = (color: number, width = 1.5) =>
  new LineSegments2(new LineSegmentsGeometry(), lineMaterial(color, width));

/** One axis's part of the gizmo, drawn in its plane (z = 0) about the middle. */
class AxisGizmo {
  readonly group = new THREE.Group();
  private readonly circle = lines(0, 2);
  private readonly scale = lines(DRAG_COLOR);
  private readonly snapRadii = lines(DRAG_COLOR);
  private readonly reference = lines(DRAG_COLOR);
  private readonly arc = lines(0, 2.5);
  private readonly connection = lines(CONNECTION_COLOR);
  /** The grabber: a cube with an arrow each way along the circle (EGrabberExtension PosY and NegY). */
  readonly grabber = new THREE.Group();
  private readonly grabberMaterial = new THREE.MeshBasicMaterial({ depthTest: false, depthWrite: false });
  private radius = 0;

  constructor(readonly axis: Axis) {
    const [x, y] = PLANES[axis]!;
    const z = new THREE.Vector3().crossVectors(x, y);
    this.group.matrixAutoUpdate = false;
    this.group.matrix.makeBasis(x, y, z);
    this.group.add(this.circle, this.scale, this.snapRadii, this.reference, this.arc, this.connection);
    this.group.add(this.grabber);
    for (const o of this.group.children) o.renderOrder = 20;
  }

  /** Builds the circle and its scale for the radius, and the grabber at its size. */
  build(radius: number, grabberHalf: number, step?: number) {
    this.radius = radius;
    const circle: number[] = [];
    const scale: number[] = [];
    const short = radius * (1 + 0.5 * SCALE_LONG_TOOTH);
    const long = radius * (1 + SCALE_LONG_TOOTH);
    for (let i = 0; i < SCALE_STEPS; i++) {
      const a = (i * 2 * Math.PI) / SCALE_STEPS;
      const [c, s] = [Math.cos(a), Math.sin(a)];
      const a1 = ((i + 1) * 2 * Math.PI) / SCALE_STEPS;
      circle.push(c * radius, s * radius, 0, Math.cos(a1) * radius, Math.sin(a1) * radius, 0);
      const out = i % SCALE_LONG_EVERY === 0 ? long : short;
      if (step === undefined || (step > 0 && ((i * 360) / SCALE_STEPS) % step === 0))
        scale.push(c * radius, s * radius, 0, c * out, s * out, 0);
    }
    const radii: number[] = [];
    for (let i = 0; i < SNAP_REGIONS; i++) {
      const a = (i * 2 * Math.PI) / SNAP_REGIONS;
      const [c, s] = [Math.cos(a), Math.sin(a)];
      radii.push((c * radius) / 3, (s * radius) / 3, 0, (2 * c * radius) / 3, (2 * s * radius) / 3, 0);
    }
    setPositions(this.circle, circle);
    this.desktopZones = step === undefined;
    this.ticks = step !== 0;
    if (this.ticks) setPositions(this.scale, scale);
    setPositions(this.snapRadii, radii);
    setPositions(this.reference, [0, 0, 0, radius * (1 + GRABBER_OFFSET), 0, 0]);

    for (const child of [...this.grabber.children]) {
      (child as THREE.Mesh).geometry.dispose();
      this.grabber.remove(child);
    }
    const h = grabberHalf;
    this.grabber.add(new THREE.Mesh(new THREE.BoxGeometry(2 * h, 2 * h, 2 * h), this.grabberMaterial));
    for (const side of [1, -1]) {
      // A cone points along its own +Y: up the circle's tangent one way, down it the other.
      const cone = new THREE.Mesh(new THREE.ConeGeometry(0.75 * h, 3 * h, 16), this.grabberMaterial);
      cone.position.set(0, side * 2.75 * h, 0);
      if (side < 0) cone.rotation.z = Math.PI;
      this.grabber.add(cone);
    }
    for (const o of this.grabber.children) o.renderOrder = 21;
  }

  private desktopZones = true;
  private ticks = true;
  /** Draws the state: the angle the drag has reached, whether it is under the pointer or dragged. */
  show(angle: number, hovered: boolean, dragging: boolean) {
    const active = hovered || dragging;
    const color = AXIS_COLORS[this.axis]!;
    this.circle.material.color.set(active ? DRAG_COLOR : color);
    this.scale.visible = active && this.ticks;
    this.snapRadii.visible = active && this.desktopZones;
    this.reference.visible = this.arc.visible = active;
    this.connection.material.color.set(active ? DRAG_COLOR : CONNECTION_COLOR);
    this.arc.material.color.set(color);
    this.grabberMaterial.color.set(active ? AXIS_HOVER_COLORS[this.axis]! : color);

    const out = this.radius * (1 + GRABBER_OFFSET);
    const arc: number[] = [];
    for (let i = 0; i < ANGLE_RESOLUTION; i++) {
      const [a0, a1] = [(i * angle) / ANGLE_RESOLUTION, ((i + 1) * angle) / ANGLE_RESOLUTION];
      arc.push(Math.cos(a0) * out, Math.sin(a0) * out, 0, Math.cos(a1) * out, Math.sin(a1) * out, 0);
    }
    setPositions(this.arc, arc);
    this.arc.visible &&= angle > 0;
    const [gx, gy] = [Math.cos(angle) * out, Math.sin(angle) * out];
    setPositions(this.connection, [0, 0, 0, gx, gy, 0]);
    this.grabber.position.set(gx, gy, 0);
    this.grabber.rotation.set(0, 0, angle);
  }

  /** The canvas's size in pixels, which the lines' widths need. */
  setResolution(width: number, height: number) {
    for (const o of this.group.children)
      if (o instanceof LineSegments2) o.material.resolution.set(width, height);
  }

  dispose() {
    this.group.traverse((o) => {
      if (o instanceof LineSegments2 || o instanceof THREE.Mesh) {
        o.geometry.dispose();
        if (o.material !== this.grabberMaterial) (o.material as THREE.Material).dispose();
      }
    });
    this.grabberMaterial.dispose();
  }
}

function setPositions(object: LineSegments2, positions: number[]) {
  object.geometry.dispose();
  object.geometry = new LineSegmentsGeometry().setPositions(positions);
}

/**
 * GLGizmoRotate3D: a circle about each scene axis around the selection, each with a grabber. Dragging
 * a grabber turns the selection about that axis by the angle from the circle's reference line, which
 * snaps to 45° in the snap radii and to 5° on the scale (GLGizmoRotate::on_dragging()).
 */
export class RotateGizmo {
  readonly group = new THREE.Group();
  private readonly axes = ([0, 1, 2] as const).map((a) => new AxisGizmo(a));
  private center = new THREE.Vector3();
  private radius = 0;
  private hovered: Axis | undefined;
  private dragged: Axis | undefined;
  private angle = 0;

  constructor() {
    this.group.visible = false;
    for (const a of this.axes) this.group.add(a.group);
  }

  /** Around a selection: the middle and radius of its bounding sphere, and its box's largest side. */
  place(center: THREE.Vector3, sphereRadius: number, maxSize: number, minRadius = 0, step?: number): void {
    this.center.copy(center);
    this.radius = Math.max(OFFSET + sphereRadius, minRadius);
    this.group.position.copy(center);
    const half = Math.max(GRABBER_SIZE_FACTOR * maxSize, minRadius * 0.095, GRABBER_MIN_HALF_SIZE);
    for (const a of this.axes) a.build(this.radius, half, step);
    this.group.visible = true;
    this.update();
  }

  setResolution(width: number, height: number): void {
    for (const a of this.axes) a.setResolution(width, height);
  }

  hide(): void {
    this.group.visible = false;
    this.hovered = this.dragged = undefined;
    this.angle = 0;
  }

  get visible(): boolean {
    return this.group.visible;
  }

  /** The axis being dragged, or else the one whose grabber is under the pointer. */
  get active(): Axis | undefined {
    return this.dragged ?? this.hovered;
  }

  /** The angle the drag has reached, in radians. */
  get current(): number {
    return this.angle;
  }

  /** The axis whose grabber is under a point of the canvas, `project` giving a scene point's pixel. */
  grabberAt(
    x: number,
    y: number,
    project: (p: THREE.Vector3) => [number, number],
    tolerance = PICK_PX,
  ): Axis | undefined {
    if (!this.group.visible) return undefined;
    let best: { axis: Axis; distance: number } | undefined;
    for (const a of this.axes) {
      const [gx, gy] = project(this.grabberCenter(a.axis));
      const distance = Math.hypot(gx - x, gy - y);
      if (distance <= tolerance && (!best || distance < best.distance)) best = { axis: a.axis, distance };
    }
    return best?.axis;
  }

  /** Where an axis's grabber is in the scene. */
  grabberCenter(axis: Axis): THREE.Vector3 {
    const [x] = PLANES[axis]!;
    const angle = axis === this.dragged ? this.angle : 0;
    const [, y] = PLANES[axis]!;
    const out = this.radius * (1 + GRABBER_OFFSET);
    return this.center
      .clone()
      .addScaledVector(x, Math.cos(angle) * out)
      .addScaledVector(y, Math.sin(angle) * out);
  }

  /** Lights up the grabber under the pointer; whether that changed. */
  hover(axis: Axis | undefined): boolean {
    if (axis === this.hovered) return false;
    this.hovered = axis;
    this.update();
    return true;
  }

  begin(axis: Axis): void {
    this.dragged = axis;
    this.angle = 0;
    this.update();
  }

  /** Follows the pointer's ray; the angle reached, in radians. */
  drag(ray: THREE.Ray, stepDegrees?: number): number {
    const axis = this.dragged;
    if (axis === undefined) return 0;
    const plane = new THREE.Plane().setFromNormalAndCoplanarPoint(NORMALS[axis]!, this.center);
    const at = ray.intersectPlane(plane, new THREE.Vector3());
    if (at) {
      const v = at.sub(this.center);
      const [x, y] = PLANES[axis]!;
      this.angle = snappedAngle(v.dot(x), v.dot(y), this.radius, stepDegrees);
      this.update();
    }
    return this.angle;
  }

  turn(radians: number, stepDegrees?: number) {
    this.angle = snappedAngle(Math.cos(radians), Math.sin(radians), 1, stepDegrees);
    this.update();
  }

  /** The turn the drag has reached, about the selection's middle. */
  rotation(): THREE.Quaternion {
    if (this.dragged === undefined) return new THREE.Quaternion();
    return new THREE.Quaternion().setFromAxisAngle(NORMALS[this.dragged]!, this.angle);
  }

  end(): void {
    this.dragged = undefined;
    this.angle = 0;
    this.update();
  }

  /** The tooltip under the pointer: the axis and the angle in degrees (GLGizmoRotate::get_tooltip()). */
  tooltip(): string | undefined {
    const axis = this.active;
    return axis === undefined
      ? undefined
      : `${AXIS_NAMES[axis]}: ${((this.angle * 180) / Math.PI).toFixed(2)}`;
  }

  private update() {
    // GLGizmoRotate3D::on_render(): while one axis is under the pointer or dragged, only it shows.
    const active = this.active;
    for (const a of this.axes) {
      a.group.visible = active === undefined || active === a.axis;
      a.show(a.axis === this.dragged ? this.angle : 0, a.axis === this.hovered, a.axis === this.dragged);
    }
  }

  dispose(): void {
    for (const a of this.axes) a.dispose();
  }
}
