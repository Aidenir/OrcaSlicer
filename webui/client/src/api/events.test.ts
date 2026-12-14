import { describe, expect, it, vi } from 'vitest';

import { EventStream, eventsUrl, type ServerEvent, type SocketLike } from './events';

class FakeSocket implements SocketLike {
  onmessage: ((message: { data: unknown }) => void) | null = null;
  onclose: (() => void) | null = null;
  closed = false;
  constructor(readonly url: string) {}
  close() {
    this.closed = true;
  }
  send(message: object) {
    this.onmessage?.({ data: JSON.stringify(message) });
  }
  drop() {
    this.onclose?.();
  }
}

function setup() {
  const sockets: FakeSocket[] = [];
  const stream = new EventStream({
    url: 'ws://h/api/v1/events',
    createSocket: (url) => {
      const socket = new FakeSocket(url);
      sockets.push(socket);
      return socket;
    },
    backoff: () => 0,
  });
  const events: ServerEvent[] = [];
  const syncs = vi.fn();
  stream.subscribe((event) => events.push(event));
  stream.onSync(syncs);
  return { stream, sockets, events, syncs };
}

describe('EventStream', () => {
  it('syncs after the first greeting and passes the events on', () => {
    const { stream, sockets, events, syncs } = setup();
    stream.start();
    expect(sockets[0]!.url).toBe('ws://h/api/v1/events');
    expect(stream.state).toBe('connecting');
    sockets[0]!.send({ seq: 4, type: 'hello', data: { resync: false } });
    expect(stream.state).toBe('open');
    expect(syncs).toHaveBeenCalledTimes(1);
    sockets[0]!.send({ seq: 5, type: 'job.progress', data: { id: '1' } });
    expect(events.map((e) => e.seq)).toEqual([5]);
  });

  it('reconnects from the last event and does not sync when caught up', async () => {
    vi.useFakeTimers();
    const { stream, sockets, events, syncs } = setup();
    stream.start();
    sockets[0]!.send({ seq: 4, type: 'hello', data: { resync: false } });
    sockets[0]!.send({ seq: 5, type: 'e', data: null });
    sockets[0]!.drop();
    expect(stream.state).toBe('connecting');
    await vi.runAllTimersAsync();
    expect(sockets[1]!.url).toBe('ws://h/api/v1/events?since=5');
    // a replayed event already seen is skipped
    sockets[1]!.send({ seq: 5, type: 'e', data: null });
    sockets[1]!.send({ seq: 6, type: 'e', data: null });
    sockets[1]!.send({ seq: 6, type: 'hello', data: { resync: false } });
    expect(events.map((e) => e.seq)).toEqual([5, 6]);
    expect(syncs).toHaveBeenCalledTimes(1);
    vi.useRealTimers();
  });

  it('syncs when the server could not catch it up', async () => {
    vi.useFakeTimers();
    const { stream, sockets, syncs } = setup();
    stream.start();
    sockets[0]!.send({ seq: 4, type: 'hello', data: { resync: false } });
    sockets[0]!.drop();
    await vi.runAllTimersAsync();
    sockets[1]!.send({ seq: 900, type: 'hello', data: { resync: true } });
    expect(syncs).toHaveBeenCalledTimes(2);
    vi.useRealTimers();
  });

  it('stops for good', async () => {
    vi.useFakeTimers();
    const { stream, sockets } = setup();
    stream.start();
    stream.stop();
    expect(sockets[0]!.closed).toBe(true);
    sockets[0]!.drop();
    await vi.runAllTimersAsync();
    expect(sockets).toHaveLength(1);
    expect(stream.state).toBe('closed');
    vi.useRealTimers();
  });

  it('ignores what is not an event', () => {
    const { stream, sockets, events } = setup();
    stream.start();
    sockets[0]!.onmessage?.({ data: 'not json' });
    sockets[0]!.send({ type: 'no seq' });
    expect(events).toEqual([]);
  });

  it('builds the URL from the page location', () => {
    expect(eventsUrl({ protocol: 'https:', host: 'printer.local:8443' })).toBe(
      'wss://printer.local:8443/api/v1/events',
    );
    expect(eventsUrl({ protocol: 'http:', host: 'localhost:5173' })).toBe(
      'ws://localhost:5173/api/v1/events',
    );
  });
});
