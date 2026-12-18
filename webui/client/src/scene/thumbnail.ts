import * as THREE from 'three';
import type { Project } from '../api/projects';
import { geometry } from './geometry';

// Use the desktop framebuffer convention (transparent, bottom-up RGBA). No plate,
// selection, editing overlays or camera state from the interactive scene.
export async function uploadThumbnail(project: Project, plate: number, colors: readonly string[]) {
  const meshes = new AbortController();
  const scene = new THREE.Scene();
  const materials: THREE.Material[] = [];
  let renderer: THREE.WebGLRenderer | undefined;
  try {
    for (const object of project.objects) {
      for (const instance of object.instances) {
        if (instance.plate !== plate || !instance.printable) continue;
        for (const volume of object.volumes) {
          if (volume.type !== 'part') continue;
          const material = new THREE.MeshPhongMaterial({
            color: colors[volume.extruder - 1] || colors[0] || '#f2754e',
            flatShading: true,
          });
          materials.push(material);
          const mesh = new THREE.Mesh(
            await geometry(volume.display_mesh ?? volume.mesh, meshes.signal),
            material,
          );
          mesh.matrixAutoUpdate = false;
          mesh.matrix.fromArray(instance.transform).multiply(new THREE.Matrix4().fromArray(volume.transform));
          mesh.matrixWorldNeedsUpdate = true;
          scene.add(mesh);
        }
      }
    }
    if (!scene.children.length) return;
    const box = new THREE.Box3().setFromObject(scene);
    const center = box.getCenter(new THREE.Vector3());
    const half = Math.max(1, box.getSize(new THREE.Vector3()).length() * 0.55);
    const camera = new THREE.OrthographicCamera(-half, half, half, -half, 0.01, half * 8);
    camera.up.set(0, 0, 1);
    camera.position.set(1, -2, 2).multiplyScalar(half).add(center);
    camera.lookAt(center);
    const light = new THREE.DirectionalLight(0xffffff, 2);
    light.position.set(-1, -2, 3);
    scene.add(light, new THREE.AmbientLight(0xffffff, 1.4));
    renderer = new THREE.WebGLRenderer({ alpha: true, antialias: true, premultipliedAlpha: false });
    renderer.setSize(512, 512, false);
    renderer.render(scene, camera);
    const gl = renderer.getContext();
    const pixels = new Uint8Array(512 * 512 * 4);
    gl.readPixels(0, 0, 512, 512, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
    if (gl.isContextLost() || !pixels.some((value, i) => i % 4 === 3 && value > 0)) return;
    const url = `${import.meta.env.BASE_URL}api/v1/projects/${encodeURIComponent(project.id)}/plates/${plate + 1}/thumbnail/${project.revision}`;
    const response = await fetch(url, {
      method: 'PUT',
      body: pixels,
      headers: { 'Content-Type': 'application/octet-stream' },
    });
    if (!response.ok) throw new Error('Thumbnail HTTP ' + response.status);
  } catch (error) {
    // The headless server can slice and export without a browser image.
    console.warn('Plate thumbnail unavailable', error);
  } finally {
    meshes.abort();
    for (const material of materials) material.dispose();
    renderer?.dispose();
    renderer?.forceContextLoss();
  }
}
