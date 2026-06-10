import { WebSocketServer } from 'ws';
import type { WebSocket as WsWebSocket } from 'ws';
import { compileRoute, matchRoutes } from './router.js';
import type { CompiledRoute, RouteMatch } from './router.js';
import type { RouteConfig, SocketContext, WsRROptions } from './types.js';

export interface Connection {
  id: string;
  ws: WsWebSocket;
  context: SocketContext<unknown>;
  channels: Set<string>;
  alive: boolean;
}

export interface Registry {
  wss: WebSocketServer;
  connections: Map<string, Connection>;
  /** channel -> set of connection ids */
  channels: Map<string, Set<string>>;
  routes: CompiledRoute<RouteConfig<unknown>>[];
  options: Required<WsRROptions>;
  heartbeatTimer: ReturnType<typeof setInterval> | null;
}

/**
 * The registry is a process-global singleton, keyed by a `Symbol.for`. This is
 * deliberate, and it matters MORE in React Router than it would elsewhere.
 *
 * In dev, ws-rr's Vite plugin loads your ws module through Vite's SSR loader
 * (`ssrLoadModule`), while your route loaders/actions run inside React Router's
 * own `virtual:react-router/server-build` graph. Those two graphs can evaluate
 * the SAME source file as SEPARATE module instances (see react-router#14736).
 * If routes/connections lived in module-level state, a loader calling `publish()`
 * would reach a different, empty instance than the one holding the live sockets.
 *
 * Anchoring everything on `globalThis[Symbol.for(...)]` collapses every instance
 * back to one shared registry, so the upgrade handler and your loaders always see
 * the same connections.
 */
const REGISTRY_KEY = Symbol.for('@rellity/ws-rr/registry');

const DEFAULT_OPTIONS: Required<WsRROptions> = {
  origins: 'same-origin',
  heartbeat: 30_000,
  maxPayload: 1024 * 1024,
};

export function getRegistry(): Registry {
  const store = globalThis as unknown as Record<symbol, Registry | undefined>;
  let registry = store[REGISTRY_KEY];
  if (!registry) {
    registry = {
      wss: new WebSocketServer({ noServer: true, maxPayload: DEFAULT_OPTIONS.maxPayload }),
      connections: new Map(),
      channels: new Map(),
      routes: [],
      options: { ...DEFAULT_OPTIONS },
      heartbeatTimer: null,
    };
    store[REGISTRY_KEY] = registry;
  }
  return registry;
}

export function setOptions(options: WsRROptions): void {
  const registry = getRegistry();
  if (options.origins !== undefined) registry.options.origins = options.origins;
  if (options.heartbeat !== undefined) registry.options.heartbeat = options.heartbeat;
  if (options.maxPayload !== undefined) {
    registry.options.maxPayload = options.maxPayload;
    // `ws` reads `options.maxPayload` off the server at each upgrade, so updating
    // the live server applies to every connection opened after this call — needed
    // because the registry (and its WebSocketServer) may predate `new wsRR(...)`.
    registry.wss.options.maxPayload = options.maxPayload;
  }
}

export function addRoute(config: RouteConfig<unknown>): void {
  const registry = getRegistry();
  const compiled = compileRoute(config.path, config);
  const existing = registry.routes.findIndex((route) => route.pattern === compiled.pattern);
  if (existing >= 0) registry.routes[existing] = compiled;
  else registry.routes.push(compiled);
  // Most-specific first, so `/ws/room/list` beats `/ws/room/:id`.
  registry.routes.sort((a, b) => b.specificity - a.specificity);
}

export function matchRoute(pathname: string): RouteMatch<RouteConfig<unknown>> | null {
  return matchRoutes(getRegistry().routes, pathname);
}

/** Remove all registered routes. Used by the dev plugin before re-loading the
 *  ws module, so deleted/renamed routes don't linger across HMR reloads. */
export function clearRoutes(): void {
  getRegistry().routes = [];
}

export function addToChannel(channel: string, id: string): void {
  const { channels } = getRegistry();
  let members = channels.get(channel);
  if (!members) {
    members = new Set();
    channels.set(channel, members);
  }
  members.add(id);
}

export function removeFromChannel(channel: string, id: string): void {
  const { channels } = getRegistry();
  const members = channels.get(channel);
  if (!members) return;
  members.delete(id);
  if (members.size === 0) channels.delete(channel);
}

export function removeConnection(connection: Connection): void {
  const registry = getRegistry();
  registry.connections.delete(connection.id);
  for (const channel of connection.channels) removeFromChannel(channel, connection.id);
  // Stop the heartbeat once nothing is connected; it restarts on the next connection.
  if (registry.connections.size === 0 && registry.heartbeatTimer) {
    clearInterval(registry.heartbeatTimer);
    registry.heartbeatTimer = null;
  }
}

/** Send `data` to every (open) connection on a channel, optionally skipping one id. */
export function broadcast(channel: string, data: unknown, exceptId?: string): number {
  const registry = getRegistry();
  const members = registry.channels.get(channel);
  if (!members) return 0;

  const payload = typeof data === 'string' ? data : JSON.stringify(data);
  let delivered = 0;
  for (const id of members) {
    if (id === exceptId) continue;
    const connection = registry.connections.get(id);
    if (connection && connection.ws.readyState === connection.ws.OPEN) {
      connection.ws.send(payload);
      delivered += 1;
    }
  }
  return delivered;
}
