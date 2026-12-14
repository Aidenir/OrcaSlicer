/** A volume's mesh as the server sends it (webui/protocol/binary.md, "Meshes"). */
export interface MeshData {
  /** x, y, z of each vertex, in millimetres. */
  positions: Float32Array;
  /** Three vertex indices per triangle. */
  indices: Uint32Array;
}

/** Reads the mesh wire format; throws on anything else. */
export function decodeMesh(buffer: ArrayBuffer): MeshData {
  const view = new DataView(buffer);
  const magic = String.fromCharCode(...new Uint8Array(buffer, 0, Math.min(4, buffer.byteLength)));
  if (buffer.byteLength < 16 || magic !== 'OMSH') throw new Error('Not a mesh');
  const version = view.getUint32(4, true);
  if (version !== 1) throw new Error(`Unknown mesh format version ${version}`);
  const vertices = view.getUint32(8, true);
  const triangles = view.getUint32(12, true);
  const size = 16 + vertices * 12 + triangles * 12;
  if (buffer.byteLength !== size) throw new Error(`A mesh of ${buffer.byteLength} bytes, expected ${size}`);
  // Both arrays start at multiples of 4, so they view the buffer as it is; copies keep the parts apart.
  const positions = new Float32Array(buffer.slice(16, 16 + vertices * 12));
  const indices = new Uint32Array(buffer.slice(16 + vertices * 12));
  for (const index of indices)
    if (index >= vertices) throw new Error('A triangle names a vertex the mesh lacks');
  return { positions, indices };
}

/** Writes the mesh wire format, for tests and mock servers. */
export function encodeMesh({ positions, indices }: MeshData): ArrayBuffer {
  const buffer = new ArrayBuffer(16 + positions.byteLength + indices.byteLength);
  const view = new DataView(buffer);
  [79, 77, 83, 72].forEach((c, i) => view.setUint8(i, c));
  view.setUint32(4, 1, true);
  view.setUint32(8, positions.length / 3, true);
  view.setUint32(12, indices.length / 3, true);
  positions.forEach((v, i) => view.setFloat32(16 + i * 4, v, true));
  indices.forEach((v, i) => view.setUint32(16 + positions.byteLength + i * 4, v, true));
  return buffer;
}
