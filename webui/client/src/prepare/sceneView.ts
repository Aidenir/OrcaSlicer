import * as THREE from 'three';
import { TransformControls } from 'three/addons/controls/TransformControls.js';

import type { ModelObject, Project } from '../api/projects';
import { CameraRig } from '../scene/camera';
import { buildPlates, disposeChildren, SCENE_COLORS, type Bed, type PlateAction } from '../scene/plates';
import { decodeMesh } from './meshBlob';

export type { Bed, PlateAction };

const DRAG_THRESHOLD = 4; // px a pointer may move and still pick
const LONG_PRESS = 500; // ms a touch rests to open the context menu
// The layer of the selected objects' meshes, which the outline pass draws.
const SELECTED_LAYER = 1;
// The desktop's selection outline (SelectionOutline.cpp, opengl_selection_outline_color): a white
// ring around the selected objects, RING_WIDTH_PX wide at a scale of 1.
const OUTLINE_COLOR = new THREE.Color(0xffffff);
const OUTLINE_WIDTH = 2.5;

/**
 * Draws a ring around the selected objects over the rendered scene: their silhouette goes into a
 * mask, and the pixels outside it but within the ring's width of it are painted.
 */
class SelectionOutline {
  private readonly mask = new THREE.WebGLRenderTarget(1, 1);
  private readonly white = new THREE.MeshBasicMaterial({ color: 0xffffff, side: THREE.DoubleSide });
  private readonly quad: THREE.Mesh<THREE.PlaneGeometry, THREE.ShaderMaterial>;
  private readonly screen = new THREE.Scene();
  private readonly screenCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

  constructor() {
    this.quad = new THREE.Mesh(
      new THREE.PlaneGeometry(2, 2),
      new THREE.ShaderMaterial({
        uniforms: {
          mask: { value: this.mask.texture },
          texel: { value: new THREE.Vector2(1, 1) },
          width: { value: OUTLINE_WIDTH },
          color: { value: OUTLINE_COLOR },
        },
        vertexShader:
          'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }',
        fragmentShader: `
          uniform sampler2D mask;
          uniform vec2 texel;
          uniform float width;
          uniform vec3 color;
          varying vec2 vUv;
          void main() {
            if (texture2D(mask, vUv).r > 0.5) discard;
            float near = 0.0;
            for (int i = 0; i < 16; ++i) {
              float a = float(i) * 0.3926991;
              vec2 dir = vec2(cos(a), sin(a)) * texel;
              near = max(near, texture2D(mask, vUv + dir * width).r);
              near = max(near, texture2D(mask, vUv + dir * width * 0.5).r);
            }
            if (near < 0.5) discard;
            gl_FragColor = vec4(color, 1.0);
          }`,
        depthTest: false,
        depthWrite: false,
        transparent: true,
      }),
    );
    this.screen.add(this.quad);
  }

  render(renderer: THREE.WebGLRenderer, scene: THREE.Scene, camera: THREE.Camera) {
    const size = renderer.getDrawingBufferSize(new THREE.Vector2());
    if (this.mask.width !== size.x || this.mask.height !== size.y) this.mask.setSize(size.x, size.y);
    const ratio = renderer.getPixelRatio();
    this.quad.material.uniforms.texel!.value.set(1 / size.x, 1 / size.y);
    this.quad.material.uniforms.width!.value = OUTLINE_WIDTH * ratio;

    const background = scene.background;
    const layers = camera.layers.mask;
    scene.background = null;
    scene.overrideMaterial = this.white;
    camera.layers.set(SELECTED_LAYER);
    renderer.setRenderTarget(this.mask);
    renderer.setClearColor(0x000000, 1);
    renderer.clear();
    renderer.render(scene, camera);
    renderer.setRenderTarget(null);
    camera.layers.mask = layers;
    scene.overrideMaterial = null;
    scene.background = background;

    const autoClear = renderer.autoClear;
    renderer.autoClear = false;
    renderer.render(this.screen, this.screenCamera);
    renderer.autoClear = autoClear;
  }

  dispose() {
    this.mask.dispose();
    this.white.dispose();
    this.quad.geometry.dispose();
    this.quad.material.dispose();
  }
}

/** The desktop's gizmos for moving the selection: Move, Rotate, Scale and Lay on face. */
export type Gizmo = 'move' | 'rotate' | 'scale' | 'flatten';

/** An instance's new matrix after a gizmo's drag, by columns. */
export interface InstanceMatrix {
  object: number;
  instance: number;
  matrix: number[];
}

/** An instance as drawn: its group, and the transform the server gave it. */
interface DrawnInstance {
  object: number;
  instance: number;
  group: THREE.Group;
  transform: THREE.Matrix4;
  bbox: THREE.Box3;
}

/** Where the pointer picked: an object's index, or undefined for empty space. */
export interface Pick {
  object: number | undefined;
  /** The plate under the pointer, when no object is. */
  plate?: number;
  /** Ctrl, Shift or Cmd was held: the pick adds to the selection or takes from it. */
  additive: boolean;
}

const geometries = new Map<string, Promise<THREE.BufferGeometry>>();

/** A mesh blob as geometry; each blob is fetched once. */
function geometry(hash: string): Promise<THREE.BufferGeometry> {
  let loading = geometries.get(hash);
  if (!loading) {
    loading = fetch(`${import.meta.env.BASE_URL}api/v1/blobs/${hash}`)
      .then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.arrayBuffer();
      })
      .then((buffer) => {
        const mesh = decodeMesh(buffer);
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.BufferAttribute(mesh.positions, 3));
        g.setIndex(new THREE.BufferAttribute(mesh.indices, 1));
        g.computeBoundingSphere();
        return g;
      });
    loading.catch(() => geometries.delete(hash));
    geometries.set(hash, loading);
  }
  return loading;
}

function matrix(values: readonly number[]): THREE.Matrix4 {
  return new THREE.Matrix4().fromArray(values);
}

/**
 * The Prepare tab's 3D view: the plates of the project's printer, its objects, and a camera that
 * orbits with the left button and pans with the right one, as the desktop's. Pointer events only, so
 * one finger works the same way.
 */
export class SceneView {
  /** Called on a click or tap. */
  onPick: (pick: Pick) => void = () => {};
  /** A double click: on an object, the desktop shows its settings; elsewhere, the global ones. */
  onDoublePick: (pick: Pick) => void = () => {};
  /** Called on a right click, or a long press of a finger, with where it happened in the page. */
  onContextMenu: (pick: Pick, x: number, y: number) => void = () => {};
  /** Called when a gizmo's drag ends, or a face is laid on the bed, with the instances' new matrices. */
  onTransform: (kind: Gizmo, instances: InstanceMatrix[]) => void = () => {};
  /** Called on a click of one of the buttons beside a plate. */
  onPlateAction: (plate: number, action: PlateAction) => void = () => {};
  /** Called as the pointer comes over a plate's button or leaves it, for its tooltip. */
  onPlateHover: (hovered: { plate: number; action: PlateAction } | undefined) => void = () => {};

  private readonly host: HTMLElement;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly rig: CameraRig;
  private readonly plates = new THREE.Group();
  private readonly objects = new THREE.Group();
  private readonly resize: ResizeObserver;
  private frame = 0;
  private generation = 0;
  private readonly outline = new SelectionOutline();
  private selected = false;
  private down: { x: number; y: number; button: number } | undefined;
  private longPress = 0;
  private readonly transform: TransformControls;
  private readonly pivot = new THREE.Object3D();
  private gizmo: Gizmo | undefined;
  private drawn: DrawnInstance[] = [];
  private selection: ReadonlySet<number> = new Set();
  /** The pivot's matrix when the drag started. */
  private pivotStart = new THREE.Matrix4();
  private platesArgs: [Bed, Project['plates'], number, string, boolean] | undefined;
  private hovered: { plate: number; action: PlateAction } | undefined;

  constructor(host: HTMLElement) {
    this.host = host;
    this.renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    this.renderer.setPixelRatio(window.devicePixelRatio);
    this.renderer.domElement.className = 'plate-canvas';
    host.appendChild(this.renderer.domElement);

    this.rig = new CameraRig(this.renderer.domElement, () => this.render());

    // The gizmo hears a press before the camera does, so that dragging a handle does not also turn the view.
    const element = this.renderer.domElement;
    this.rig.controls.disconnect();
    this.transform = new TransformControls(this.rig.camera, element);
    this.rig.controls.connect(element);
    this.transform.setSize(1.1);
    this.transform.addEventListener('dragging-changed', (e) => {
      this.rig.controls.enabled = !e.value;
    });
    this.transform.addEventListener('mouseDown', () => this.pivotStart.copy(this.pivot.matrix));
    this.transform.addEventListener('objectChange', () => this.preview());
    this.transform.addEventListener('mouseUp', () => this.commit());
    this.transform.addEventListener('change', () => this.render());
    this.pivot.matrixAutoUpdate = true;
    this.scene.add(this.pivot, this.transform.getHelper());

    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x606060, 2.2));
    const sun = new THREE.DirectionalLight(0xffffff, 1.6);
    sun.position.set(-0.4, -0.8, 1);
    this.scene.add(sun);
    this.scene.add(this.plates, this.objects);

    const canvas = this.renderer.domElement;
    canvas.addEventListener('pointerdown', this.pointerDown);
    canvas.addEventListener('pointerup', this.pointerUp);
    canvas.addEventListener('pointermove', this.pointerMove);
    canvas.addEventListener('pointercancel', this.cancelLongPress);
    canvas.addEventListener('pointerleave', this.pointerLeave);
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    canvas.addEventListener('dblclick', (e) => {
      if (!this.transform.dragging) this.onDoublePick(this.pick(e));
    });
    this.resize = new ResizeObserver(() => this.layout());
    this.resize.observe(host);
    this.layout();
  }

  dispose(): void {
    cancelAnimationFrame(this.frame);
    this.cancelLongPress();
    this.transform.dispose();
    this.resize.disconnect();
    this.outline.dispose();
    this.rig.dispose();
    disposeChildren(this.plates);
    disposeChildren(this.objects);
    this.renderer.dispose();
    this.renderer.domElement.remove();
  }

  /**
   * Draws the plates: the printer's bed at each plate's offset, with its 10 mm grid, its number at
   * its front right and, over the current one, the plate's name.
   */
  setPlates(bed: Bed, plates: Project['plates'], current: number, name: string, dark: boolean): void {
    this.platesArgs = [bed, plates, current, name, dark];
    this.scene.background = new THREE.Color((dark ? SCENE_COLORS.dark : SCENE_COLORS.light).background);
    const frame = this.buildPlates();
    if (frame) this.rig.frame(frame.key, frame.box);
    this.render();
  }

  private buildPlates() {
    if (!this.platesArgs) return undefined;
    return buildPlates(this.plates, ...this.platesArgs, {
      hovered: this.hovered,
      onIcon: () => this.render(),
    });
  }

  /** The button beside a plate under the pointer. */
  private plateButton(e: { clientX: number; clientY: number }) {
    const hit = this.raycaster(e)
      .intersectObjects(this.plates.children, true)
      .find((h) => h.object.userData.plateAction);
    return hit
      ? { plate: hit.object.userData.plate as number, action: hit.object.userData.plateAction as PlateAction }
      : undefined;
  }

  /**
   * Shows the objects, the selected ones outlined; `colors` are the filaments' colours, by filament
   * from 1.
   */
  setObjects(
    objects: readonly ModelObject[],
    colors: readonly string[],
    selected: ReadonlySet<number>,
  ): void {
    const generation = ++this.generation;
    disposeChildren(this.objects);
    this.selected = selected.size > 0;
    this.selection = selected;
    this.drawn = [];
    objects.forEach((object, index) => {
      object.instances.forEach((instance, instanceIndex) => {
        const group = new THREE.Group();
        group.matrixAutoUpdate = false;
        group.matrix.copy(matrix(instance.transform));
        group.userData.object = index;
        group.userData.instance = instanceIndex;
        this.drawn.push({
          object: index,
          instance: instanceIndex,
          group,
          transform: group.matrix.clone(),
          bbox: new THREE.Box3(
            new THREE.Vector3(...(instance.bbox.min as [number, number, number])),
            new THREE.Vector3(...(instance.bbox.max as [number, number, number])),
          ),
        });
        for (const volume of object.volumes) {
          const filament = Math.max(1, volume.extruder);
          const color = new THREE.Color(colors[filament - 1] || colors[0] || '#f2754e');
          const material = new THREE.MeshPhongMaterial({
            color,
            flatShading: true,
            shininess: 20,
            transparent: !instance.inside || volume.type !== 'part',
            opacity: volume.type !== 'part' ? 0.4 : instance.inside ? 1 : 0.55,
          });
          void geometry(volume.mesh).then(
            (g) => {
              if (generation !== this.generation) return material.dispose();
              const mesh = new THREE.Mesh(g, material);
              mesh.matrixAutoUpdate = false;
              mesh.matrix.copy(matrix(volume.transform));
              mesh.userData.object = index;
              mesh.userData.instance = instanceIndex;
              if (selected.has(index)) mesh.layers.enable(SELECTED_LAYER);
              group.add(mesh);
              this.render();
            },
            (error: unknown) => console.error(`mesh ${volume.mesh}:`, error),
          );
        }
        this.objects.add(group);
      });
    });
    this.placeGizmo();
    this.render();
  }

  /** Shows a gizmo on the selection, or none. */
  setGizmo(gizmo: Gizmo | undefined): void {
    this.gizmo = gizmo;
    this.placeGizmo();
    this.render();
  }

  /**
   * Puts the gizmo in the middle of the selected instances' box, as the desktop's gizmos sit on the
   * selection's bounding box; Lay on face has none, it is used by clicking a face.
   */
  private placeGizmo() {
    const chosen = this.drawn.filter((d) => this.selection.has(d.object));
    if (!this.gizmo || this.gizmo === 'flatten' || chosen.length === 0) {
      this.transform.detach();
      return;
    }
    const box = new THREE.Box3();
    for (const d of chosen) box.union(d.bbox);
    this.pivot.position.copy(box.getCenter(new THREE.Vector3()));
    this.pivot.quaternion.identity();
    this.pivot.scale.set(1, 1, 1);
    this.pivot.updateMatrix();
    this.transform.setMode(this.gizmo === 'move' ? 'translate' : this.gizmo);
    // The desktop moves and rotates along the scene's axes.
    this.transform.setSpace(this.gizmo === 'scale' ? 'local' : 'world');
    this.transform.attach(this.pivot);
  }

  /** Puts the instances back where the server last placed them, when it refused a drag. */
  cancelPreview(): void {
    for (const d of this.drawn) d.group.matrix.copy(d.transform);
    this.placeGizmo();
    this.render();
  }

  /** How the drag has moved the pivot so far. */
  private delta(): THREE.Matrix4 {
    this.pivot.updateMatrix();
    return this.pivot.matrix.clone().multiply(this.pivotStart.clone().invert());
  }

  /** The selected instances follow the drag in place, until the server's answer replaces them. */
  private preview() {
    const delta = this.delta();
    for (const d of this.drawn)
      if (this.selection.has(d.object)) d.group.matrix.copy(delta.clone().multiply(d.transform));
    this.render();
  }

  private commit() {
    const delta = this.delta();
    if (!this.gizmo || this.gizmo === 'flatten' || delta.equals(new THREE.Matrix4())) return;
    const kind = this.gizmo;
    this.onTransform(
      kind,
      this.drawn
        .filter((d) => this.selection.has(d.object))
        .map((d) => ({
          object: d.object,
          instance: d.instance,
          matrix: delta.clone().multiply(d.transform).toArray(),
        })),
    );
  }

  /**
   * Lay on face: turns the instance so that the face under the pointer lies on the bed, about the
   * middle of the instance (GLGizmoFlatten, which offers the faces of its convex hull; here any face
   * of the mesh). Returns whether a selected object's face was hit.
   */
  private flatten(e: { clientX: number; clientY: number }): boolean {
    this.objects.updateMatrixWorld(true);
    const hit = this.raycaster(e).intersectObjects(this.objects.children, true)[0];
    if (!hit?.face || !this.selection.has(hit.object.userData.object as number)) return false;
    const drawn = this.drawn.find(
      (d) => d.object === hit.object.userData.object && d.instance === hit.object.userData.instance,
    );
    if (!drawn) return false;
    const normal = hit.face.normal.clone().transformDirection(hit.object.matrixWorld).normalize();
    const turn = new THREE.Matrix4().makeRotationFromQuaternion(
      new THREE.Quaternion().setFromUnitVectors(normal, new THREE.Vector3(0, 0, -1)),
    );
    const centre = drawn.bbox.getCenter(new THREE.Vector3());
    const about = new THREE.Matrix4()
      .makeTranslation(centre.x, centre.y, centre.z)
      .multiply(turn)
      .multiply(new THREE.Matrix4().makeTranslation(-centre.x, -centre.y, -centre.z));
    this.onTransform('flatten', [
      { object: drawn.object, instance: drawn.instance, matrix: about.multiply(drawn.transform).toArray() },
    ]);
    return true;
  }

  /** Where the gizmo's middle is on the canvas, in CSS pixels, for tests. */
  gizmoAt(): [number, number] | undefined {
    if (!this.transform.object) return undefined;
    const p = this.pivot.position.clone().project(this.rig.camera);
    const { clientWidth: w, clientHeight: h } = this.host;
    return [((p.x + 1) / 2) * w, ((1 - p.y) / 2) * h];
  }

  /** The canvas as a PNG data URL, for tests and thumbnails. */
  snapshot(): string {
    this.draw();
    return this.renderer.domElement.toDataURL('image/png');
  }

  private layout() {
    const { clientWidth: w, clientHeight: h } = this.host;
    if (w === 0 || h === 0) return;
    // The stylesheet sizes the canvas: a size in pixels on it would keep the area from narrowing.
    this.renderer.setSize(w, h, false);
    this.rig.setAspect(w / h);
    this.render();
  }

  private render() {
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      this.draw();
    });
  }

  private draw() {
    this.renderer.render(this.scene, this.rig.camera);
    if (this.selected) this.outline.render(this.renderer, this.scene, this.rig.camera);
  }

  private pick(e: {
    clientX: number;
    clientY: number;
    ctrlKey: boolean;
    shiftKey: boolean;
    metaKey: boolean;
  }): Pick {
    const raycaster = this.raycaster(e);
    this.objects.updateMatrixWorld(true);
    const hit = raycaster.intersectObjects(this.objects.children, true)[0];
    const plate = hit
      ? undefined
      : raycaster
          .intersectObjects(this.plates.children, true)
          .find((h) => h.object.userData.plate !== undefined);
    return {
      object: hit ? (hit.object.userData.object as number) : undefined,
      plate: plate ? (plate.object.userData.plate as number) : undefined,
      additive: e.ctrlKey || e.shiftKey || e.metaKey,
    };
  }

  private raycaster(e: { clientX: number; clientY: number }): THREE.Raycaster {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const pointer = new THREE.Vector2(
      ((e.clientX - rect.left) / rect.width) * 2 - 1,
      -((e.clientY - rect.top) / rect.height) * 2 + 1,
    );
    const raycaster = new THREE.Raycaster();
    raycaster.setFromCamera(pointer, this.rig.camera);
    this.plates.updateMatrixWorld(true);
    return raycaster;
  }

  private readonly cancelLongPress = () => {
    clearTimeout(this.longPress);
    this.longPress = 0;
  };

  private readonly pointerDown = (e: PointerEvent) => {
    this.cancelLongPress();
    // A press on a gizmo's handle drags it, and picks nothing.
    this.down =
      (e.button === 0 || e.button === 2) && !this.transform.dragging
        ? { x: e.clientX, y: e.clientY, button: e.button }
        : undefined;
    if (!this.down) return;
    // A finger has no right button: resting it opens the context menu.
    if (e.pointerType !== 'mouse' && e.button === 0) {
      const at = { clientX: e.clientX, clientY: e.clientY, ctrlKey: false, shiftKey: false, metaKey: false };
      this.longPress = window.setTimeout(() => {
        this.longPress = 0;
        this.down = undefined;
        this.onContextMenu(this.pick(at), at.clientX, at.clientY);
      }, LONG_PRESS);
    }
  };

  private readonly pointerMove = (e: PointerEvent) => {
    const down = this.down;
    if (down && Math.hypot(e.clientX - down.x, e.clientY - down.y) > DRAG_THRESHOLD) this.cancelLongPress();
    // A plate's button lights up under a mouse that is not dragging, as on the desktop.
    if (e.pointerType !== 'mouse' || e.buttons !== 0) return;
    const hovered = this.plateButton(e);
    if (hovered?.plate === this.hovered?.plate && hovered?.action === this.hovered?.action) return;
    this.hovered = hovered;
    this.renderer.domElement.style.cursor = hovered ? 'pointer' : '';
    this.buildPlates();
    this.render();
    this.onPlateHover(hovered);
  };

  private readonly pointerLeave = () => {
    if (!this.hovered) return;
    this.hovered = undefined;
    this.renderer.domElement.style.cursor = '';
    this.buildPlates();
    this.render();
    this.onPlateHover(undefined);
  };

  private readonly pointerUp = (e: PointerEvent) => {
    this.cancelLongPress();
    const down = this.down;
    this.down = undefined;
    // A drag turns or pans the camera.
    if (
      !down ||
      down.button !== e.button ||
      Math.hypot(e.clientX - down.x, e.clientY - down.y) > DRAG_THRESHOLD
    )
      return;
    if (e.button === 2) return this.onContextMenu(this.pick(e), e.clientX, e.clientY);
    const button = this.plateButton(e);
    if (button) this.onPlateAction(button.plate, button.action);
    else if (this.gizmo === 'flatten' && this.flatten(e)) return;
    else this.onPick(this.pick(e));
  };
}
