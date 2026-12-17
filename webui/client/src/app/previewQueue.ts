import * as THREE from 'three';
import { modelData, type ModelFile, type Source } from '../api/modelLinks';
import { meshGeometry } from '../scene/geometry';

// One renderer and one mesh at a time, even for an archive with a hundred files.
export class PreviewQueue {
  private renderer?: THREE.WebGLRenderer;
  private tail = Promise.resolve();
  private cache = new Map<string, File>();

  private source: Pick<Source, 'site' | 'id'>;
  private session?: string;

  constructor(source: Pick<Source, 'site' | 'id'>, session?: string) {
    this.source = source;
    this.session = session;
  }

  dispose() {
    this.renderer?.dispose();
    this.renderer?.forceContextLoss();
    this.renderer = undefined;
    this.cache.clear();
  }

  cached(file: ModelFile) {
    return file.local ?? this.cache.get(file.id);
  }

  load(file: ModelFile, signal: AbortSignal) {
    const job = this.tail.then(async () => {
      signal.throwIfAborted();
      const data = this.cached(file) ?? (await modelData(this.source, file, this.session, signal));
      signal.throwIfAborted();
      // Reuse a provider download when importing, within the import memory budget.
      if (!file.local && !this.cache.has(file.id)) {
        let total = data.size;
        for (const item of this.cache.values()) total += item.size;
        for (const [id, item] of this.cache) {
          if (total <= 256 * 1024 * 1024) break;
          total -= item.size;
          this.cache.delete(id);
        }
        this.cache.set(file.id, new File([data], file.name));
      }
      const format = file.name.split('.').pop()!.toLowerCase();
      const response = await fetch(import.meta.env.BASE_URL + 'api/v1/model-preview/' + format, {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: data,
        signal,
      });
      if (!response.ok) throw new Error('Preview HTTP ' + response.status);
      const geometry = await meshGeometry(await response.arrayBuffer());
      const material = new THREE.MeshStandardMaterial({
        color: 0x3c9bcb,
        flatShading: true,
        side: THREE.DoubleSide,
      });
      try {
        signal.throwIfAborted();
        const scene = new THREE.Scene();
        const mesh = new THREE.Mesh(geometry, material);
        const sphere = geometry.boundingSphere!;
        mesh.position.copy(sphere.center).negate();
        const r = sphere.radius;
        if (!(r > 0)) throw new Error('Empty model');
        const camera = new THREE.OrthographicCamera(-r, r, r, -r, r * 0.01, r * 8);
        camera.up.set(0, 0, 1);
        camera.position.set(1, -2, 1.5).multiplyScalar(r);
        camera.lookAt(0, 0, 0);
        const light = new THREE.DirectionalLight(0xffffff, 3);
        light.position.set(-1, -2, 3);
        scene.add(mesh, light, new THREE.AmbientLight(0xffffff, 1.2));
        const renderer = (this.renderer ??= new THREE.WebGLRenderer({ alpha: true, antialias: true }));
        renderer.setSize(448, 448, false);
        renderer.render(scene, camera);
        if (renderer.getContext().isContextLost()) throw new Error('WebGL unavailable');
        return renderer.domElement.toDataURL();
      } finally {
        geometry.dispose();
        material.dispose();
      }
    });
    this.tail = job.then(
      () => {},
      () => {},
    );
    return job;
  }
}
