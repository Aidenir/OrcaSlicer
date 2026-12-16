import { decodeMesh } from '../prepare/meshBlob';

export function prepareMesh(buffer: ArrayBuffer) {
  const { positions, indices } = decodeMesh(buffer);
  const min = [Infinity, Infinity, Infinity],
    max = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < positions.length; i += 3) {
    for (let j = 0; j < 3; j++) {
      const v = positions[i + j]!;
      if (!Number.isFinite(v)) throw new Error('Invalid mesh coordinates');
      if (v < min[j]!) min[j] = v;
      if (v > max[j]!) max[j] = v;
    }
  }
  // WebGL reserves 0xffff for primitive restart.
  const compact = positions.length / 3 <= 65535;
  return {
    positions: compact ? positions.slice() : positions,
    indices: compact ? new Uint16Array(indices) : indices,
    min,
    max,
  };
}
