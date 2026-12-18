import { useEffect, useState } from 'react';
import type { SliceResult } from './projects';

// OVGC v1. The viewer also needs space for its decoded vertices and GPU buffers.
export const MAX_PREVIEW_BYTES = 192 * 1024 * 1024;
const MAX_CHUNK_BYTES = 2 * 1024 * 1024;
const VERTEX_BYTES = 76;

function layout(bytes: Uint8Array, total: number) {
  const header = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u32 = (offset: number) => header.getUint32(offset, true);
  if (bytes.length < 32 || u32(0) !== 0x4347564f || u32(4) !== 1 || u32(28) !== 2)
    throw new Error('Unsupported toolpath header.');
  const start = 32 + 4 * (u32(16) + u32(20) + Math.ceil(u32(24) / 4));
  if (start > bytes.length || start + VERTEX_BYTES * u32(12) !== total)
    throw new Error('Invalid toolpath size.');
  return start;
}

/** A temporary standalone OVGC file. Leave the last, possibly incomplete layer out. */
export function completeLayers(bytes: Uint8Array, total: number) {
  const start = layout(bytes, total);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let count = Math.floor((bytes.length - start) / VERTEX_BYTES);
  const layer = (i: number) => view.getUint32(start + i * VERTEX_BYTES + 68, true);
  if (count < 2) return;
  const last = layer(count - 1);
  while (count && layer(count - 1) === last) count--;
  if (count < 2) return;
  const partial = bytes.slice(0, start + count * VERTEX_BYTES);
  new DataView(partial.buffer).setUint32(12, count, true);
  return partial;
}

async function readInto(url: string, target: Uint8Array, signal: AbortSignal) {
  const response = await fetch(url, { signal });
  if (!response.ok || !response.body)
    throw new Error(
      response.status === 409
        ? 'Slice replaced while loading the preview.'
        : 'Cannot download toolpaths (HTTP ' + response.status + ').',
    );
  const reader = response.body.getReader();
  let offset = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (offset + value.length > target.length) throw new Error('Oversized toolpath chunk.');
      target.set(value, offset);
      offset += value.length;
    }
    if (offset !== target.length) throw new Error('Incomplete toolpath chunk.');
  } finally {
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}

type Progress = {
  bytes?: Uint8Array;
  percent: number;
  limited?: boolean;
  complete?: boolean;
  error?: string;
};

export async function downloadToolpaths(
  url: string,
  total: number,
  token: string | undefined,
  ends: number[] | undefined,
  signal: AbortSignal,
  show: (progress: Progress) => void,
  limit = MAX_PREVIEW_BYTES,
  compress = false,
) {
  if (!Number.isSafeInteger(total) || total < 32) throw new Error('Invalid toolpath size.');
  const chunks = ends ?? [total];
  if (
    chunks.at(-1) !== total ||
    (ends && !token) ||
    chunks.some((end, i) => {
      const length = end - (chunks[i - 1] ?? 0);
      return !Number.isSafeInteger(end) || length <= 0 || length > (ends ? MAX_CHUNK_BYTES : limit);
    })
  )
    throw new Error('Invalid or oversized preview chunk list.');
  // Preview may already have the slice metadata on mount. Let a same-turn
  // effect cleanup (including StrictMode remounts) cancel before allocating
  // the preview buffer or sending the first request.
  await Promise.resolve();
  signal.throwIfAborted();
  const buffer = new Uint8Array(Math.min(total, limit));
  let offset = 0,
    threshold = 0;
  let partial: Uint8Array | undefined;
  for (const [index, end] of chunks.entries()) {
    signal.throwIfAborted();
    if (end > limit) {
      const bytes = completeLayers(buffer.subarray(0, offset), total);
      if (!bytes) throw new Error('No complete layer fits the preview memory limit.');
      show({ bytes, percent: Math.floor((100 * offset) / total), limited: true });
      return;
    }
    const part = ends
      ? url + '/' + encodeURIComponent(token!) + '/' + index + (compress ? '?deflate=1' : '')
      : url;
    await readInto(part, buffer.subarray(offset, end), signal);
    signal.throwIfAborted();
    offset = end;
    if (!index) layout(buffer.subarray(0, end), total);
    if (end === total) {
      show({ bytes: buffer, percent: 100, complete: true });
      return;
    }
    // Only reload libvgcode at geometric intervals, never once per network packet.
    if (end >= threshold && end <= 32 * 1024 * 1024) {
      partial = completeLayers(buffer.subarray(0, end), total) ?? partial;
      threshold = end * 2;
    }
    show({ bytes: partial, percent: Math.floor((100 * end) / total) });
  }
}

export type PreviewSection = 'overview' | 'full' | number;

async function downloadSection(url: string, size: number, signal: AbortSignal, show: (p: Progress) => void) {
  if (!Number.isSafeInteger(size) || size < 32 || size > 6 * 1024 * 1024)
    throw new Error('Invalid preview section size.');
  await Promise.resolve();
  signal.throwIfAborted();
  const bytes = new Uint8Array(size);
  await readInto(url, bytes, signal);
  layout(bytes, size);
  show({ bytes, percent: 100, complete: true });
}

export function useToolpaths(
  id: string | undefined,
  plate: number,
  result: SliceResult | undefined,
  section: PreviewSection = 'full',
  recover?: () => void,
): Progress | undefined {
  const token = result?.slice_id;
  const total = result?.toolpaths_size;
  const ends = result?.toolpath_ends;
  const size =
    typeof section === 'number' ? result?.preview_pages?.[section]?.size : result?.preview_overview_size;
  const url =
    import.meta.env.BASE_URL +
    'api/v1/projects/' +
    encodeURIComponent(id ?? '') +
    '/plates/' +
    (plate + 1) +
    '/';
  const key =
    id && result?.state === 'done'
      ? JSON.stringify([url, token, section, size, total, result.revision, result.print_time])
      : undefined;
  const [state, setState] = useState<Progress & { key: string }>();
  if (state && state.key !== key) setState(undefined);
  useEffect(() => {
    if (!key) return;
    const controller = new AbortController();
    const show = (next: Progress) => {
      if (!controller.signal.aborted) setState({ ...next, key });
    };
    const task =
      section === 'full'
        ? downloadToolpaths(
            url + 'toolpaths',
            total ?? 0,
            token,
            ends,
            controller.signal,
            show,
            MAX_PREVIEW_BYTES,
            !!size,
          )
        : downloadSection(
            url + 'preview/' + encodeURIComponent(token!) + '/' + section + '?deflate=1',
            size ?? 0,
            controller.signal,
            show,
          );
    void task.catch((e: unknown) => {
      if (controller.signal.aborted) return;
      const error = e instanceof Error ? e.message : String(e);
      show({ percent: 0, error });
      if (/memory|allocation|array buffer/i.test(error)) recover?.();
    });
    return () => controller.abort();
  }, [key, url, total, token, ends, section, size, recover]);
  return key ? (state?.key === key ? state : { percent: 0 }) : undefined;
}
