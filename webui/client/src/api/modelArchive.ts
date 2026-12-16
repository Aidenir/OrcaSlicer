import { Unzip, UnzipInflate } from 'fflate';
import { MODEL_FILES } from '../prepare/addVolumeMenu';

const supported = new Set(MODEL_FILES.split(','));
const limit = 256 * 1024 * 1024;

// Stream bounded chunks and count inflated bytes even for ZIPs without size metadata.
export async function modelArchive(file: File) {
  if (file.size > limit) throw new Error('Model archive exceeds 256 MB.');
  const files: File[] = [];
  let total = 0,
    entries = 0,
    pending = 0;
  const zip = new Unzip((entry) => {
    if (++entries > 1024) throw new Error('Too many ZIP entries.');
    const parts = entry.name.replaceAll('\\', '/').split('/');
    const name = parts.at(-1);
    if (
      !name ||
      parts.some((part) => part.startsWith('.') || part === '__MACOSX') ||
      !supported.has(name.slice(name.lastIndexOf('.')).toLowerCase())
    )
      return;
    if ((entry.originalSize ?? 0) > limit - total || files.length >= 100)
      throw new Error('Import at most 100 models and 256 MB per archive.');
    pending++;
    const chunks: BlobPart[] = [];
    entry.ondata = (error, data, final) => {
      if (error) throw error;
      if ((total += data.length) > limit) throw new Error('Extracted models exceed 256 MB.');
      chunks.push(new Uint8Array(data));
      if (final) {
        files.push(new File(chunks, name));
        pending--;
      }
    };
    entry.start();
  });
  zip.register(UnzipInflate);
  const bytes = new Uint8Array(await file.arrayBuffer());
  for (let offset = 0; offset < bytes.length; offset += 16384)
    zip.push(bytes.subarray(offset, offset + 16384), offset + 16384 >= bytes.length);
  if (pending || !files.length) throw new Error('No complete supported models in this archive.');
  return files;
}
