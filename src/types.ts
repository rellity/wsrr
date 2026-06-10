import type { WebSocket as WsWebSocket } from 'ws';
import type { Message } from './message.js';

export type { Message } from './message.js';

/**
 * The shape every protocol message shares: a discriminant `type` field plus
 * arbitrary other fields. Concrete protocols are discriminated unions of these,
 * e.g. `{ type: 'chat'; text: string } | { type: 'joined'; name: string }`.
 */
export type MessageLike = { type: string; [key: string]: unknown };

/** Context available during the HTTP upgrade, before the socket opens. */
export interface UpgradeContext {
  /** The upgrade request as a web `Request` (headers, cookies, etc.). */
  readonly request: Request;
  /** Full upgrade URL, including the query string. */
  readonly url: URL;
  /** Params captured from the route pattern, e.g. `/ws/room/:id` -> `{ id }`. */
  readonly params: Record<string, string>;
  /** Cookies parsed from the upgrade request. */
  readonly cookies: { get(name: string): string | undefined };
}

export interface CloseEvent {
  readonly code: number;
  readonly reason: string;
}

/**
 * The live connection handed to a route's `handler`.
 * - `Locals` is inferred from your `upgrade` hook's return.
 * - `Send` is the server->client message type (constrains `send`/`publish`).
 * - `Recv` is the client->server message type (`msg.json()` is typed as it).
 */
export interface SocketContext<
  Locals = Record<string, unknown>,
  Send extends { type: string } = MessageLike,
  Recv extends { type: string } = MessageLike,
> {
  /** Unique id for this connection. */
  readonly id: string;
  /** The original upgrade request. */
  readonly request: Request;
  readonly url: URL;
  readonly params: Record<string, string>;
  /** Whatever your `upgrade` hook returned. */
  locals: Locals;

  on(event: 'message', listener: (message: Message<Recv>) => void): this;
  on(event: 'close', listener: (event: CloseEvent) => void): this;
  on(event: 'error', listener: (error: Error) => void): this;

  /** Send to this client. Objects are JSON-stringified. */
  send(data: Send): void;
  /** Close this connection. */
  close(code?: number, reason?: string): void;

  /** Join a pub/sub channel. */
  subscribe(channel: string): void;
  /** Leave a pub/sub channel. */
  unsubscribe(channel: string): void;
  /** Send to everyone else on a channel (not this connection). */
  publish(channel: string, data: Send): void;

  /** Escape hatch to the underlying `ws` socket. */
  readonly raw: WsWebSocket;
}

/** A single WebSocket endpoint, registered via `ws.on({ ... })`. */
export interface RouteConfig<
  Locals = Record<string, unknown>,
  Send extends { type: string } = MessageLike,
  Recv extends { type: string } = MessageLike,
> {
  /** Mount path. Supports `:params`, e.g. `/ws/room/:id`. */
  path: string;
  /**
   * Runs during the HTTP upgrade, before the socket opens. Return value becomes
   * `ctx.locals`. Throw `error(status)` (or any `{ status }`) to reject.
   */
  upgrade?: (context: UpgradeContext) => Locals | Promise<Locals>;
  /**
   * Runs once per connection. Attach listeners synchronously (`ctx.on('message',
   * ...)`); any messages that arrive before you do are queued, not dropped.
   */
  handler: (context: SocketContext<Locals, Send, Recv>) => void | Promise<void>;
}

export interface WsRROptions {
  /**
   * Allowed `Origin`s for the upgrade handshake (WebSockets are not protected by
   * CORS — this prevents cross-site hijacking). `'same-origin'` (default) compares
   * against the Host header; pass an array to allowlist explicit origins; `true`
   * allows any (not recommended).
   */
  origins?: string[] | 'same-origin' | true;
  /** Ping interval in ms to detect dead connections. `false` to disable. Default 30000. */
  heartbeat?: number | false;
  /**
   * Maximum inbound message size in bytes; a larger message closes the connection
   * with `1009` (Message Too Big). Default 1 MiB — `ws`'s own default is 100 MiB,
   * which is far more than JSON protocol frames need and lets a single client
   * force huge allocations. Raise it only if a route really moves big payloads.
   */
  maxPayload?: number;
}
