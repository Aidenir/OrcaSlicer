import { compactQuery } from '../app/useCompact';
import * as THREE from 'three';
import { PlateHandles } from '../scene/plateHandles';

import type { FlattenFace, ModelObject, Project } from '../api/projects';
import { CameraRig } from '../scene/camera';
import { buildPlates, disposeChildren, SCENE_COLORS, type Bed, type PlateAction } from '../scene/plates';
import { geometry } from '../scene/geometry';
import { RotateGizmo, type Axis } from '../scene/rotateGizmo';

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
  readonly rig: CameraRig;
  private readonly plates = new THREE.Group();
  private readonly objects = new THREE.Group();
  private readonly resize: ResizeObserver;
  private frame = 0;
  private fingers = new Set<number>();
  private rotationStep?: number;
  private ringSpan = 0;

  setRotationStep(step: number | undefined) {
    if (this.rotationStep === step) return;
    this.rotationStep = step;
    if (this.gizmo === 'rotate') {
      this.placeGizmo();
      this.render();
    }
  }

  private ringSize() {
    if (!this.transform.compact) return 0;
    const camera = this.rig.camera;
    const span =
      camera instanceof THREE.PerspectiveCamera
        ? camera.position.distanceTo(this.pivot.position) *
          2 *
          Math.tan(THREE.MathUtils.degToRad(camera.fov / 2))
        : 2 / camera.zoom;
    return (span * 65) / Math.max(1, this.host.clientHeight);
  }

  // A second finger changes the gesture to camera control. Discard local previews
  // before TransformControls can emit mouseUp and send a project operation.
  private cancelDrag() {
    this.cancelLongPress();
    this.down = undefined;
    if (!this.rotating && !this.moving && !this.transform.dragging) return;
    this.rotating = false;
    this.moving = undefined;
    this.transform.dragging = false;
    this.transform.axis = null;
    this.rotate.end();
    this.rig.controls.enabled = true;
    this.showTooltip();
    this.cancelPreview();
  }
  private meshes = new AbortController();
  private generation = 0;
  private sourceObjects?: readonly ModelObject[];
  private sourceColors?: readonly string[];
  private sourceRevision?: number;
  private readonly outline = new SelectionOutline();
  private selected = false;
  private editing?: { object: number; volume: number; isolate: boolean };

  // The tool draws its working copy in world coordinates with the plate's existing camera.
  // Keep the source meshes mounted so closing the tool restores the scene immediately.
  beginEdit(object: number, volume: number, isolate: boolean, signal: AbortSignal) {
    const group = new THREE.Group();
    this.scene.add(group);
    this.editing = { object, volume, isolate };
    this.highlight();
    this.cancelLongPress();
    this.down = undefined;
    this.updateEditVisibility();
    signal.addEventListener('abort', () => {
      this.scene.remove(group);
      this.editing = undefined;
      this.updateEditVisibility();
    });
    return {
      scene: group,
      canvas: this.renderer.domElement,
      camera: () => this.rig.camera,
      render: () => this.render(),
    };
  }

  private updateEditVisibility() {
    for (const d of this.drawn) for (const mesh of d.group.children) this.showSource(mesh);
    this.placeCorners();
    this.render();
  }

  private showSource(mesh: THREE.Object3D) {
    const e = this.editing;
    const { object, instance, volume } = mesh.userData;
    mesh.visible = !e || (!e.isolate && !(object === e.object && instance === 0 && volume === e.volume));
  }
  private down: { x: number; y: number; button: number } | undefined;
  private longPress = 0;
  private readonly transform: PlateHandles;
  /** The Rotate gizmo, the desktop's own (GLGizmoRotate3D), in place of TransformControls' rotate mode. */
  private readonly rotate = new RotateGizmo();
  /** A drag of one of its grabbers. */
  private rotating = false;
  /** The angle the rotate gizmo shows, by the pointer. */
  private readonly tooltip: HTMLDivElement;
  private readonly pivot = new THREE.Object3D();
  private gizmo: Gizmo | undefined;
  private drawn: DrawnInstance[] = [];
  private selection: ReadonlySet<number> = new Set();
  /** The faces Lay on face offers, of the one selected object. */
  private faces: { object: number; faces: readonly FlattenFace[] } | undefined;
  private hoveredFace: { instance: number; face: number } | undefined;
  // GLGizmoBase::FLATTEN_COLOR and FLATTEN_HOVER_COLOR
  private readonly faceMaterial = new THREE.MeshBasicMaterial({
    color: new THREE.Color().setRGB(0.96, 0.93, 0.93, THREE.SRGBColorSpace),
    transparent: true,
    opacity: 0.5,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  private readonly faceHoverMaterial = new THREE.MeshBasicMaterial({
    color: 0xffffff,
    transparent: true,
    opacity: 0.75,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  /**
   * A left drag on an object, moving the objects along the bed at the height it was taken at
   * (GLCanvas3D::on_mouse()'s m_mouse.drag): the selection when the object is in it, else the object.
   */
  private moving:
    | {
        objects: ReadonlySet<number>;
        plane: THREE.Plane;
        start: THREE.Vector3;
        delta: THREE.Matrix4;
        moved: boolean;
      }
    | undefined;
  /** The selection's box, marked at its corners (Selection::render_bounding_box). */
  private readonly corners = new THREE.LineSegments(
    new THREE.BufferGeometry(),
    // Over everything, as the desktop draws them: last, without the depth test.
    new THREE.LineBasicMaterial({ color: 0xffffff, depthTest: false, transparent: true }),
  );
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

    // OrbitControls records the first finger before a handle disables camera motion.
    // It can then take over a two-finger gesture without losing the first contact.
    this.transform = new PlateHandles(this.rig.camera, this.renderer.domElement);
    this.transform.setSize(1.1);
    this.transform.addEventListener('dragging-changed', (e) => {
      this.rig.controls.enabled = !e.value;
    });
    this.transform.addEventListener('mouseDown', () => this.pivotStart.copy(this.pivot.matrix));
    this.transform.addEventListener('objectChange', () => this.preview());
    this.transform.addEventListener('mouseUp', () => this.commit());
    this.transform.addEventListener('change', () => this.render());
    this.pivot.matrixAutoUpdate = true;
    this.scene.add(this.pivot, this.transform.getHelper(), this.transform.handles, this.rotate.group);
    this.tooltip = document.createElement('div');
    this.tooltip.className = 'gizmo-tooltip';
    this.tooltip.hidden = true;
    host.appendChild(this.tooltip);

    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x606060, 2.2));
    const sun = new THREE.DirectionalLight(0xffffff, 1.6);
    sun.position.set(-0.4, -0.8, 1);
    this.scene.add(sun);
    this.corners.renderOrder = 10;
    this.scene.add(this.plates, this.objects, this.corners);

    const canvas = this.renderer.domElement;
    canvas.addEventListener('pointerdown', this.pointerDown);
    canvas.addEventListener('pointerup', this.pointerUp);
    canvas.addEventListener('pointermove', this.pointerMove);
    canvas.addEventListener(
      'pointerdown',
      (event) => {
        if (event.pointerType !== 'touch') {
          this.transform.enabled = !this.rig.panMode;
          return;
        }
        this.fingers.add(event.pointerId);
        if (this.fingers.size > 1) this.cancelDrag();
        this.transform.enabled = !this.rig.panMode && this.fingers.size === 1;
      },
      true,
    );
    const release = (event: PointerEvent) => {
      if (event.type === 'pointercancel') this.cancelDrag();
      this.fingers.delete(event.pointerId);
      if (!this.fingers.size) this.transform.enabled = true;
    };
    canvas.addEventListener('pointercancel', release, true);
    canvas.addEventListener('pointerup', release, true);
    canvas.addEventListener('pointerleave', this.pointerLeave);
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    canvas.addEventListener('dblclick', (e) => {
      if (this.editing || this.transform.dragging) return;
      const pick = this.pick(e);
      if (this.transform.compact && pick.object === undefined) this.rig.fit();
      else if (!this.rig.panMode) this.onDoublePick(pick);
    });
    this.resize = new ResizeObserver(() => this.layout());
    this.resize.observe(host);
    this.layout();
  }

  dispose(): void {
    this.meshes.abort();
    ++this.generation;
    cancelAnimationFrame(this.frame);
    this.cancelLongPress();
    this.transform.dispose();
    this.rotate.dispose();
    this.tooltip.remove();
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
    revision?: number,
  ): void {
    if (
      objects === this.sourceObjects &&
      colors === this.sourceColors &&
      revision === this.sourceRevision &&
      !this.moving?.moved
    ) {
      this.selection = selected;
      this.selected = selected.size > 0;
      for (const d of this.drawn)
        for (const child of d.group.children) {
          if (child.userData.volume === undefined) continue;
          if (selected.has(d.object)) child.layers.enable(SELECTED_LAYER);
          else child.layers.disable(SELECTED_LAYER);
        }
      this.placeGizmo();
      this.placeCorners();
      this.buildFaces();
      this.render();
      return;
    }
    this.sourceObjects = objects;
    this.sourceColors = colors;
    this.sourceRevision = revision;
    this.meshes.abort();
    this.meshes = new AbortController();
    const generation = ++this.generation;
    disposeChildren(this.objects);
    this.selected = selected.size > 0;
    this.selection = selected;
    this.highlighted = undefined;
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
        for (const [volumeIndex, volume] of object.volumes.entries()) {
          const filament = Math.max(1, volume.extruder);
          const color = new THREE.Color(colors[filament - 1] || colors[0] || '#f2754e');
          const material = new THREE.MeshPhongMaterial({
            color,
            flatShading: true,
            shininess: 20,
            transparent: !instance.inside || volume.type !== 'part',
            opacity: volume.type !== 'part' ? 0.4 : instance.inside ? 1 : 0.55,
          });
          const signal = this.meshes.signal;
          const compact = matchMedia(compactQuery).matches || matchMedia('(pointer: coarse)').matches;
          const final = compact ? (volume.display_mesh ?? volume.mesh) : volume.mesh;
          const draft = volume.draft_mesh;
          const draw = async () => {
            let mesh: THREE.Mesh | undefined;
            for (const hash of draft && draft !== final ? [draft, final] : [final]) {
              try {
                const g = await geometry(hash, signal);
                if (generation !== this.generation || signal.aborted) {
                  if (!mesh) material.dispose();
                  return;
                }
                if (mesh) mesh.geometry = g;
                else {
                  mesh = new THREE.Mesh(g, material);
                  mesh.matrixAutoUpdate = false;
                  mesh.matrix.copy(matrix(volume.transform));
                  mesh.userData.object = index;
                  mesh.userData.instance = instanceIndex;
                  mesh.userData.volume = volumeIndex;
                  this.showSource(mesh);
                  if (this.selection.has(index)) mesh.layers.enable(SELECTED_LAYER);
                  group.add(mesh);
                }
                this.render();
              } catch (error) {
                if (hash === final && !mesh) {
                  material.dispose();
                  console.error(`mesh ${hash}:`, error);
                }
              }
            }
          };
          void draw();
        }
        this.objects.add(group);
      });
    });
    this.placeGizmo();
    this.placeCorners();
    this.buildFaces();
    // The selection changed under a drag that took an object outside it.
    if (this.moving?.moved) this.applyMove();
    this.render();
  }

  /**
   * Marks the corners of the selected instances' box with lines a fifth of its size along each
   * axis, as the desktop marks the selection; `delta` is a drag's move so far.
   */
  private placeCorners(delta?: THREE.Matrix4, objects: ReadonlySet<number> = this.selection) {
    const box = new THREE.Box3();
    for (const d of this.drawn)
      if (objects.has(d.object)) box.union(delta ? d.bbox.clone().applyMatrix4(delta) : d.bbox);
    this.corners.visible = !this.editing && !box.isEmpty();
    if (box.isEmpty()) return;
    const size = box.getSize(new THREE.Vector3()).multiplyScalar(0.2);
    const points: number[] = [];
    for (const x of [0, 1])
      for (const y of [0, 1])
        for (const z of [0, 1]) {
          const c = new THREE.Vector3(
            x ? box.max.x : box.min.x,
            y ? box.max.y : box.min.y,
            z ? box.max.z : box.min.z,
          );
          const towards = new THREE.Vector3(x ? -size.x : size.x, y ? -size.y : size.y, z ? -size.z : size.z);
          for (let axis = 0; axis < 3; ++axis) {
            const end = c.clone().setComponent(axis, c.getComponent(axis) + towards.getComponent(axis));
            points.push(...c.toArray(), ...end.toArray());
          }
        }
    this.corners.geometry.setAttribute('position', new THREE.Float32BufferAttribute(points, 3));
    this.corners.geometry.computeBoundingSphere();
  }

  /** Shows a gizmo on the selection, or none. */
  setGizmo(gizmo: Gizmo | undefined): void {
    this.gizmo = gizmo;
    this.placeGizmo();
    this.buildFaces();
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
      this.rotate.hide();
      this.showTooltip();
      return;
    }
    const box = new THREE.Box3();
    for (const d of chosen) box.union(d.bbox);
    this.pivot.position.copy(box.getCenter(new THREE.Vector3()));
    this.pivot.quaternion.identity();
    this.pivot.scale.set(1, 1, 1);
    this.pivot.updateMatrix();
    if (this.gizmo === 'rotate') {
      this.transform.detach();
      const size = box.getSize(new THREE.Vector3());
      // Selection::get_bounding_sphere(), as near as the box gives it.
      this.ringSpan = this.ringSize();
      this.rotate.place(
        this.pivot.position,
        size.length() / 2,
        Math.max(size.x, size.y, size.z),
        this.ringSpan,
        this.rotationStep,
      );
      return;
    }
    this.rotate.hide();
    this.showTooltip();
    this.transform.setMode(this.gizmo === 'move' ? 'translate' : this.gizmo);
    // The desktop moves and rotates along the scene's axes.
    this.transform.setSpace(this.gizmo === 'scale' ? 'local' : 'world');
    this.transform.place(this.pivot, box);
  }

  /** Puts the instances back where the server last placed them, when it refused a drag. */
  cancelPreview(): void {
    for (const d of this.drawn) d.group.matrix.copy(d.transform);
    this.placeGizmo();
    this.placeCorners();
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
    this.placeCorners(delta);
    this.render();
  }

  /** The dragged objects follow the pointer in place, until the server's answer replaces them. */
  private applyMove() {
    const { objects, delta } = this.moving!;
    for (const d of this.drawn)
      if (objects.has(d.object)) d.group.matrix.copy(delta.clone().multiply(d.transform));
    this.placeCorners(delta, objects);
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
   * Shows the faces Lay on face offers for `object` on each of its instances (GLGizmoFlatten), or none.
   * The faces are in object coordinates.
   */
  setFlattenFaces(object: number | undefined, faces: readonly FlattenFace[] | undefined): void {
    this.faces = object !== undefined && faces ? { object, faces } : undefined;
    this.hoveredFace = undefined;
    this.buildFaces();
    this.render();
  }

  private buildFaces() {
    for (const d of this.drawn)
      for (const child of [...d.group.children])
        if (child.userData.face !== undefined) {
          d.group.remove(child);
          (child as THREE.Mesh).geometry.dispose();
        }
    const shown = this.faces;
    if (!shown || this.gizmo !== 'flatten') return;
    for (const d of this.drawn) {
      if (d.object !== shown.object) continue;
      shown.faces.forEach((face, index) => {
        // The outline is convex and in order: a triangle fan.
        const points = face.vertices.map((v) => new THREE.Vector3(...(v as [number, number, number])));
        const positions: number[] = [];
        for (let i = 1; i + 1 < points.length; ++i)
          positions.push(...points[0]!.toArray(), ...points[i]!.toArray(), ...points[i + 1]!.toArray());
        const geometry = new THREE.BufferGeometry();
        geometry.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
        const mesh = new THREE.Mesh(geometry, this.faceMaterial);
        mesh.userData.object = d.object;
        mesh.userData.instance = d.instance;
        mesh.userData.face = index;
        mesh.userData.ownGeometry = true;
        mesh.renderOrder = 1;
        d.group.add(mesh);
      });
    }
    this.lightFace();
  }

  /** The face under the mouse in the hover colour, the others in the plain one. */
  private lightFace() {
    for (const d of this.drawn)
      for (const child of d.group.children)
        if (child.userData.face !== undefined)
          (child as THREE.Mesh).material =
            this.hoveredFace?.instance === d.instance &&
            d.object === this.faces?.object &&
            this.hoveredFace.face === child.userData.face
              ? this.faceHoverMaterial
              : this.faceMaterial;
  }

  /** The offered face under the pointer, if any. */
  private faceAt(e: { clientX: number; clientY: number }) {
    if (!this.faces) return undefined;
    this.objects.updateMatrixWorld(true);
    const hit = this.raycaster(e).intersectObjects(this.objects.children, true)[0];
    return hit?.object.userData.face !== undefined
      ? { instance: hit.object.userData.instance as number, face: hit.object.userData.face as number }
      : undefined;
  }

  /**
   * Lay on face: turns the instance so that the face clicked lies on the bed (GLGizmoFlatten's
   * mouse click, Selection::flattening_rotate()); the server then drops it onto the bed. Without the
   * offered faces, any face of the mesh. Returns whether a selected object's face was hit.
   */
  private flatten(e: { clientX: number; clientY: number }): boolean {
    this.objects.updateMatrixWorld(true);
    const hit = this.raycaster(e).intersectObjects(this.objects.children, true)[0];
    if (!hit?.face || !this.selection.has(hit.object.userData.object as number)) return false;
    const drawn = this.drawn.find(
      (d) => d.object === hit.object.userData.object && d.instance === hit.object.userData.instance,
    );
    if (!drawn) return false;
    const offered = this.faces?.faces[hit.object.userData.face as number];
    // The face's normal in object coordinates: the mesh's normal through its volume's matrix.
    const normal = offered
      ? new THREE.Vector3(...(offered.normal as [number, number, number]))
      : hit.face.normal.clone().transformDirection(hit.object.matrix);
    if (!offered && this.faces) return true;
    // lay_on_face_rotation(): the normal through the instance's matrix without its offset, turned to
    // point down; one pointing straight up turns over about X.
    const offset = new THREE.Vector3().setFromMatrixPosition(drawn.transform);
    const linear = drawn.transform.clone().setPosition(0, 0, 0);
    const turned = normal.applyMatrix3(new THREE.Matrix3().getNormalMatrix(linear)).normalize();
    const down = new THREE.Vector3(0, 0, -1);
    const rotation =
      turned.dot(down) < -1 + 1e-9
        ? new THREE.Matrix4().makeRotationX(Math.PI)
        : new THREE.Matrix4().makeRotationFromQuaternion(
            new THREE.Quaternion().setFromUnitVectors(turned, down),
          );
    const matrix = new THREE.Matrix4()
      .makeTranslation(offset.x, offset.y, offset.z)
      .multiply(rotation)
      .multiply(linear);
    this.onTransform('flatten', [
      { object: drawn.object, instance: drawn.instance, matrix: matrix.toArray() },
    ]);
    return true;
  }

  /** Where the current plate's name is on the canvas, in CSS pixels, for tests. */
  plateNameAt(): [number, number] | undefined {
    this.plates.updateMatrixWorld(true);
    let name: THREE.Object3D | undefined;
    this.plates.traverse((node) => {
      if (node.userData.plateAction === 'rename' && node.userData.sharedMap === undefined) name = node;
    });
    if (!name) return undefined;
    const p = new THREE.Vector3().setFromMatrixPosition(name.matrixWorld).project(this.rig.camera);
    const { clientWidth: w, clientHeight: h } = this.host;
    return [((p.x + 1) / 2) * w, ((1 - p.y) / 2) * h];
  }

  /** Where the gizmo's middle is on the canvas, in CSS pixels, for tests. */
  gizmoAt(): [number, number] | undefined {
    if (!this.transform.object && !this.rotate.visible) return undefined;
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
    this.rotate.setResolution(w, h);
    this.rig.setAspect(w / h);
    const compact = matchMedia(compactQuery).matches;
    if (compact !== this.transform.compact) {
      this.transform.compact = compact;
      this.placeGizmo();
    }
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
    // A mobile ring needs a minimum screen radius even after a pinch.
    if (
      this.rotate.visible &&
      !this.rotating &&
      Math.abs(this.ringSize() - this.ringSpan) > this.ringSpan * 0.05
    )
      this.placeGizmo();
    this.transform.camera = this.rig.camera;
    this.transform.updateHandles();
    this.renderer.render(this.scene, this.rig.camera);
    if (this.selected && !this.editing) this.outline.render(this.renderer, this.scene, this.rig.camera);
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

  /** Where a scene point is on the canvas, in CSS pixels. */
  private toCanvas(p: THREE.Vector3): [number, number] {
    const v = p.clone().project(this.rig.camera);
    const { clientWidth: w, clientHeight: h } = this.host;
    return [((v.x + 1) / 2) * w, ((1 - v.y) / 2) * h];
  }

  private rotateGrabberAt(e: { clientX: number; clientY: number }): Axis | undefined {
    const rect = this.renderer.domElement.getBoundingClientRect();
    return this.rotate.grabberAt(
      e.clientX - rect.left,
      e.clientY - rect.top,
      (p) => this.toCanvas(p),
      this.transform.compact ? 23 : undefined,
    );
  }

  /** The rotate gizmo's tooltip beside the pointer, or none. */
  private showTooltip(e?: { clientX: number; clientY: number }) {
    const text = e && this.rotate.tooltip();
    this.tooltip.hidden = !text;
    if (!text || !e) return;
    const rect = this.host.getBoundingClientRect();
    this.tooltip.textContent = text;
    this.tooltip.style.left = `${e.clientX - rect.left + 12}px`;
    this.tooltip.style.top = `${e.clientY - rect.top + 16}px`;
  }

  /** Where a plate's button is on the canvas, in CSS pixels, for tests. */
  plateButtonAt(plate: number, action: PlateAction): [number, number] | undefined {
    this.plates.updateMatrixWorld(true);
    let at: [number, number] | undefined;
    this.plates.traverse((o) => {
      if (o.userData.plate === plate && o.userData.plateAction === action && !at)
        at = this.toCanvas(new THREE.Vector3().setFromMatrixPosition(o.matrixWorld));
    });
    return at;
  }

  /** Where the rotate gizmo's grabber of an axis is on the canvas, in CSS pixels, for tests. */
  rotateGrabber(axis: Axis): [number, number] | undefined {
    return this.rotate.visible ? this.toCanvas(this.rotate.grabberCenter(axis)) : undefined;
  }

  private readonly cancelLongPress = () => {
    clearTimeout(this.longPress);
    this.longPress = 0;
  };

  private edgeStart?: number;
  private screenAngle(e: PointerEvent) {
    const rect = this.host.getBoundingClientRect();
    const [x, y] = this.toCanvas(this.pivot.position);
    return Math.atan2(y + rect.top - e.clientY, e.clientX - rect.left - x);
  }

  private readonly pointerDown = (e: PointerEvent) => {
    this.highlight();
    if (this.editing || this.rig.panMode || this.fingers.size > 1) return;
    this.cancelLongPress();
    // A press on a gizmo's handle drags it, and picks nothing.
    this.down =
      (e.button === 0 || e.button === 2) && !this.transform.dragging
        ? { x: e.clientX, y: e.clientY, button: e.button }
        : undefined;
    if (!this.down) return;
    const grabbed = e.button === 0 ? this.rotateGrabberAt(e) : undefined;
    if (grabbed !== undefined) {
      this.down = undefined;
      this.rotating = true;
      this.pivotStart.copy(this.pivot.matrix);
      this.rotate.begin(grabbed);
      // An edge-on rotation plane has no unique ray intersection. Use a
      // screen-space turn from the initial contact for that projection.
      this.edgeStart = undefined;
      if (
        this.transform.compact &&
        Math.abs(this.rig.camera.getWorldDirection(new THREE.Vector3()).getComponent(grabbed)) < 0.12
      ) {
        this.edgeStart = this.screenAngle(e);
      }
      this.rig.controls.enabled = false;
      this.renderer.domElement.setPointerCapture(e.pointerId);
      this.showTooltip(e);
      this.render();
      return;
    }
    if (e.button === 0 && !(e.ctrlKey || e.shiftKey || e.metaKey)) {
      this.objects.updateMatrixWorld(true);
      const hit = this.raycaster(e).intersectObjects(this.objects.children, true)[0];
      const object = hit?.object.userData.object as number | undefined;
      if (hit && object !== undefined) {
        this.moving = {
          objects: this.selection.has(object) ? new Set(this.selection) : new Set([object]),
          plane: new THREE.Plane(new THREE.Vector3(0, 0, 1), -hit.point.z),
          start: hit.point.clone(),
          delta: new THREE.Matrix4(),
          moved: false,
        };
        // The camera heard the press first; it must not turn the view as well.
        this.rig.controls.enabled = false;
      }
    }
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
    if (this.editing) return;
    if (this.rotating) {
      if (this.edgeStart !== undefined)
        this.rotate.turn(this.screenAngle(e) - this.edgeStart, this.rotationStep);
      else this.rotate.drag(this.raycaster(e).ray, this.rotationStep);
      this.pivot.quaternion.copy(this.rotate.rotation());
      this.preview();
      this.showTooltip(e);
      return;
    }
    const down = this.down;
    if (down && Math.hypot(e.clientX - down.x, e.clientY - down.y) > DRAG_THRESHOLD) this.cancelLongPress();
    const moving = this.moving;
    if (moving && down) {
      if (!moving.moved && Math.hypot(e.clientX - down.x, e.clientY - down.y) <= DRAG_THRESHOLD) return;
      if (!moving.moved) {
        moving.moved = true;
        // Dragging an object outside the selection selects it, as a click would.
        const [first] = moving.objects;
        if (moving.objects.size === 1 && first !== undefined && !this.selection.has(first))
          this.onPick({ object: first, plate: undefined, additive: false });
      }
      const at = this.raycaster(e).ray.intersectPlane(moving.plane, new THREE.Vector3());
      if (!at) return;
      moving.delta.makeTranslation(at.x - moving.start.x, at.y - moving.start.y, 0);
      this.applyMove();
      return;
    }
    // A plate's button lights up under a mouse that is not dragging, as on the desktop.
    if (e.pointerType !== 'mouse' || e.buttons !== 0) return;
    if (this.rotate.visible) {
      if (this.rotate.hover(this.rotateGrabberAt(e))) this.render();
      this.showTooltip(e);
    }
    if (this.gizmo === 'flatten') {
      const face = this.faceAt(e);
      if (face?.instance !== this.hoveredFace?.instance || face?.face !== this.hoveredFace?.face) {
        this.hoveredFace = face;
        this.lightFace();
        this.render();
      }
    }
    const hovered = this.plateButton(e);
    if (!this.down && !this.transform.dragging && !this.gizmo)
      this.highlight(hovered ? undefined : this.pick(e).object);
    if (hovered?.plate === this.hovered?.plate && hovered?.action === this.hovered?.action) return;
    this.hovered = hovered;
    this.renderer.domElement.style.cursor = hovered ? 'pointer' : '';
    this.buildPlates();
    this.render();
    this.onPlateHover(hovered);
  };

  private highlighted?: number;
  private highlight(index?: number) {
    if (index === this.highlighted) return;
    this.highlighted = index;
    for (const d of this.drawn)
      for (const mesh of d.group.children)
        if (mesh instanceof THREE.Mesh && mesh.material instanceof THREE.MeshPhongMaterial)
          mesh.material.emissive.setHex(d.object === index ? 0x26433f : 0);
    this.render();
  }

  private readonly pointerLeave = () => {
    this.highlight();
    if (!this.rotating && this.rotate.hover(undefined)) {
      this.showTooltip();
      this.render();
    }
    if (!this.hovered) return;
    this.hovered = undefined;
    this.renderer.domElement.style.cursor = '';
    this.buildPlates();
    this.render();
    this.onPlateHover(undefined);
  };

  private readonly pointerUp = (e: PointerEvent) => {
    if (this.editing) return;
    this.cancelLongPress();
    if (this.rotating) {
      this.rotating = false;
      this.rig.controls.enabled = true;
      this.commit();
      this.rotate.end();
      this.showTooltip(e);
      this.render();
      return;
    }
    const down = this.down;
    this.down = undefined;
    const moving = this.moving;
    this.moving = undefined;
    if (moving) {
      this.rig.controls.enabled = true;
      if (moving.moved) {
        if (!moving.delta.equals(new THREE.Matrix4()))
          this.onTransform(
            'move',
            this.drawn
              .filter((d) => moving.objects.has(d.object))
              .map((d) => ({
                object: d.object,
                instance: d.instance,
                matrix: moving.delta.clone().multiply(d.transform).toArray(),
              })),
          );
        return;
      }
    }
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
