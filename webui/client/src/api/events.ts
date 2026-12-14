/** One message of the server's event stream (webui/protocol/events.md). */
export interface ServerEvent {
  seq: number;
  type: string;
  data: unknown;
}

export type EventStreamState = 'connecting' | 'open' | 'closed';

/** What the stream needs of a WebSocket; a test passes a fake. */
export interface SocketLike {
  onmessage: ((message: { data: unknown }) => void) | null;
  onclose: (() => void) | null;
  close(): void;
}

export interface EventStreamOptions {
  /** The WebSocket URL, without a query. */
  url: string;
  createSocket?: (url: string) => SocketLike;
  /** Delay before the n-th reconnection in a row (from 0). */
  backoff?: (attempt: number) => number;
}

const defaultBackoff = (attempt: number) => Math.min(10_000, 500 * 2 ** attempt);

/** The URL of /api/v1/events on the server that serves the page. */
export function eventsUrl(location: Pick<Location, 'protocol' | 'host'> = window.location): string {
  const scheme = location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${scheme}//${location.host}${import.meta.env.BASE_URL}api/v1/events`;
}

/**
 * The server's events over one WebSocket, reconnected when it drops. A reconnection asks for the
 * events missed since the last one seen. Listeners get each event once, in order. Sync listeners
 * are called when the client must read the state afresh: after the first connection, and after a
 * reconnection that could not be caught up.
 */
export class EventStream {
  private readonly url: string;
  private readonly createSocket: (url: string) => SocketLike;
  private readonly backoff: (attempt: number) => number;
  private socket: SocketLike | null = null;
  private lastSeq: number | null = null;
  private attempt = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private running = false;
  private readonly listeners = new Set<(event: ServerEvent) => void>();
  private readonly syncListeners = new Set<() => void>();
  private readonly stateListeners = new Set<(state: EventStreamState) => void>();
  state: EventStreamState = 'closed';

  constructor(options: EventStreamOptions) {
    this.url = options.url;
    // A WebSocket is one, but its handler types name the WebSocket and its event classes.
    this.createSocket = options.createSocket ?? ((url) => new WebSocket(url) as unknown as SocketLike);
    this.backoff = options.backoff ?? defaultBackoff;
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.connect();
  }

  stop(): void {
    this.running = false;
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    const socket = this.socket;
    this.socket = null;
    socket?.close();
    this.setState('closed');
  }

  subscribe(listener: (event: ServerEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  onSync(listener: () => void): () => void {
    this.syncListeners.add(listener);
    return () => this.syncListeners.delete(listener);
  }

  onState(listener: (state: EventStreamState) => void): () => void {
    this.stateListeners.add(listener);
    return () => this.stateListeners.delete(listener);
  }

  private setState(state: EventStreamState) {
    if (state === this.state) return;
    this.state = state;
    for (const listener of this.stateListeners) listener(state);
  }

  private connect() {
    this.setState('connecting');
    const since = this.lastSeq;
    const socket = this.createSocket(since === null ? this.url : `${this.url}?since=${since}`);
    this.socket = socket;
    socket.onmessage = (message) => {
      if (this.socket === socket) this.receive(message.data, since === null);
    };
    socket.onclose = () => {
      if (this.socket !== socket) return;
      this.socket = null;
      this.setState('connecting');
      if (this.running) this.timer = setTimeout(() => this.connect(), this.backoff(this.attempt++));
    };
  }

  private receive(raw: unknown, first: boolean) {
    let event: ServerEvent;
    try {
      event = JSON.parse(String(raw)) as ServerEvent;
    } catch {
      return;
    }
    if (typeof event.seq !== 'number' || typeof event.type !== 'string') return;
    if (event.type === 'hello') {
      const resync = (event.data as { resync?: boolean } | null)?.resync === true;
      this.lastSeq = event.seq;
      this.attempt = 0;
      this.setState('open');
      if (first || resync) for (const listener of this.syncListeners) listener();
      return;
    }
    if (this.lastSeq !== null && event.seq <= this.lastSeq) return;
    this.lastSeq = event.seq;
    for (const listener of this.listeners) listener(event);
  }
}
