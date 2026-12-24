import { afterEach, expect, it, vi } from 'vitest';
import {
  downloadToolpaths,
  unpackChunk,
  completeLayers,
  previewLimits,
  MAX_PREVIEW_BYTES,
  MAX_DESKTOP_PREVIEW_BYTES,
  MID_PREVIEW_BYTES,
  fullAttempt,
} from './toolpathStream';

function fixture() {
  const bytes = new Uint8Array(40 + 76 * 6);
  const view = new DataView(bytes.buffer);
  [0x4347564f, 1, 0, 6, 1, 0, 3, 2].forEach((value, i) => view.setUint32(4 * i, value, true));
  for (let i = 0; i < 6; i++) view.setUint32(40 + i * 76 + 68, Math.floor(i / 2), true);
  return bytes;
}
afterEach(() => vi.unstubAllGlobals());
it('keeps only whole layers and leaves the download unmodified', () => {
  const bytes = fixture();
  const preview = completeLayers(bytes.subarray(0, 40 + 76 * 4 + 10), bytes.length)!;
  expect(preview.length).toBe(40 + 76 * 2);
  expect(preview[12]).toBe(2);
  expect(bytes[12]).toBe(6);
  expect(completeLayers(bytes.subarray(0, 40 + 76 * 2), bytes.length)).toBeUndefined();
});
it('does not request the next block when it exceeds the budget', async () => {
  const data = fixture();
  const end = 40 + 76 * 4;
  const fetch = vi.fn(async () => new Response(data.slice(0, end)));
  vi.stubGlobal('fetch', fetch);
  const show = vi.fn();
  await downloadToolpaths(
    '/preview',
    data.length,
    'abc',
    [end, data.length],
    new AbortController().signal,
    show,
    end,
  );
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(show).toHaveBeenLastCalledWith(
    expect.objectContaining({ limited: true, bytes: completeLayers(data.subarray(0, end), data.length) }),
  );
});
it('rejects invalid boundaries, missing bytes and extra bytes', async () => {
  const bytes = fixture();
  const load = (ends: number[]) =>
    downloadToolpaths('/preview', bytes.length, 'abc', ends, new AbortController().signal, vi.fn());
  await expect(load([50, 10, bytes.length])).rejects.toThrow('chunk list');
  vi.stubGlobal('fetch', async () => new Response(bytes.slice(0, -1)));
  await expect(load([bytes.length])).rejects.toThrow('Incomplete');
  vi.stubGlobal('fetch', async () => new Response(bytes.slice()));
  await expect(load([32, bytes.length])).rejects.toThrow('Oversized');
});
it('abandons superseded transfers before publishing another frame', async () => {
  const controller = new AbortController();
  const bytes = fixture();
  const show = vi.fn();
  vi.stubGlobal('fetch', async () => {
    controller.abort();
    return new Response(bytes.slice());
  });
  await expect(
    downloadToolpaths('/preview', bytes.length, 'abc', [bytes.length], controller.signal, show),
  ).rejects.toThrow();
  expect(show).not.toHaveBeenCalled();
});

it('skips the download when the view is discarded in the same turn', async () => {
  const controller = new AbortController();
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  const task = downloadToolpaths(
    '/preview',
    fixture().length,
    undefined,
    undefined,
    controller.signal,
    vi.fn(),
  );
  controller.abort();
  await expect(task).rejects.toMatchObject({ name: 'AbortError' });
  expect(fetch).not.toHaveBeenCalled();
});

it('keeps the cautious preview limits on touch devices and small-memory browsers', () => {
  const cautious = { maxBytes: MAX_PREVIEW_BYTES, overviewAbove: 12 * 1024 * 1024 };
  expect(previewLimits(true, 8)).toEqual(cautious);
  expect(previewLimits(false, 2)).toEqual(cautious);
});
it('opens large previews in full detail on other devices, whatever the window size', () => {
  expect(previewLimits(false, 8)).toEqual({ maxBytes: MAX_DESKTOP_PREVIEW_BYTES, overviewAbove: Infinity });
  expect(MAX_DESKTOP_PREVIEW_BYTES).toBeGreaterThan(402 * 1024 * 1024);
});
it('allows less when the browser reports 4 GB or does not report its memory', () => {
  const middle = { maxBytes: MID_PREVIEW_BYTES, overviewAbove: Infinity };
  expect(previewLimits(false, 4)).toEqual(middle);
  expect(previewLimits(false, undefined)).toEqual(middle);
});
it('remembers a full-detail load that did not finish, for that slice only', () => {
  const store = new Map<string, string>();
  vi.stubGlobal('sessionStorage', {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
  });
  fullAttempt.finished();
  expect(fullAttempt.interrupted('a')).toBe(false);
  fullAttempt.started('a');
  expect(fullAttempt.interrupted('a')).toBe(true);
  expect(fullAttempt.interrupted('b')).toBe(false);
  fullAttempt.finished();
  expect(fullAttempt.interrupted('a')).toBe(false); // A failure the page caught outlives the end of the attempt.
  fullAttempt.failed('a');
  fullAttempt.finished();
  expect(fullAttempt.interrupted('a')).toBe(true);
  expect(fullAttempt.interrupted('b')).toBe(false);
  // Another slice loading fine does not end it; its own load does.
  fullAttempt.loaded('b');
  expect(fullAttempt.interrupted('a')).toBe(true);
  fullAttempt.loaded('a');
  expect(fullAttempt.interrupted('a')).toBe(false);
});

// What the server's pack_preview does: the byte planes of the whole 76-byte vertices, then the rest, as zlib.
async function pack(bytes: Uint8Array) {
  const rows = Math.floor(bytes.length / 76);
  const planes = new Uint8Array(bytes.length);
  for (let c = 0; c < 76; c++) for (let r = 0; r < rows; r++) planes[c * rows + r] = bytes[r * 76 + c]!;
  planes.set(bytes.subarray(rows * 76), rows * 76);
  const zipped = new Blob([planes]).stream().pipeThrough(new CompressionStream('deflate'));
  return new Uint8Array(await new Response(zipped).arrayBuffer());
}
function sample(length: number) {
  const bytes = new Uint8Array(length);
  for (let i = 0; i < length; i++) bytes[i] = (i * 7 + (i % 76) * 13) & 0xff;
  return bytes;
}

it('unpacks a chunk whose length is not a whole number of vertices', async () => {
  const bytes = sample(76 * 50 + 31);
  const out = new Uint8Array(bytes.length);
  await unpackChunk(await pack(bytes), out);
  expect(out).toEqual(bytes);
});
it('asks for packed chunks in growing spans and accepts packed and plain ones', async () => {
  const data = fixture();
  const ends = [40 + 76, 40 + 76 * 3, 40 + 76 * 4, data.length];
  const urls: string[] = [];
  vi.stubGlobal('fetch', async (url: string) => {
    urls.push(url);
    const [, first, count] = /\/(\d)\?pack=1(?:&count=(\d+))?$/.exec(url)!;
    const last = Number(first) + Number(count ?? 1) - 1;
    const part = data.slice(ends[Number(first) - 1] ?? 0, ends[last]);
    // The first span arrives unpacked, as the server does when packing does not help.
    return new Response(first === '0' ? part : await pack(part));
  });
  const show = vi.fn();
  await downloadToolpaths('/preview', data.length, 'abc', ends, new AbortController().signal, show);
  expect(urls.sort()).toEqual([
    '/preview/abc/0?pack=1',
    '/preview/abc/1?pack=1&count=2',
    '/preview/abc/3?pack=1',
  ]);
  expect(show).toHaveBeenLastCalledWith(expect.objectContaining({ complete: true, bytes: data }));
});

it('asks for single compressed chunks when the browser cannot unpack', async () => {
  const data = fixture();
  const ends = [40 + 76, 40 + 76 * 3, 40 + 76 * 4, data.length];
  vi.stubGlobal('DecompressionStream', undefined);
  const urls: string[] = [];
  vi.stubGlobal('fetch', async (url: string) => {
    urls.push(url);
    const first = Number(/\/(\d)\?deflate=1$/.exec(url)![1]);
    return new Response(data.slice(ends[first - 1] ?? 0, ends[first]));
  });
  const show = vi.fn();
  await downloadToolpaths('/preview', data.length, 'abc', ends, new AbortController().signal, show);
  expect(urls.sort()).toEqual([0, 1, 2, 3].map((i) => '/preview/abc/' + i + '?deflate=1'));
  expect(show).toHaveBeenLastCalledWith(expect.objectContaining({ complete: true, bytes: data }));
});

it('reports the first failed span and stops asking for the rest', async () => {
  const data = fixture();
  const ends = [40 + 76, 40 + 76 * 3, 40 + 76 * 4, data.length];
  const signals: AbortSignal[] = [];
  vi.stubGlobal('fetch', async (url: string, init: RequestInit) => {
    signals.push(init.signal!);
    if (url.includes('/1?')) return new Response('gone', { status: 409 });
    // Never answers by itself: it ends only if the download is aborted.
    return new Promise<Response>((_, reject) =>
      init.signal!.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))),
    );
  });
  await expect(
    downloadToolpaths('/preview', data.length, 'abc', ends, new AbortController().signal, vi.fn()),
  ).rejects.toThrow('Slice replaced while loading the preview.');
  expect(signals.every((s) => s.aborted)).toBe(true);
});
