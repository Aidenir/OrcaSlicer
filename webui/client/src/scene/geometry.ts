import * as THREE from 'three';
import { prepareMesh } from './meshData';

type Entry = {
  loading: Promise<THREE.BufferGeometry>;
  value?: THREE.BufferGeometry;
  size: number;
  users: Set<AbortSignal>;
};
const geometries = new Map<string, Entry>();
let bytes = 0;

function trim() {
  for (const [key, entry] of geometries) {
    if (bytes <= 96 * 1024 * 1024 && geometries.size <= 128) break;
    if (entry.users.size || !entry.value) continue;
    entry.value.dispose();
    bytes -= entry.size;
    geometries.delete(key);
  }
}

async function unpack(buffer: ArrayBuffer) {
  if (buffer.byteLength < 2 * 1024 * 1024 || typeof Worker === 'undefined') return prepareMesh(buffer);
  const worker = new Worker(new URL('./meshWorker.ts', import.meta.url), { type: 'module' });
  try {
    return await new Promise<ReturnType<typeof prepareMesh>>((resolve, reject) => {
      worker.onmessage = (e) => resolve(e.data);
      worker.onerror = (e) => reject(new Error(e.message));
      worker.postMessage(buffer, [buffer]);
    });
  } finally {
    worker.terminate();
  }
}

// Bound simultaneous response buffers and workers during multi-object imports.
let active = 0;
const waiting: Array<() => void> = [];
async function load(hash: string) {
  if (active >= 3) await new Promise<void>((resolve) => waiting.push(resolve));
  else ++active;
  try {
    return await loadMesh(hash);
  } finally {
    const next = waiting.shift();
    if (next) next();
    else --active;
  }
}

async function loadMesh(hash: string) {
  const response = await fetch(import.meta.env.BASE_URL + 'api/v1/blobs/' + hash);
  if (!response.ok) throw new Error('HTTP ' + response.status);
  return meshGeometry(await response.arrayBuffer());
}

export async function meshGeometry(buffer: ArrayBuffer) {
  const mesh = await unpack(buffer);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(mesh.positions, 3));
  g.setIndex(new THREE.BufferAttribute(mesh.indices, 1));
  g.boundingBox = new THREE.Box3(
    new THREE.Vector3().fromArray(mesh.min),
    new THREE.Vector3().fromArray(mesh.max),
  );
  g.boundingSphere = g.boundingBox.getBoundingSphere(new THREE.Sphere());
  return g;
}

// Retain each blob once per scene generation. Active meshes may exceed the
// budget. Trim the least recently used idle meshes when a scene releases them.
export function geometry(hash: string, signal: AbortSignal): Promise<THREE.BufferGeometry> {
  let entry = geometries.get(hash);
  if (!entry) {
    const fresh: Entry = { loading: load(hash), size: 0, users: new Set() };
    fresh.loading.then(
      (g) => {
        fresh.value = g;
        fresh.size = g.getAttribute('position').array.byteLength + g.index!.array.byteLength;
        bytes += fresh.size;
        trim();
      },
      () => geometries.delete(hash),
    );
    entry = fresh;
  }
  geometries.delete(hash);
  geometries.set(hash, entry);
  if (!signal.aborted && !entry.users.has(signal)) {
    const users = entry.users;
    users.add(signal);
    signal.addEventListener(
      'abort',
      () => {
        users.delete(signal);
        queueMicrotask(trim);
      },
      { once: true },
    );
  }
  return entry.loading;
}
