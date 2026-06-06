import { addRoute, setOptions } from './registry.js';
import type { MessageLike, RouteConfig, WsRROptions } from './types.js';

export { error, UpgradeError } from './errors.js';
export type {
  Message,
  MessageLike,
  SocketContext,
  UpgradeContext,
  CloseEvent,
  RouteConfig,
  WsRROptions,
} from './types.js';

/**
 * The one object you work with. Create it once in a server-only module
 * (`app/ws.server.ts`), register routes with `.on()`, and make sure that module
 * is loaded:
 *
 * - In dev, the `wsRR()` Vite plugin loads it for you.
 * - In production, import it from your server entry so it lands in the build —
 *   e.g. `import '~/ws.server'` in `app/entry.server.tsx`.
 *
 * ```ts
 * // app/ws.server.ts
 * import { wsRR, error } from '@rellity/ws-rr';
 *
 * export const ws = new wsRR();
 *
 * ws.on({
 *   path: '/ws/room/:id',
 *   upgrade: ({ cookies, params }) => ({ roomId: params.id }),
 *   handler: (ctx) => {
 *     ctx.subscribe(`room:${ctx.locals.roomId}`);
 *     ctx.on('message', (msg) => ctx.publish(`room:${ctx.locals.roomId}`, msg.json()));
 *   },
 * });
 * ```
 *
 * Provide a protocol for end-to-end type safety:
 * `new wsRR<ServerMessage, ClientMessage>()` makes `ctx.send` accept only
 * server->client messages and types `msg.json()` as the client->server message.
 */
export class wsRR<
  Send extends { type: string } = MessageLike,
  Recv extends { type: string } = MessageLike,
> {
  constructor(options: WsRROptions = {}) {
    setOptions(options);
  }

  /** Register a WebSocket endpoint. `Locals` is inferred from `upgrade`'s return. */
  on<Locals = Record<string, unknown>>(route: RouteConfig<Locals, Send, Recv>): this {
    addRoute(route as unknown as RouteConfig<unknown>);
    return this;
  }
}
