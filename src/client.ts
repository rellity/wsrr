import type { MessageLike } from './types.js';

export type { MessageLike } from './types.js';

/**
 * `@rellity/ws-rr/client` — a small, fully-typed browser WebSocket client to
 * pair with the server. Auto-reconnects with backoff, queues sends made before
 * the socket is open, and dispatches incoming JSON messages by their `type` field.
 *
 * Give it your protocol for end-to-end type safety — `on('chat', (data) => …)`
 * narrows `data` to the matching variant, and `send` only accepts outgoing
 * messages:
 *
 * ```ts
 * import { wsRRClient } from '@rellity/ws-rr/client';
 * import type { ServerMessage, ClientMessage } from '~/protocol';
 *
 * const socket = wsRRClient<ServerMessage, ClientMessage>('/ws/room/42');
 * socket.on('joined', (data) => console.log(data.name));   // data: { type:'joined'; name:string }
 * socket.send({ type: 'chat', text: 'hi' });               // only ClientMessage shapes allowed
 * ```
 *
 * Create it in the browser (e.g. a React `useEffect`) — it needs global `WebSocket`.
 */
export interface ClientOptions {
  /** Reconnect automatically on unexpected disconnect. Default true. */
  reconnect?: boolean;
  /** Base reconnect delay in ms (exponential backoff up to max). Default 500. */
  reconnectDelay?: number;
  /** Maximum reconnect delay in ms. Default 10000. */
  maxReconnectDelay?: number;
  /** Max frames to buffer while disconnected before dropping the oldest. Default 1000. */
  maxQueueSize?: number;
  /** Sub-protocols passed to the WebSocket constructor. */
  protocols?: string | string[];
}

export interface ClientCloseEvent {
  code: number;
  reason: string;
}

export interface WsRRClient<
  Incoming extends { type: string } = MessageLike,
  Outgoing extends { type: string } = MessageLike,
> {
  /**
   * Handle incoming messages whose `type` equals `type`. The handler's `data` is
   * narrowed to the matching variant of `Incoming`. Returns an unsubscribe fn.
   */
  on<K extends Incoming['type']>(
    type: K,
    handler: (data: Extract<Incoming, { type: K }>) => void,
  ): () => void;
  /** Handle every incoming message as a raw string. Returns an unsubscribe fn. */
  onMessage(handler: (raw: string) => void): () => void;
  onOpen(handler: () => void): () => void;
  onClose(handler: (event: ClientCloseEvent) => void): () => void;
  onError(handler: (event: Event) => void): () => void;
  /** Send an outgoing message (serialized as JSON). Queued if not yet connected. */
  send(message: Outgoing): void;
  /** Send a raw string frame (escape hatch). Queued if not yet connected. */
  sendRaw(data: string): void;
  /** Close and stop reconnecting. */
  close(code?: number, reason?: string): void;
  /** Whether the socket is currently open. */
  readonly connected: boolean;
}

export function wsRRClient<
  Incoming extends { type: string } = MessageLike,
  Outgoing extends { type: string } = MessageLike,
>(path: string, options: ClientOptions = {}): WsRRClient<Incoming, Outgoing> {
  return new Client(path, options) as unknown as WsRRClient<Incoming, Outgoing>;
}

class Client {
  #url: string;
  #protocols?: string | string[];
  #reconnect: boolean;
  #reconnectDelay: number;
  #maxReconnectDelay: number;

  #maxQueueSize: number;
  #ws: WebSocket | null = null;
  #queue: string[] = [];
  #closedByUser = false;
  #attempts = 0;
  #reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  #warnedDrop = false;
  #warnedClosed = false;

  #typeHandlers = new Map<string, Set<(data: unknown) => void>>();
  #messageHandlers = new Set<(raw: string) => void>();
  #openHandlers = new Set<() => void>();
  #closeHandlers = new Set<(event: ClientCloseEvent) => void>();
  #errorHandlers = new Set<(event: Event) => void>();

  constructor(path: string, options: ClientOptions) {
    if (typeof WebSocket === 'undefined') {
      throw new Error(
        'ws-rr/client requires a browser WebSocket. Create the client in the browser (e.g. a React useEffect).',
      );
    }
    this.#url = resolveUrl(path);
    this.#protocols = options.protocols;
    this.#reconnect = options.reconnect ?? true;
    this.#reconnectDelay = options.reconnectDelay ?? 500;
    this.#maxReconnectDelay = options.maxReconnectDelay ?? 10_000;
    this.#maxQueueSize = options.maxQueueSize ?? 1000;
    this.#connect();
  }

  #connect(): void {
    const ws = new WebSocket(this.#url, this.#protocols);
    this.#ws = ws;

    ws.onopen = () => {
      this.#attempts = 0;
      const pending = this.#queue;
      this.#queue = [];
      for (const frame of pending) ws.send(frame);
      // Snapshot handler sets before dispatch (matching EventEmitter semantics):
      // a handler that unsubscribes a sibling shouldn't skip it.
      for (const handler of [...this.#openHandlers]) handler();
    };

    ws.onmessage = (event: MessageEvent) => {
      const raw = typeof event.data === 'string' ? event.data : '';
      for (const handler of [...this.#messageHandlers]) handler(raw);
      if (!raw) return;

      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch {
        return;
      }
      const type = (parsed as { type?: unknown } | null)?.type;
      if (typeof type === 'string') {
        const handlers = this.#typeHandlers.get(type);
        if (handlers) for (const handler of [...handlers]) handler(parsed);
      }
    };

    ws.onerror = (event: Event) => {
      for (const handler of [...this.#errorHandlers]) handler(event);
    };

    ws.onclose = (event: CloseEvent) => {
      for (const handler of [...this.#closeHandlers]) handler({ code: event.code, reason: event.reason });
      this.#ws = null;
      if (!this.#closedByUser && this.#reconnect) this.#scheduleReconnect();
    };
  }

  #scheduleReconnect(): void {
    const base = Math.min(this.#reconnectDelay * 2 ** this.#attempts, this.#maxReconnectDelay);
    // Equal jitter: half the delay fixed, half random — spreads simultaneous
    // reconnects without making every backoff near-zero.
    const delay = base / 2 + Math.random() * (base / 2);
    this.#attempts += 1;
    this.#reconnectTimer = setTimeout(() => this.#connect(), delay);
  }

  #enqueue(frame: string): void {
    if (this.#ws && this.#ws.readyState === WebSocket.OPEN) {
      this.#ws.send(frame);
      return;
    }
    if (this.#closedByUser) {
      if (!this.#warnedClosed) {
        this.#warnedClosed = true;
        console.warn('ws-rr/client: send() after close() ignored.');
      }
      return;
    }
    if (this.#queue.length >= this.#maxQueueSize) {
      this.#queue.shift(); // drop oldest
      if (!this.#warnedDrop) {
        this.#warnedDrop = true;
        console.warn(
          `ws-rr/client: send queue exceeded ${this.#maxQueueSize} while disconnected; dropping oldest frames.`,
        );
      }
    }
    this.#queue.push(frame);
  }

  on(type: string, handler: (data: unknown) => void): () => void {
    let handlers = this.#typeHandlers.get(type);
    if (!handlers) {
      handlers = new Set();
      this.#typeHandlers.set(type, handlers);
    }
    handlers.add(handler);
    return () => handlers!.delete(handler);
  }

  onMessage(handler: (raw: string) => void): () => void {
    this.#messageHandlers.add(handler);
    return () => this.#messageHandlers.delete(handler);
  }

  onOpen(handler: () => void): () => void {
    this.#openHandlers.add(handler);
    return () => this.#openHandlers.delete(handler);
  }

  onClose(handler: (event: ClientCloseEvent) => void): () => void {
    this.#closeHandlers.add(handler);
    return () => this.#closeHandlers.delete(handler);
  }

  onError(handler: (event: Event) => void): () => void {
    this.#errorHandlers.add(handler);
    return () => this.#errorHandlers.delete(handler);
  }

  send(message: unknown): void {
    this.#enqueue(JSON.stringify(message));
  }

  sendRaw(data: string): void {
    this.#enqueue(data);
  }

  close(code?: number, reason?: string): void {
    this.#closedByUser = true;
    if (this.#reconnectTimer) clearTimeout(this.#reconnectTimer);
    this.#ws?.close(code, reason);
  }

  get connected(): boolean {
    return this.#ws?.readyState === WebSocket.OPEN;
  }
}

function resolveUrl(path: string): string {
  if (/^wss?:\/\//.test(path)) return path;
  // A non-ws(s) absolute URL (http://, etc.) is a caller mistake — fail clearly
  // instead of mangling it into `ws://<host>/http://…`.
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(path)) {
    throw new Error(
      `ws-rr/client: "${path}" is not a ws:// or wss:// URL. Pass a ws/wss URL or a root-relative path like "/ws/room/1".`,
    );
  }
  if (typeof location === 'undefined') {
    throw new Error(
      `ws-rr/client: cannot resolve relative path "${path}" without a global location. ` +
      'Pass an absolute ws:// or wss:// URL, or create the client in the browser.',
    );
  }
  const scheme = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const suffix = path.startsWith('/') ? path : `/${path}`;
  return `${scheme}//${location.host}${suffix}`;
}
