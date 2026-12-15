import * as THREE from 'three';

import type { Project } from '../api/projects';
import { CameraRig } from '../scene/camera';
import { buildPlates, disposeChildren, SCENE_COLORS, type Bed } from '../scene/plates';
import type { VGCodeModule, VGCodeViewer } from './vgcode/vgcode';

let canvases = 0;

/**
 * The Preview tab's 3D view: the plates as the Prepare tab draws them, and the plate's toolpaths drawn
 * by the desktop's own renderer, libvgcode, built for WebGL2 (webui/wasm/vgcode).
 *
 * Both draw into one WebGL2 context, as GLCanvas3D draws the bed and then the G-code into one OpenGL
 * context: three.js clears the frame and draws the plates, then libvgcode draws the toolpaths over
 * them, testing against the plates' depth. libvgcode saves and restores the GL state it changes, and
 * three.js forgets what it had cached before each frame (resetState), so neither trips the other.
 * The camera is the Prepare tab's (CameraRig), so switching tabs keeps the view.
 */
export class ToolpathView {
  readonly viewer: VGCodeViewer;
  /** Called after each frame drawn, for tests. */
  onFrame: () => void = () => {};
  /** Called after load(): the vertices now drawn, or why the toolpaths could not be read. */
  onLoad: (vertices: number, error: string | undefined) => void = () => {};

  private readonly host: HTMLElement;
  private readonly canvas: HTMLCanvasElement;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly plates = new THREE.Group();
  private readonly rig: CameraRig;
  private readonly resize: ResizeObserver;
  /** Where the sliced plate's origin is in the scene: G-code coordinates are the plate's. */
  private readonly origin = new THREE.Matrix4();
  private frame = 0;
  private loaded = false;

  constructor(host: HTMLElement, module: VGCodeModule) {
    this.host = host;
    this.canvas = document.createElement('canvas');
    // libvgcode creates the context, and finds the canvas by a selector.
    this.canvas.id = `toolpath-canvas-${++canvases}`;
    this.canvas.className = 'plate-canvas';
    host.appendChild(this.canvas);
    this.viewer = new module.VGCodeViewer(`#${this.canvas.id}`);
    // The moves slider walks the top layer's moves, as the desktop's default ("seq_top_layer_only").
    if (!this.viewer.isTopLayerOnly()) this.viewer.toggleTopLayerOnly();
    // The context libvgcode made: the same canvas gives the same context.
    const context = this.canvas.getContext('webgl2')!;
    this.renderer = new THREE.WebGLRenderer({ canvas: this.canvas, context });
    this.renderer.setPixelRatio(window.devicePixelRatio);
    this.scene.add(this.plates);
    this.rig = new CameraRig(this.canvas, () => this.render());
    this.canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    this.resize = new ResizeObserver(() => this.layout());
    this.resize.observe(host);
    this.layout();
  }

  dispose(): void {
    cancelAnimationFrame(this.frame);
    this.resize.disconnect();
    this.rig.dispose();
    disposeChildren(this.plates);
    this.viewer.delete();
    this.renderer.dispose();
    this.canvas.remove();
  }

  /** Draws the plates as the Prepare tab does; the toolpaths go on the current one. */
  setPlates(bed: Bed, plates: Project['plates'], current: number, name: string, dark: boolean): void {
    this.scene.background = new THREE.Color((dark ? SCENE_COLORS.dark : SCENE_COLORS.light).background);
    const frame = buildPlates(this.plates, bed, plates, current, name, dark);
    if (frame) this.rig.frame(frame.key, frame.box);
    const [ox, oy] = (plates.find((p) => p.index === current)?.offset ?? [0, 0]) as [number, number];
    this.origin.makeTranslation(ox, oy, 0);
    this.render();
  }

  /** Shows toolpaths in the format of webui/protocol/binary.md; undefined clears them. */
  load(bytes: Uint8Array | undefined): void {
    // Cleared toolpaths stay in the viewer, undrawn, until the next ones replace them.
    let error: string | undefined;
    try {
      if (bytes) this.viewer.load(bytes);
      this.loaded = bytes !== undefined;
    } catch (e) {
      this.loaded = false;
      error = e instanceof Error ? e.message : String(e);
    }
    this.render();
    this.onLoad(this.hasToolpaths ? this.viewer.getVerticesCount() : 0, error);
  }

  /** Whether toolpaths are loaded. */
  get hasToolpaths(): boolean {
    return this.loaded && this.viewer.getVerticesCount() > 0;
  }

  /** Asks for a frame; call after changing the viewer. */
  render(): void {
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.draw();
    });
  }

  /** The canvas as a PNG data URL, for tests. */
  snapshot(): string {
    this.draw();
    return this.canvas.toDataURL('image/png');
  }

  private layout() {
    const { clientWidth: w, clientHeight: h } = this.host;
    if (w === 0 || h === 0) return;
    this.renderer.setSize(w, h);
    this.rig.setAspect(w / h);
    this.render();
  }

  private draw() {
    const camera = this.rig.camera;
    this.renderer.resetState();
    this.renderer.render(this.scene, camera);
    this.renderer.resetState();
    if (this.loaded) {
      const view = camera.matrixWorldInverse.clone().multiply(this.origin);
      this.viewer.render(
        view.elements,
        camera.projectionMatrix.elements,
        this.canvas.width,
        this.canvas.height,
        null,
      );
    }
    this.onFrame();
  }
}
