import { prepareMesh } from './meshData';

self.onmessage = ({ data }: { data: ArrayBuffer }) => {
  const result = prepareMesh(data);
  self.postMessage(result, { transfer: [...new Set([result.positions.buffer, result.indices.buffer])] });
};
