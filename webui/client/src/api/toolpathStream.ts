import { useEffect, useState } from 'react';
import type { SliceResult } from './projects';

// OVGC v1. The viewer also needs space for its decoded vertices and GPU buffers: about four times the
// file in the browser, and WebAssembly memory ends at 4 GiB.
export const MAX_PREVIEW_BYTES = 192 * 1024 * 1024;
export const MID_PREVIEW_BYTES = 256 * 1024 * 1024;
export const MAX_DESKTOP_PREVIEW_BYTES = 512 * 1024 * 1024;
const OVERVIEW_ABOVE_BYTES = 12 * 1024 * 1024;

/**
 * How much of a slice this device loads at once. Phones and tablets (a finger is the primary pointer)
 * and browsers that report under 4 GB of memory keep the cautious limits: an overview above 12 MiB
 * and no full detail above 192 MiB. Other devices start in full detail: up to 512 MiB when the browser
 * reports 8 GB (its largest value), up to 256 MiB when it reports less or nothing (Firefox, Safari).
 * The window's size does not matter: a narrow panel on a desktop monitor has the same memory as a
 * wide one.
 */
export function previewLimits(touch: boolean, memoryGB?: number) {
  if (touch || (memoryGB !== undefined && memoryGB < 4))
    return { maxBytes: MAX_PREVIEW_BYTES, overviewAbove: OVERVIEW_ABOVE_BYTES };
  return {
    maxBytes: memoryGB !== undefined && memoryGB >= 8 ? MAX_DESKTOP_PREVIEW_BYTES : MID_PREVIEW_BYTES,
    overviewAbove: Infinity,
  };
}

export function devicePreviewLimits() {
  const memory = (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
  return previewLimits(matchMedia('(pointer: coarse)').matches, memory);
}

// A slice above the cautious limit that was being loaded in full detail when the tab died, or whose full
// detail the viewer could not hold. The tab cannot catch its own kill, so the next visit to that slice
// starts in the overview instead. Leaving the page ends an attempt but does not clear a failure.
const FULL_ATTEMPT_KEY = 'orca-full-detail-attempt';
const FULL_FAILED_KEY = 'orca-full-detail-failed';
const storage = {
  set: (key: string, token: string) => {
    try {
      sessionStorage.setItem(key, token);
    } catch {
      // Storage may be unavailable; the guard then does nothing.
    }
  },
  get: (key: string) => {
    try {
      return sessionStorage.getItem(key);
    } catch {
      return null;
    }
  },
  clear: (key: string) => {
    try {
      sessionStorage.removeItem(key);
    } catch {
      // See set.
    }
  },
};
export const fullAttempt = {
  started: (token: string | undefined) => token && storage.set(FULL_ATTEMPT_KEY, token),
  finished: () => storage.clear(FULL_ATTEMPT_KEY),
  failed: (token: string | undefined) => token && storage.set(FULL_FAILED_KEY, token),
  // A full-detail load that works ends that slice's failure, and no other slice's.
  loaded: (token: string | undefined) => {
    if (storage.get(FULL_FAILED_KEY) === token) storage.clear(FULL_FAILED_KEY);
  },
  interrupted: (token: string | undefined) =>
    !!token && (storage.get(FULL_ATTEMPT_KEY) === token || storage.get(FULL_FAILED_KEY) === token),
};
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

function checkResponse(response: Response) {
  if (!response.ok)
    throw new Error(
      response.status === 409
        ? 'Slice replaced while loading the preview.'
        : 'Cannot download toolpaths (HTTP ' + response.status + ').',
    );
}

async function readInto(url: string, target: Uint8Array, signal: AbortSignal) {
  const response = await fetch(url, { signal });
  checkResponse(response);
  if (!response.body) throw new Error('Cannot download toolpaths (no body).');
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

// Spans requested at once, and chunks in the longest span. Behind a reverse proxy or
// an ingress a request costs a fixed delay whatever its size, so the count of requests is what costs.
const PARALLEL_SPANS = 4;
const MAX_SPAN_CHUNKS = 16;

// Undoes the server's `pack=1`: a zlib stream of the byte planes of the whole vertices, then the rest.
export async function unpackChunk(body: Uint8Array, target: Uint8Array) {
  const planes = new Uint8Array(
    await new Response(
      new Blob([body as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new DecompressionStream('deflate')),
    ).arrayBuffer(),
  );
  if (planes.length !== target.length) throw new Error('Corrupt toolpath chunk.');
  const rows = Math.floor(target.length / VERTEX_BYTES);
  for (let c = 0; c < VERTEX_BYTES; c++) {
    const plane = c * rows;
    for (let r = 0, at = c; r < rows; r++, at += VERTEX_BYTES) target[at] = planes[plane + r]!;
  }
  target.set(planes.subarray(rows * VERTEX_BYTES), rows * VERTEX_BYTES);
}

async function readPacked(url: string, target: Uint8Array, signal: AbortSignal) {
  const response = await fetch(url, { signal });
  checkResponse(response);
  const body = new Uint8Array(await response.arrayBuffer());
  // A body as long as the chunk is the chunk itself: the server did not pack it (it was not smaller).
  // Anything longer is wrong, anything shorter is packed. The client is served by the same server, so one
  // that ignores `pack` or `count` is not expected.
  if (body.length === target.length) target.set(body);
  else if (body.length > target.length) throw new Error('Oversized toolpath chunk.');
  else await unpackChunk(body, target).catch(() => Promise.reject(new Error('Incomplete toolpath chunk.')));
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
  // Chunks are asked for in spans, a few spans ahead, and shown in order. The first spans are short so the
  // first picture comes quickly; later ones are long because each request costs a round trip. A failure or
  // an abort stops the rest.
  // Packed chunks need DecompressionStream; older browsers ask for one chunk at a time, compressed for HTTP.
  const packed = !!ends && typeof DecompressionStream !== 'undefined';
  const spans: { first: number; count: number; begin: number; end: number }[] = [];
  for (let i = 0; i < chunks.length;) {
    let count = 1;
    if (packed) {
      const want = Math.min(MAX_SPAN_CHUNKS, 2 ** spans.length);
      while (count < want && i + count < chunks.length && chunks[i + count]! <= limit) count++;
    }
    spans.push({ first: i, count, begin: chunks[i - 1] ?? 0, end: chunks[i + count - 1]! });
    i += count;
  }
  const inner = new AbortController();
  const stop = () => inner.abort();
  signal.addEventListener('abort', stop);
  const jobs = new Map<number, Promise<void>>();
  let failure: unknown;
  const fetchAhead = (from: number) => {
    for (let i = from; i < Math.min(spans.length, from + PARALLEL_SPANS); i++) {
      const span = spans[i]!;
      if (jobs.has(i) || span.end > limit) continue;
      const part = buffer.subarray(span.begin, span.end);
      const chunk = url + '/' + encodeURIComponent(token!) + '/' + span.first;
      const job = packed
        ? readPacked(chunk + '?pack=1' + (span.count > 1 ? '&count=' + span.count : ''), part, inner.signal)
        : readInto(ends ? chunk + '?deflate=1' : url, part, inner.signal);
      job.catch((error: unknown) => {
        failure ??= error;
        inner.abort();
      });
      jobs.set(i, job);
    }
  };
  try {
    for (const [index, { end }] of spans.entries()) {
      signal.throwIfAborted();
      if (end > limit) {
        const bytes = completeLayers(buffer.subarray(0, offset), total);
        if (!bytes) throw new Error('No complete layer fits the preview memory limit.');
        show({ bytes, percent: Math.floor((100 * offset) / total), limited: true });
        return;
      }
      fetchAhead(index);
      await jobs.get(index);
      jobs.delete(index);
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
  } catch (error) {
    stop();
    throw failure ?? error;
  } finally {
    signal.removeEventListener('abort', stop);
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
  limit = MAX_PREVIEW_BYTES,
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
        ? downloadToolpaths(url + 'toolpaths', total ?? 0, token, ends, controller.signal, show, limit)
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
  }, [key, url, total, token, ends, section, size, recover, limit]);
  return key ? (state?.key === key ? state : { percent: 0 }) : undefined;
}
