import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

/** Where the camera looks from and at: what the Prepare and Preview tabs share. */
interface SharedView {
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
  readonly camera = new THREE.PerspectiveCamera(35, 1, 1, 20000);
  readonly controls: OrbitControls;
  /** The plates this view was framed for. */
  private framed = '';

  constructor(element: HTMLElement, onChange: () => void) {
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
      this.camera.position.copy(shared.position);
      this.camera.near = shared.near;
      this.camera.far = shared.far;
      this.camera.updateProjectionMatrix();
      this.controls.target.copy(shared.target);
      this.framed = shared.framed;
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
    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();
  }

  /** Frames the plates the first time, and again when they change size or number. */
  frame(key: string, box: THREE.Box3): void {
    if (key === this.framed) return;
    this.framed = key;
    const centre = box.getCenter(new THREE.Vector3());
    // The plates' diagonal, with room above them for the objects.
    const size = box.getSize(new THREE.Vector3()).length() * 0.85;
    const distance = (size / (2 * Math.tan(THREE.MathUtils.degToRad(this.camera.fov / 2)))) * 0.9;
    // From the front and above, as the desktop's default view.
    this.camera.position
      .copy(centre)
      .add(new THREE.Vector3(0, -0.72, 0.7).normalize().multiplyScalar(distance));
    this.camera.near = distance / 100;
    this.camera.far = distance * 20;
    this.camera.updateProjectionMatrix();
    this.controls.target.copy(centre);
    this.controls.update();
    this.save();
  }

  private save() {
    shared = {
      position: this.camera.position.clone(),
      target: this.controls.target.clone(),
      near: this.camera.near,
      far: this.camera.far,
      framed: this.framed,
    };
  }
}
