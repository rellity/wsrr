import type { Server as HttpServer } from 'node:http';
import { resolveUpgrade } from './engine.js';
import { broadcast, getRegistry } from './registry.js';
import type { SocketContext } from './types.js';

export interface AttachOptions {
  /**
   * What to do with a WebSocket upgrade whose path matches no registered route.
   *
   * Default `false`: leave the socket untouched so any OTHER upgrade listener on
   * the same server still sees it. This is the safe default because your custom
   * server may share its `http.Server` with Vite's HMR socket in dev — destroying
   * an unmatched upgrade would silently break HMR.
   *
   * Set `true` only on a server you fully own (no Vite, no other WS), to reject
   * unknown paths with a clean `404` instead of leaving them to hang.
   */
  rejectUnmatched?: boolean;
}

/**
 * Broadcast to everyone on a channel, from anywhere in your server code (a
 * route `loader`/`action`, a queue worker, a cron). Returns how many clients
 * received it.
 *
 * ```ts
 * import { publish } from '@rellity/ws-rr/server';
 * publish('room:42', { type: 'notice', text: 'new post!' });
 * ```
 */
export function publish(channel: string, data: unknown): number {
  return broadcast(channel, data);
}

/** Iterate live connections, optionally limited to one channel. */
export function* peers(channel?: string): Generator<SocketContext<unknown>> {
  const registry = getRegistry();
  if (channel) {
    const members = registry.channels.get(channel);
    if (!members) return;
    for (const id of members) {
      const connection = registry.connections.get(id);
      if (connection) yield connection.context;
    }
    return;
  }
  for (const connection of registry.connections.values()) yield connection.context;
}

/**
 * Attach the WebSocket upgrade handler to a Node HTTP server. Call this from your
 * custom server (`server.js`) after the React Router request handler is wired up,
 * passing the `http.Server` you created with `http.createServer(app)`.
 *
 * Your WebSocket routes must already be registered — which happens when your
 * `ws.server` module has been imported. In a standard setup that's automatic:
 * importing the built server bundle (for `createRequestHandler`) evaluates
 * `app/entry.server.tsx`, whose `import '~/ws.server'` registers the routes.
 *
 * ```ts
 * // server.js
 * import http from 'node:http';
 * import { attachWebSocketServer } from '@rellity/ws-rr/server';
 *
 * const server = http.createServer(app);
 * attachWebSocketServer(server);
 * server.listen(Number(process.env.PORT) || 3000);
 * ```
 */
export function attachWebSocketServer(httpServer: HttpServer, options: AttachOptions = {}): void {
  const rejectUnmatched = options.rejectUnmatched ?? false;
  httpServer.on('upgrade', (req, socket, head) => {
    void resolveUpgrade(req, socket, head, { rejectUnmatched });
  });
}
