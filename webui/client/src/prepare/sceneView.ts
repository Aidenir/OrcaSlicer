import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

import type { ModelObject, Project } from '../api/projects';
import { decodeMesh } from './meshBlob';

/** The printer's bed, as GET /api/v1/presets gives it. */
export interface Bed {
  area: number[][];
  height: number;
}

// The desktop's 3D scene colours (GLCanvas3D.cpp, PartPlate.cpp), light and dark.
// The desktop's colours: the canvas (GLCanvas3D DEFAULT_BG_LIGHT_COLOR*), the current plate's bed
// (Bed3D DEFAULT_MODEL_COLOR*) and grid (PartPlate LINE_TOP_SEL_*), the other plates (UNSELECT_*,
// LINE_TOP_*), and the plates' names and numbers (PartPlate's text textures).
const COLORS = {
  light: {
    background: 0xe7e7e7,
    plate: 0x535656,
    grid: 0x878b88,
    otherPlate: 0xd1d1d1,
    otherGrid: 0xe3e3e3,
    outline: 0x8a8a8a,
  },
  dark: {
    background: 0x54545a,
    plate: 0x414148,
    grid: 0x4c4c55,
    otherPlate: 0x626269,
    otherGrid: 0x6e6e76,
    outline: 0x3a3a40,
  },
};
const PLATE_TEXT = '#f2754e';
// PartPlate.cpp's sizes, in its icon units, scaled to the bed by icon_scale_factor()
const ICON_SIZE = 16;
const NAME_SIZE = 9;
const ICON_GAP_LEFT = 3;
const TEXT_OFFSET_X2 = 1;
const TEXT_OFFSET_Y = 1;
const PLATE_GAP = 1 / 5;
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

/** Where the pointer picked: an object's index, or undefined for empty space. */
export interface Pick {
  object: number | undefined;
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

function disposeChildren(group: THREE.Group) {
  for (const child of [...group.children]) {
    group.remove(child);
    child.traverse((node) => {
      const n = node as THREE.Mesh | THREE.LineSegments;
      // Mesh geometries are shared through the blob cache, so only the scene's own are freed.
      if (node.userData.ownGeometry) n.geometry?.dispose();
      const materials = Array.isArray(n.material) ? n.material : n.material ? [n.material] : [];
      for (const m of materials) {
        (m as THREE.MeshBasicMaterial).map?.dispose();
        m.dispose();
      }
    });
  }
}

/**
 * A text flat on the bed, as the desktop draws a plate's name and number: `height` mm tall, its
 * bottom left corner at (x, y), or its box filled when `width` is given.
 */
function bedText(text: string, x: number, y: number, height: number, width?: number): THREE.Mesh {
  const px = 64;
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d')!;
  const font = `700 ${px}px ${getComputedStyle(document.body).fontFamily || 'sans-serif'}`;
  ctx.font = font;
  canvas.width = Math.ceil(ctx.measureText(text).width) + 4;
  canvas.height = Math.ceil(px * 1.25);
  ctx.font = font;
  ctx.fillStyle = PLATE_TEXT;
  ctx.textBaseline = 'middle';
  ctx.fillText(text, 2, canvas.height / 2);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.anisotropy = 8;
  const w = width ?? (height * canvas.width) / canvas.height;
  const mesh = new THREE.Mesh(
    new THREE.PlaneGeometry(w, height),
    new THREE.MeshBasicMaterial({ map: texture, transparent: true, depthWrite: false }),
  );
  mesh.userData.ownGeometry = true;
  mesh.position.set(x + w / 2, y + height / 2, 0.01);
  return mesh;
}

/**
 * The Prepare tab's 3D view: the plates of the project's printer, its objects, and a camera that
 * orbits with the left button and pans with the right one, as the desktop's. Pointer events only, so
 * one finger works the same way.
 */
export class SceneView {
  /** Called on a click or tap. */
  onPick: (pick: Pick) => void = () => {};
  /** Called on a right click, or a long press of a finger, with where it happened in the page. */
  onContextMenu: (pick: Pick, x: number, y: number) => void = () => {};

  private readonly host: HTMLElement;
  private readonly renderer: THREE.WebGLRenderer;
  private readonly scene = new THREE.Scene();
  private readonly camera = new THREE.PerspectiveCamera(35, 1, 1, 20000);
  private readonly controls: OrbitControls;
  private readonly plates = new THREE.Group();
  private readonly objects = new THREE.Group();
  private readonly resize: ResizeObserver;
  private frame = 0;
  private fitted = '';
  private generation = 0;
  private readonly outline = new SelectionOutline();
  private selected = false;
  private down: { x: number; y: number; button: number } | undefined;
  private longPress = 0;

  constructor(host: HTMLElement) {
    this.host = host;
    this.renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    this.renderer.setPixelRatio(window.devicePixelRatio);
    this.renderer.domElement.className = 'plate-canvas';
    host.appendChild(this.renderer.domElement);

    THREE.Object3D.DEFAULT_UP.set(0, 0, 1);
    this.camera.up.set(0, 0, 1);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.mouseButtons = {
      LEFT: THREE.MOUSE.ROTATE,
      MIDDLE: THREE.MOUSE.PAN,
      RIGHT: THREE.MOUSE.PAN,
    };
    this.controls.screenSpacePanning = true;
    this.controls.addEventListener('change', () => this.render());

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
    canvas.addEventListener('contextmenu', (e) => e.preventDefault());
    this.resize = new ResizeObserver(() => this.layout());
    this.resize.observe(host);
    this.layout();
  }

  dispose(): void {
    cancelAnimationFrame(this.frame);
    this.cancelLongPress();
    this.resize.disconnect();
    this.outline.dispose();
    this.controls.dispose();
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
    const colors = dark ? COLORS.dark : COLORS.light;
    this.scene.background = new THREE.Color(colors.background);
    disposeChildren(this.plates);
    if (bed.area.length < 3) return this.render();

    const xs = bed.area.map((p) => p[0]!);
    const ys = bed.area.map((p) => p[1]!);
    const [minX, maxX, minY, maxY] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
    const shape = new THREE.Shape(bed.area.map(([x, y]) => new THREE.Vector2(x, y)));
    // PartPlate::icon_scale_factor()
    const factor = Math.min(
      (maxY - minY) / 200,
      ((maxX - minX) * PLATE_GAP) / (ICON_SIZE + 2 * ICON_GAP_LEFT),
    );

    for (const plate of plates) {
      const selected = plate.index === current;
      const [ox, oy] = plate.offset as [number, number];
      const group = new THREE.Group();
      group.position.set(ox, oy, 0);

      const surface = new THREE.Mesh(
        new THREE.ShapeGeometry(shape),
        new THREE.MeshBasicMaterial({
          color: selected ? colors.plate : colors.otherPlate,
          polygonOffset: true,
          polygonOffsetFactor: 1,
          polygonOffsetUnits: 1,
        }),
      );
      surface.userData.ownGeometry = true;
      surface.position.z = -0.02;
      group.add(surface);

      const points: number[] = [];
      for (let x = Math.ceil(minX / 10) * 10; x <= maxX; x += 10) points.push(x, minY, 0, x, maxY, 0);
      for (let y = Math.ceil(minY / 10) * 10; y <= maxY; y += 10) points.push(minX, y, 0, maxX, y, 0);
      const grid = new THREE.BufferGeometry();
      grid.setAttribute('position', new THREE.Float32BufferAttribute(points, 3));
      const lines = new THREE.LineSegments(
        grid,
        new THREE.LineBasicMaterial({ color: selected ? colors.grid : colors.otherGrid }),
      );
      lines.userData.ownGeometry = true;
      group.add(lines);

      // PartPlate::calc_vertex_for_number(): "01" beside the front right corner
      const size = ICON_SIZE * factor;
      const inset = TEXT_OFFSET_X2 * factor;
      const number = String(plate.index + 1).padStart(2, '0');
      group.add(
        bedText(
          number,
          maxX + ICON_GAP_LEFT * factor + inset,
          minY + TEXT_OFFSET_Y * factor,
          size - 2 * TEXT_OFFSET_Y * factor,
          size - 2 * inset,
        ),
      );
      // PartPlate::generate_plate_name_texture(): the name along the back left edge
      if (selected) group.add(bedText(name, minX, maxY + TEXT_OFFSET_Y * factor, NAME_SIZE * factor));
      const outline = new THREE.LineLoop(
        new THREE.BufferGeometry().setFromPoints(bed.area.map(([x, y]) => new THREE.Vector3(x, y, 0.01))),
        new THREE.LineBasicMaterial({ color: colors.outline }),
      );
      outline.userData.ownGeometry = true;
      group.add(outline);
      this.plates.add(group);
    }

    // Frame the plates the first time, and again when they change size or number.
    const key = `${minX},${maxX},${minY},${maxY},${plates.length}`;
    if (key !== this.fitted) {
      this.fitted = key;
      const box = new THREE.Box3();
      for (const plate of plates) {
        const [ox, oy] = plate.offset as [number, number];
        // with room for the plate's number at its right and its name behind it, on both sides so
        // that the plate stays in the middle
        const mx = (ICON_GAP_LEFT + ICON_SIZE) * factor;
        const my = NAME_SIZE * factor;
        box.expandByPoint(new THREE.Vector3(minX + ox - mx, minY + oy - my, 0));
        box.expandByPoint(new THREE.Vector3(maxX + ox + mx, maxY + oy + my, 0));
      }
      this.frameBox(box);
    }
    this.render();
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
    objects.forEach((object, index) => {
      for (const instance of object.instances) {
        const group = new THREE.Group();
        group.matrixAutoUpdate = false;
        group.matrix.copy(matrix(instance.transform));
        group.userData.object = index;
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
              if (selected.has(index)) mesh.layers.enable(SELECTED_LAYER);
              group.add(mesh);
              this.render();
            },
            (error: unknown) => console.error(`mesh ${volume.mesh}:`, error),
          );
        }
        this.objects.add(group);
      }
    });
    this.render();
  }

  /** The canvas as a PNG data URL, for tests and thumbnails. */
  snapshot(): string {
    this.draw();
    return this.renderer.domElement.toDataURL('image/png');
  }

  private frameBox(box: THREE.Box3) {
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
  }

  private layout() {
    const { clientWidth: w, clientHeight: h } = this.host;
    if (w === 0 || h === 0) return;
    this.renderer.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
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
    this.renderer.render(this.scene, this.camera);
    if (this.selected) this.outline.render(this.renderer, this.scene, this.camera);
  }

  private pick(e: {
    clientX: number;
    clientY: number;
    ctrlKey: boolean;
    shiftKey: boolean;
    metaKey: boolean;
  }): Pick {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const pointer = new THREE.Vector2(
      ((e.clientX - rect.left) / rect.width) * 2 - 1,
      -((e.clientY - rect.top) / rect.height) * 2 + 1,
    );
    const raycaster = new THREE.Raycaster();
    raycaster.setFromCamera(pointer, this.camera);
    this.objects.updateMatrixWorld(true);
    const hit = raycaster.intersectObjects(this.objects.children, true)[0];
    return {
      object: hit ? (hit.object.userData.object as number) : undefined,
      additive: e.ctrlKey || e.shiftKey || e.metaKey,
    };
  }

  private readonly cancelLongPress = () => {
    clearTimeout(this.longPress);
    this.longPress = 0;
  };

  private readonly pointerDown = (e: PointerEvent) => {
    this.cancelLongPress();
    this.down =
      e.button === 0 || e.button === 2 ? { x: e.clientX, y: e.clientY, button: e.button } : undefined;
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
    if (e.button === 2) this.onContextMenu(this.pick(e), e.clientX, e.clientY);
    else this.onPick(this.pick(e));
  };
}
