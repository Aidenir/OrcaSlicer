import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

/** A slight Y component keeps the azimuth stable at the poles of OrbitControls. */
export const directions = {
  default: [0, -0.72, 0.7],
  front: [0, -1, 0],
  rear: [0, 1, 0],
  left: [-1, 0, 0],
  right: [1, 0, 0],
  top: [0, -1e-6, 1],
  bottom: [0, -1e-6, -1],
} as const;
export type Direction = keyof typeof directions;
const fov = 35;
const span = 2 * Math.tan(THREE.MathUtils.degToRad(fov / 2));
interface SharedView {
  aspect: number;
  ortho: boolean;
  position: THREE.Vector3;
  target: THREE.Vector3;
  near: number;
  far: number;
  /** The plates the view was framed for (PlatesFrame.key). */
  framed: string;
}

// One camera for both tabs, as the desktop's Prepare and Preview canvases share theirs
// (GLCanvas3D::get_camera returns the app's single camera): switching tabs keeps the view.
let shared: SharedView | undefined;

/** Forgets the shared view, so the next canvas frames the plates afresh (for tests). */
export function resetSharedView(): void {
  shared = undefined;
}

/**
 * A canvas's camera and its controls: it orbits with the left button and pans with the right or
 * middle one, as the desktop's; one finger orbits, two pan and zoom. Its view is the one the other
 * tab left, and every change is kept for the next.
 */
export class CameraRig {
  camera: THREE.PerspectiveCamera | THREE.OrthographicCamera = new THREE.PerspectiveCamera(fov, 1, 1, 20000);
  private aspect = 1;
  private bounds?: THREE.Box3;

  get panMode() {
    return this.controls.touches.ONE === THREE.TOUCH.PAN;
  }
  setPanMode(pan: boolean) {
    this.controls.touches.ONE = pan ? THREE.TOUCH.PAN : THREE.TOUCH.ROTATE;
    this.controls.mouseButtons.LEFT = pan ? THREE.MOUSE.PAN : THREE.MOUSE.ROTATE;
  }
  setTouchZoom(enabled: boolean) {
    this.controls.zoomToCursor = enabled;
    // Keep a short swipe from turning the bed edge-on.
    this.controls.rotateSpeed = enabled ? 0.55 : 1;
  }
  readonly controls: OrbitControls;
  /** The plates this view was framed for. */
  private framed = '';

  constructor(
    element: HTMLElement,
    private readonly onChange: () => void,
  ) {
    THREE.Object3D.DEFAULT_UP.set(0, 0, 1);
    this.camera.up.set(0, 0, 1);
    this.controls = new OrbitControls(this.camera, element);
    this.controls.mouseButtons = {
      LEFT: THREE.MOUSE.ROTATE,
      MIDDLE: THREE.MOUSE.PAN,
      RIGHT: THREE.MOUSE.PAN,
    };
    this.controls.screenSpacePanning = true;
    if (shared) {
      this.aspect = shared.aspect;
      this.camera.position.copy(shared.position);
      this.camera.near = shared.near;
      this.camera.far = shared.far;
      this.camera.updateProjectionMatrix();
      this.controls.target.copy(shared.target);
      this.framed = shared.framed;
      if (shared.ortho) this.setOrthographic(true);
      this.controls.update();
    }
    this.controls.addEventListener('change', () => {
      this.save();
      onChange();
    });
  }

  dispose(): void {
    this.controls.dispose();
  }

  setAspect(aspect: number): void {
    // Retain the zoom relative to the shorter edge on rotation, without
    // changing the user's pan target, orbit angle or selected plate.
    const ratio = Math.min(1, this.aspect) / Math.min(1, aspect);
    this.aspect = aspect;
    if (this.framed && ratio !== 1) {
      if (this.orthographic) this.camera.zoom /= ratio;
      else this.camera.position.sub(this.controls.target).multiplyScalar(ratio).add(this.controls.target);
      this.controls.update();
      this.save();
    }
    if (this.camera instanceof THREE.PerspectiveCamera) this.camera.aspect = aspect;
    else {
      this.camera.left = -aspect;
      this.camera.right = aspect;
    }
    this.camera.updateProjectionMatrix();
  }

  get orthographic() {
    return this.camera instanceof THREE.OrthographicCamera;
  }

  setOrthographic(enable: boolean) {
    if (enable === this.orthographic) return;
    const prev = this.camera;
    const next = enable
      ? new THREE.OrthographicCamera(-this.aspect, this.aspect, 1, -1, prev.near, prev.far)
      : new THREE.PerspectiveCamera(fov, this.aspect, prev.near, prev.far);
    next.position.copy(prev.position);
    next.quaternion.copy(prev.quaternion);
    next.up.copy(prev.up);
    // Keep the apparent size at the orbit target across projection changes.
    if (enable) next.zoom = 2 / (span * this.controls.getDistance());
    else
      next.position
        .sub(this.controls.target)
        .setLength(2 / (prev.zoom * span))
        .add(this.controls.target);
    next.updateProjectionMatrix();
    this.camera = next;
    this.controls.object = next;
    this.controls.update();
    this.save();
    this.onChange();
  }

  orient(view: Direction) {
    const distance = this.controls.getDistance();
    const [x, y, z] = directions[view];
    this.camera.position.set(x, y, z).setLength(distance).add(this.controls.target);
    this.controls.update();
  }

  /** Frames the plates the first time, and again when they change size or number. */
  frame(key: string, box: THREE.Box3): void {
    this.bounds = box.clone();
    if (key === this.framed) return;
    this.framed = key;
    this.fit();
  }

  fit() {
    const box = this.bounds;
    if (!box) return;
    const centre = box.getCenter(new THREE.Vector3());
    // The plates' diagonal, with room above them for the objects.
    const size = box.getSize(new THREE.Vector3()).length() * 0.85;
    const portrait = this.aspect < 0.75;
    const distance = ((size / span) * (portrait ? 0.95 : 0.9)) / Math.min(1, this.aspect);
    // A steeper initial view makes better use of a portrait screen.
    const direction = portrait
      ? new THREE.Vector3(0, -0.5, Math.sqrt(0.75))
      : new THREE.Vector3(...directions.default);
    this.camera.position.copy(centre).add(direction.normalize().multiplyScalar(distance));
    if (this.orthographic) this.camera.zoom = 2 / (span * distance);
    this.camera.near = distance / 100;
    this.camera.far = distance * 20;
    this.camera.updateProjectionMatrix();
    this.controls.target.copy(centre);
    this.controls.update();
    this.save();
  }

  private save() {
    shared = {
      aspect: this.aspect,
      ortho: this.orthographic,
      position:
        this.camera instanceof THREE.OrthographicCamera
          ? this.camera.position
              .clone()
              .sub(this.controls.target)
              .setLength(2 / (this.camera.zoom * span))
              .add(this.controls.target)
          : this.camera.position.clone(),
      target: this.controls.target.clone(),
      near: this.camera.near,
      far: this.camera.far,
      framed: this.framed,
    };
  }
}
