import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { randomUUID } from 'node:crypto';
import type { RawData, WebSocket as WsWebSocket } from 'ws';
import { parseCookies } from './cookie.js';
import { createMessage } from './message.js';
import type { Message } from './message.js';
import { getErrorStatus } from './errors.js';
import {
  addToChannel,
  broadcast,
  getRegistry,
  matchRoute,
  removeConnection,
  removeFromChannel,
} from './registry.js';
import type { Connection } from './registry.js';
import type { RouteMatch } from './router.js';
import type { CloseEvent, RouteConfig, SocketContext, UpgradeContext, WsRROptions } from './types.js';

export interface ResolveOptions {
  /**
   * When no route matches: leave the upgrade untouched (`false`) so another
   * upgrade listener — Vite's HMR socket in dev, or anything else sharing the
   * server — still works; or reject it with a 404 (`true`).
   *
   * The dev plugin always passes `false`. `attachWebSocketServer` defaults to
   * `false` too: destroying a socket we don't own would break a co-located Vite
   * HMR connection, and a benign hang on a genuinely-unknown path is far cheaper
   * than that. Pass `{ rejectUnmatched: true }` only on a server you fully own.
   */
  rejectUnmatched: boolean;
}

/**
 * Entry point for both the dev plugin and the production server. Matches the path
 * against the (lazily read) route registry and either opens the connection or
 * passes/rejects. Returns true if it handled (claimed) the upgrade.
 */
export async function resolveUpgrade(
  req: IncomingMessage,
  socket: Duplex,
  head: Buffer,
  options: ResolveOptions,
): Promise<boolean> {
  if (!req.url) return false;

  // Guard the socket before doing anything else. Once 'upgrade' has fired, Node
  // has removed its own socket error handler, so an ECONNRESET mid-handshake on a
  // listener-less raw socket would crash the process. A passive swallow listener
  // neither consumes nor destroys the socket, so it's safe even on the path where
  // we leave the socket for another upgrade listener (Vite HMR) — multiple 'error'
  // listeners coexist, and `ws`/Vite add their own handling additively later.
  socket.on('error', swallowSocketError);

  const url = new URL(req.url, `http://${req.headers.host ?? 'localhost'}`);
  const match = matchRoute(url.pathname);

  if (!match) {
    if (options.rejectUnmatched) {
      warnIfNoRoutes();
      rejectUpgrade(socket, 404);
      return true;
    }
    // Not ours: leave the socket for other upgrade listeners (Vite HMR, etc.).
    // NEVER destroy a socket we didn't claim — we only added a passive guard.
    return false;
  }

  // We own this socket through the (possibly async) upgrade hook until `ws` takes
  // over via handleUpgrade.
  await openConnection(match, req, socket, head, url);
  return true;
}

function swallowSocketError(): void {
  // The peer vanished during the handshake; nothing to clean up here — `ws`
  // (after handleUpgrade) or `rejectUpgrade` handles the socket lifecycle.
}

async function openConnection(
  match: RouteMatch<RouteConfig<unknown>>,
  req: IncomingMessage,
  socket: Duplex,
  head: Buffer,
  url: URL,
): Promise<void> {
  const registry = getRegistry();
  const config = match.payload;

  // 1. Origin check (CORS does not protect WebSockets — guards against CSWSH).
  if (!isOriginAllowed(req, registry.options.origins)) {
    rejectUpgrade(socket, 403);
    return;
  }

  // 2. Run the upgrade hook to resolve context, or reject the handshake.
  const request = toRequest(req, url);
  const cookies = parseCookies(req.headers.cookie);
  const upgradeContext: UpgradeContext = {
    request,
    url,
    params: match.params,
    cookies: { get: (name) => cookies.get(name) },
  };

  let locals: unknown = {};
  if (config.upgrade) {
    try {
      locals = (await config.upgrade(upgradeContext)) ?? {};
    } catch (err) {
      const status = getErrorStatus(err);
      if (status !== null) {
        rejectUpgrade(socket, status);
      } else {
        console.error('[ws-rr] upgrade hook threw:', err);
        rejectUpgrade(socket, 500);
      }
      return;
    }
  }

  // 3. Complete the handshake and wire up the connection.
  registry.wss.handleUpgrade(req, socket, head, (ws) => {
    registerConnection(ws, config, locals, request, url, match.params);
  });
}

interface Listeners {
  message: Array<(message: Message) => void>;
  close: Array<(event: CloseEvent) => void>;
  error: Array<(error: Error) => void>;
}

function registerConnection(
  ws: WsWebSocket,
  config: RouteConfig<unknown>,
  locals: unknown,
  request: Request,
  url: URL,
  params: Record<string, string>,
): void {
  const registry = getRegistry();
  const id = randomUUID();
  const channels = new Set<string>();
  const listeners: Listeners = { message: [], close: [], error: [] };

  const context = {
    id,
    request,
    url,
    params,
    locals,
    raw: ws,
    on(event: 'message' | 'close' | 'error', listener: (arg: never) => void) {
      listeners[event].push(listener as never);
      return context;
    },
    send(data: string | object | ArrayBufferView) {
      ws.send(serialize(data));
    },
    close(code?: number, reason?: string) {
      ws.close(code, reason);
    },
    subscribe(channel: string) {
      if (channels.has(channel)) return;
      channels.add(channel);
      addToChannel(channel, id);
    },
    unsubscribe(channel: string) {
      if (channels.delete(channel)) removeFromChannel(channel, id);
    },
    publish(channel: string, data: unknown) {
      broadcast(channel, data, id);
    },
  } as unknown as SocketContext<unknown>;

  const connection: Connection = { id, ws, context, channels, alive: true };
  registry.connections.set(id, connection);

  ws.on('message', (data: RawData, isBinary: boolean) => {
    dispatchMessage(listeners, data, isBinary);
  });

  ws.on('pong', () => {
    connection.alive = true;
  });

  ws.on('close', (code: number, reasonBuffer: Buffer) => {
    removeConnection(connection);
    dispatchClose(listeners, { code, reason: reasonBuffer?.toString() ?? '' });
  });

  ws.on('error', (err: Error) => {
    emitError(listeners, err);
  });

  ensureHeartbeat();

  // Run the handler so it can register listeners. Nothing can interleave with the
  // sync part of the handler (events fire on later ticks), so a synchronous
  // `ctx.on(...)` always sees every event. An async handler may `await` (e.g. a
  // DB lookup) before attaching listeners, so pause the socket until it settles —
  // frames that arrive in that window are delivered, in order, on resume.
  //
  // Pausing, rather than buffering frames in an in-process queue, leaves unread
  // bytes in the kernel socket buffer where TCP backpressure bounds them — an
  // unbounded queue here let a client flood frames during a slow handler and
  // exhaust memory. The trade-off: pongs are also deferred while paused, so a
  // handler that awaits longer than ~2 heartbeat intervals risks termination as
  // unresponsive. Slow per-connection work belongs in `upgrade`, not the handler.
  try {
    const result = config.handler(context);
    if (result instanceof Promise) {
      ws.pause();
      result.then(
        () => ws.resume(),
        (err) => {
          emitError(listeners, err as Error);
          ws.resume();
        },
      );
    }
  } catch (err) {
    emitError(listeners, err as Error);
  }
}

function dispatchClose(listeners: Listeners, event: CloseEvent): void {
  for (const listener of listeners.close) {
    try {
      listener(event);
    } catch (err) {
      emitError(listeners, err as Error);
    }
  }
}

function dispatchMessage(listeners: Listeners, data: RawData, isBinary: boolean): void {
  if (listeners.message.length === 0) return;
  const message = createMessage(data, isBinary);
  for (const listener of listeners.message) {
    try {
      listener(message);
    } catch (err) {
      emitError(listeners, err as Error);
    }
  }
}

function emitError(listeners: Listeners, err: Error): void {
  if (listeners.error.length > 0) {
    for (const listener of listeners.error) listener(err);
  } else {
    console.error('[ws-rr] unhandled connection error:', err);
  }
}

function ensureHeartbeat(): void {
  const registry = getRegistry();
  const { heartbeat } = registry.options;
  if (heartbeat === false || registry.heartbeatTimer) return;

  const interval = typeof heartbeat === 'number' ? heartbeat : 30_000;
  registry.heartbeatTimer = setInterval(() => {
    for (const connection of registry.connections.values()) {
      if (!connection.alive) {
        connection.ws.terminate();
        continue;
      }
      connection.alive = false;
      try {
        connection.ws.ping();
      } catch {
        /* socket may be mid-close; ignore */
      }
    }
  }, interval);
  // unref so the heartbeat doesn't keep the process alive; cast because the timer
  // type depends on which lib (node vs dom) wins for setInterval.
  (registry.heartbeatTimer as unknown as { unref?: () => void }).unref?.();
}

function isOriginAllowed(req: IncomingMessage, origins: Required<WsRROptions>['origins']): boolean {
  const origin = req.headers.origin;
  if (origins === true) return true;
  // No Origin header => non-browser client (curl, another server). Not subject to
  // CSWSH; auth is still enforced by the upgrade hook.
  if (!origin) return true;
  if (Array.isArray(origins)) return origins.includes(origin);
  // 'same-origin'
  try {
    return new URL(origin).host === req.headers.host;
  } catch {
    return false;
  }
}

function toRequest(req: IncomingMessage, url: URL): Request {
  const headers = new Headers();
  for (const [key, value] of Object.entries(req.headers)) {
    if (Array.isArray(value)) {
      for (const item of value) headers.append(key, item);
    } else if (value !== undefined) {
      headers.set(key, value);
    }
  }
  return new Request(url, { method: req.method ?? 'GET', headers });
}

function serialize(data: string | object | ArrayBufferView): string | ArrayBufferView {
  if (typeof data === 'string') return data;
  if (ArrayBuffer.isView(data)) return data;
  return JSON.stringify(data);
}

const STATUS_TEXT: Record<number, string> = {
  400: 'Bad Request',
  401: 'Unauthorized',
  403: 'Forbidden',
  404: 'Not Found',
  429: 'Too Many Requests',
  500: 'Internal Server Error',
};

/**
 * Reject an upgrade with a bare HTTP status line and NO body. The empty body is
 * intentional: a client never reads an upgrade error body anyway, and writing one
 * during an upgrade has been observed to wedge Node's HTTP server on Windows.
 */
function rejectUpgrade(socket: Duplex, status: number): void {
  if (!socket.writable) {
    socket.destroy();
    return;
  }
  socket.write(
    `HTTP/1.1 ${status} ${STATUS_TEXT[status] ?? 'Error'}\r\n` +
      'Connection: close\r\n' +
      'Content-Length: 0\r\n' +
      '\r\n',
  );
  socket.destroy();
}

let warnedNoRoutes = false;
function warnIfNoRoutes(): void {
  if (getRegistry().routes.length > 0 || warnedNoRoutes) return;
  warnedNoRoutes = true;
  console.warn(
    '[ws-rr] A WebSocket upgrade arrived but no routes are registered.\n' +
      '  In production, your ws module only runs if it is in the server build graph.\n' +
      '  Add a retained import to src entry (app/entry.server.tsx):\n' +
      "      import '~/ws.server';   // registers your ws-rr routes at server init\n" +
      '  and make sure your custom server imports the built server bundle before\n' +
      '  calling attachWebSocketServer().',
  );
}
