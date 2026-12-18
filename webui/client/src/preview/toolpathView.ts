import { compactQuery } from '../app/useCompact';
import * as THREE from 'three';

import type { Project } from '../api/projects';
import { geometry } from '../scene/geometry';
import { CameraRig } from '../scene/camera';
import { buildPlates, disposeChildren, SCENE_COLORS, type Bed } from '../scene/plates';
import type { VGCodeModule, VGCodeViewer } from './vgcode/vgcode';

let canvases = 0;

/**
 * The tool marker (GCodeViewer::SequentialView::Marker) without a printer's hotend model: the desktop's
 * stilized_arrow(16, 1.5, 3.0, 0.8, 3.0), a cone over a stem, turned to point down at the nozzle's
 * tip 0.5 mm above the move's end, in white at half opacity.
 */
function buildMarker(): THREE.Group {
  const material = new THREE.MeshLambertMaterial({ color: 0xffffff, transparent: true, opacity: 0.5 });
  const tip = new THREE.Mesh(new THREE.ConeGeometry(1.5, 3, 16), material);
  const stem = new THREE.Mesh(new THREE.CylinderGeometry(0.8, 0.8, 3, 16), material);
  // three's cone and cylinder stand along Y, centred: lay them along Z, the tip down at 0.5.
  tip.rotation.x = -Math.PI / 2;
  tip.position.z = 0.5 + 1.5;
  stem.rotation.x = Math.PI / 2;
  stem.position.z = 0.5 + 3 + 1.5;
  const marker = new THREE.Group();
  tip.userData.ownGeometry = stem.userData.ownGeometry = true;
  marker.add(tip, stem);
  marker.matrixAutoUpdate = false;
  return marker;
}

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
  /** Drawn after the toolpaths, against their depth, as GCodeViewer::render_markers. */
  private readonly markerScene = new THREE.Scene();
  private readonly marker = buildMarker();
  private readonly shells = new THREE.Group();
  private meshes = new AbortController();
  private shellGeneration = 0;
  // The desktop's gouraud_light: a light from the camera's direction and an ambient part.
  private readonly markerLight = new THREE.DirectionalLight(0xffffff, 2.2);
  private markerAt: ArrayLike<number> | undefined;
  readonly rig: CameraRig;
  private readonly resize: ResizeObserver;
  /** Where the sliced plate's origin is in the scene: G-code coordinates are the plate's. */
  private readonly origin = new THREE.Matrix4();
  private frame = 0;
  private loaded = false;

  constructor(host: HTMLElement, module: VGCodeModule) {
    this.host = host;
    this.canvas = document.createElement('canvas');
    // libvgcode finds the canvas by a selector.
    this.canvas.id = `toolpath-canvas-${++canvases}`;
    this.canvas.className = 'plate-canvas';
    host.appendChild(this.canvas);
    // WebGL fixes multisampling on the first getContext call. On touch devices create
    // the shared context before libvgcode requests its default antialiased one.
    const touch = matchMedia('(pointer: coarse)').matches;
    if (touch)
      this.canvas.getContext('webgl2', { alpha: false, depth: true, stencil: true, antialias: false });
    this.viewer = new module.VGCodeViewer(`#${this.canvas.id}`);
    // The moves slider walks the top layer's moves, as the desktop's default ("seq_top_layer_only").
    if (!this.viewer.isTopLayerOnly()) this.viewer.toggleTopLayerOnly();
    // Three and libvgcode draw into the same depth buffer.
    const context = this.canvas.getContext('webgl2')!;
    this.renderer = new THREE.WebGLRenderer({ canvas: this.canvas, context });
    this.renderer.setPixelRatio(touch ? Math.min(window.devicePixelRatio, 1.5) : window.devicePixelRatio);
    this.scene.add(this.plates, new THREE.AmbientLight(0xffffff, Math.PI));
    this.markerScene.add(
      new THREE.AmbientLight(0xffffff, 1.2),
      this.markerLight,
      this.markerLight.target,
      this.marker,
      this.shells,
    );
    this.rig = new CameraRig(this.canvas, () => this.render());
    this.canvas.addEventListener('dblclick', () => {
      if (matchMedia(compactQuery).matches) this.rig.fit();
    });
    this.canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    this.resize = new ResizeObserver(() => this.layout());
    this.resize.observe(host);
    this.layout();
  }

  dispose(): void {
    this.meshes.abort();
    cancelAnimationFrame(this.frame);
    this.resize.disconnect();
    this.rig.dispose();
    disposeChildren(this.plates);
    ++this.shellGeneration;
    disposeChildren(this.shells);
    disposeChildren(this.marker);
    this.viewer.delete();
    this.renderer.dispose();
    this.canvas.remove();
  }

  /** Draws the plates as the Prepare tab does; the toolpaths go on the current one. */
  setPlates(bed: Bed, plates: Project['plates'], current: number, name: string, dark: boolean): void {
    this.scene.background = new THREE.Color((dark ? SCENE_COLORS.dark : SCENE_COLORS.light).background);
    const frame = buildPlates(this.plates, bed, plates, current, name, dark, undefined, () => this.render());
    if (frame) this.rig.frame(frame.key, frame.box);
    const [ox, oy] = (plates.find((p) => p.index === current)?.offset ?? [0, 0]) as [number, number];
    this.origin.makeTranslation(ox, oy, 0);
    this.render();
  }

  /** Model matrices are already in world space. Only the toolpaths and marker need the plate origin. */
  setShells(objects: Project['objects'], plate: number, colors: readonly string[], failed: () => void): void {
    this.meshes.abort();
    this.meshes = new AbortController();
    const generation = ++this.shellGeneration;
    disposeChildren(this.shells);
    this.render();
    for (const object of objects) {
      for (const instance of object.instances) {
        if (!instance.printable || instance.plate !== plate) continue;
        for (const volume of object.volumes) {
          if (volume.type !== 'part') continue;
          void geometry(volume.display_mesh ?? volume.mesh, this.meshes.signal).then(
            (g) => {
              if (generation !== this.shellGeneration) return;
              const slot = (volume.extruder > 0 ? volume.extruder : object.filament) || 1;
              const material = new THREE.MeshPhongMaterial({
                color: colors[slot - 1] || '#b0bac4',
                transparent: true,
                opacity: 0.23,
                depthWrite: false,
                flatShading: true,
                shininess: 12,
              });
              const mesh = new THREE.Mesh(g, material);
              mesh.matrixAutoUpdate = false;
              mesh.matrix
                .fromArray(instance.transform)
                .multiply(new THREE.Matrix4().fromArray(volume.transform));
              this.shells.add(mesh);
              this.render();
            },
            () => {
              if (generation === this.shellGeneration) failed();
            },
          );
        }
      }
    }
  }

  /** Shows the tool marker at a move's end, in G-code coordinates; undefined hides it. */
  setMarker(position: ArrayLike<number> | undefined): void {
    this.markerAt = position;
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
      try {
        this.draw();
      } catch (e) {
        this.loaded = false;
        this.onLoad(0, e instanceof Error ? e.message : String(e));
      }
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
      this.marker.visible = !!this.markerAt;
      if (this.markerAt) {
        const { 0: x = 0, 1: y = 0, 2: z = 0 } = this.markerAt;
        this.marker.matrix.copy(this.origin).multiply(new THREE.Matrix4().makeTranslation(x, y, z));
      }
      if (this.markerAt || this.shells.children.length) {
        this.markerLight.position.copy(camera.position);
        this.markerLight.target.position.copy(this.rig.controls.target);
        this.renderer.resetState();
        this.renderer.autoClear = false;
        this.renderer.render(this.markerScene, camera);
        this.renderer.autoClear = true;
        this.renderer.resetState();
      }
    }
    this.onFrame();
  }
}
