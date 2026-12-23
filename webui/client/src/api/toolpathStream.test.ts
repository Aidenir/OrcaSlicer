import { afterEach, expect, it, vi } from 'vitest';
import {
  downloadToolpaths,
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
  expect(fullAttempt.interrupted('a')).toBe(false);
});
