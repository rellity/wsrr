import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Plugin, ViteDevServer } from 'vite';
import { resolveUpgrade } from './engine.js';
import { clearRoutes } from './registry.js';

export interface WsRRPluginOptions {
  /**
   * Path (relative to project root) to your server-only module that creates the
   * `wsRR` instance and registers routes. If omitted, ws-rr looks for common
   * locations (`app/ws.server.ts`, `app/lib/ws.server.ts`, `app/.server/ws.ts`).
   */
  server?: string;
}

const DEFAULT_CANDIDATES = [
  'app/ws.server.ts',
  'app/ws.server.js',
  'app/lib/ws.server.ts',
  'app/lib/ws.server.js',
  'app/.server/ws.ts',
  'app/.server/ws.js',
  'app/websocket.server.ts',
  'app/websocket.server.js',
];

/**
 * Dev-time Vite plugin for `react-router dev`. It loads your ws module through
 * Vite's SSR loader (so app aliases like `~/…` resolve), then attaches a
 * WebSocket upgrade handler to React Router's dev HTTP server.
 *
 * It deliberately does nothing in production and nothing in a custom-server dev
 * setup (Vite middleware mode): there `server.httpServer` is null, so it defers
 * to `attachWebSocketServer` from `@rellity/ws-rr/server`, which owns the
 * upgrade in those cases. React Router has no build-target adapter to wrap, so
 * production is always a custom server.
 *
 * ```ts
 * // vite.config.ts
 * import { reactRouter } from '@react-router/dev/vite';
 * import tsconfigPaths from 'vite-tsconfig-paths';
 * import { wsRR } from '@rellity/ws-rr/vite';
 *
 * export default { plugins: [reactRouter(), tsconfigPaths(), wsRR()] };
 * ```
 */
export function wsRR(options: WsRRPluginOptions = {}): Plugin {
  return {
    name: 'ws-rr',
    apply: 'serve',
    configureServer(server: ViteDevServer) {
      // Null in Vite middleware mode (a custom server in dev): defer entirely so
      // we don't load the module twice or race the custom server's own upgrade
      // handler. `attachWebSocketServer` owns the upgrade there.
      if (!server.httpServer) return;

      const root = server.config.root;
      const serverModule = resolveServerModule(root, options.server);

      const load = async () => {
        if (!serverModule) {
          server.config.logger.warn(
            '[ws-rr] No ws module found. Create app/ws.server.ts or pass wsRR({ server: "..." }).',
          );
          return;
        }
        try {
          clearRoutes(); // drop stale routes so deleted/renamed handlers don't linger
          await server.ssrLoadModule(serverModule);
        } catch (err) {
          server.config.logger.error(
            `[ws-rr] Failed to load ${serverModule}: ${(err as Error).message}`,
          );
        }
      };

      // Register routes up-front so an early upgrade (before any HTTP request)
      // still finds them.
      void load();

      // Reload registrations when the module changes (HMR-ish for handlers).
      if (serverModule) {
        const normalized = serverModule.replaceAll('\\', '/');
        server.watcher.on('change', (file) => {
          if (file.replaceAll('\\', '/') === normalized) void load();
        });
      }

      server.httpServer.on('upgrade', (req, socket, head) => {
        // rejectUnmatched: false — leave non-ws-rr upgrades (Vite HMR) untouched.
        void resolveUpgrade(req, socket, head, { rejectUnmatched: false });
      });
    },
  };
}

function resolveServerModule(root: string, explicit?: string): string | null {
  if (explicit) {
    const absolute = resolve(root, explicit);
    return existsSync(absolute) ? absolute : explicit;
  }
  for (const candidate of DEFAULT_CANDIDATES) {
    const absolute = resolve(root, candidate);
    if (existsSync(absolute)) return absolute;
  }
  return null;
}
