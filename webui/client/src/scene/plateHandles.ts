import * as THREE from 'three';
import { TransformControls } from 'three/addons/controls/TransformControls.js';
import { disposeChildren } from './plates';

type Axis = 'X' | 'Y' | 'Z' | 'XYZ';
const colors = { X: 0xe64d4d, Y: 0x33b333, Z: 0x4d80e6, XYZ: 0x00ffff };

// Retain TransformControls' constraint planes and pointer capture, but draw and
// hit-test the handles at the selection bounds (GLGizmoMove / GLGizmoScale).
export class PlateHandles extends TransformControls {
  readonly handles = new THREE.Group();
  private ray = new THREE.Raycaster();
  private half = new THREE.Vector3();
  private pivot?: THREE.Object3D;
  private handleSize = 0;
  compact = false;

  place(pivot: THREE.Object3D, box: THREE.Box3) {
    this.pivot = pivot;
    box.getSize(this.half).multiplyScalar(0.5);
    this.handleSize = 0;
    this.attach(pivot);
    this.getHelper().visible = false;
    this.updateHandles();
  }

  override detach() {
    this.pivot = undefined;
    this.handles.visible = false;
    return super.detach();
  }

  override pointerHover(pointer: PointerEvent | null) {
    if (!this.pivot || this.dragging || !pointer) return;
    this.ray.setFromCamera(new THREE.Vector2(pointer.x, pointer.y), this.camera);
    this.handles.updateMatrixWorld(true);
    const hit = this.ray
      .intersectObjects(this.handles.children, false)
      .find((h) => h.object instanceof THREE.Mesh);
    this.axis = hit ? (hit.object.name as Axis) : null;
  }

  updateHandles() {
    if (!this.pivot) return;
    this.handles.visible = true;
    this.handles.position.copy(this.pivot.position);
    this.handles.scale.copy(this.pivot.scale);
    const camera = this.camera;
    const span =
      camera instanceof THREE.OrthographicCamera
        ? (camera.top - camera.bottom) / camera.zoom
        : this.handles.position.distanceTo(camera.position) *
          2 *
          Math.tan(THREE.MathUtils.degToRad((camera as THREE.PerspectiveCamera).fov / 2));
    const size = (span * (this.compact ? 17 : 10)) / Math.max(1, this.domElement?.clientHeight ?? 1);
    if (Math.abs(this.handleSize - size) > size * 0.05) {
      this.handleSize = size;
      this.build(size);
    }
    for (const child of this.handles.children) {
      if (child instanceof THREE.Mesh)
        child.material.color.setHex(this.axis === child.name ? 0xffffff : colors[child.name as Axis]);
    }
  }

  private build(size: number) {
    disposeChildren(this.handles);
    const grab = (
      axis: Axis,
      p: THREE.Vector3,
      g: THREE.BufferGeometry = new THREE.BoxGeometry(size, size, size),
    ) => {
      const mesh = new THREE.Mesh(
        g,
        new THREE.MeshBasicMaterial({
          color: colors[axis],
          depthTest: false,
          depthWrite: false,
          transparent: true,
        }),
      );
      mesh.name = axis;
      mesh.userData.ownGeometry = true;
      mesh.position.copy(p);
      mesh.renderOrder = 21;
      this.handles.add(mesh);
      return mesh;
    };
    const line = (a: THREE.Vector3, b: THREE.Vector3) => {
      const edge = new THREE.Line(
        new THREE.BufferGeometry().setFromPoints([a, b]),
        new THREE.LineBasicMaterial({
          color: 0x999999,
          depthTest: false,
          depthWrite: false,
          transparent: true,
        }),
      );
      edge.userData.ownGeometry = true;
      edge.renderOrder = 20;
      this.handles.add(edge);
    };
    const { x, y, z } = this.half;
    const v = (x = 0, y = 0, z = 0) => new THREE.Vector3(x, y, z);
    if (this.mode === 'translate') {
      grab('XYZ', v());
      (['X', 'Y', 'Z'] as const).forEach((axis, i) => {
        const dir = v().setComponent(i, 1);
        const point = dir.clone().multiplyScalar(this.half.getComponent(i) + size * 2);
        line(v(), point);
        grab(axis, point);
        grab(
          axis,
          point.clone().addScaledVector(dir, size),
          new THREE.ConeGeometry(size * 0.55, size * 1.25, 24),
        ).quaternion.setFromUnitVectors(v(0, 1, 0), dir);
      });
    } else {
      const corners = [v(-x, -y, -z), v(x, -y, -z), v(x, y, -z), v(-x, y, -z)];
      corners.forEach((point, i) => {
        grab('XYZ', point);
        line(point, corners[(i + 1) % 4]!);
      });
      for (const sign of [-1, 1]) {
        grab('X', v(sign * x, 0, -z));
        grab('Y', v(0, sign * y, -z));
      }
      grab('Z', v(0, 0, z));
      line(v(0, 0, -z), v(0, 0, z));
    }
  }

  override dispose() {
    disposeChildren(this.handles);
    super.dispose();
  }
}
