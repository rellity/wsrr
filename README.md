# ws-rr

A tiny, type-safe WebSocket layer for **React Router v7** (framework mode). You
write your socket routes in one server-only module, get the request context
resolved at the handshake, and the same handlers run under `react-router dev` and
in production.

- **One file for your logic** — a `wsRR` instance with `ws.on({ path, handler })`.
- **Real context at the upgrade** — cookies, params, and your own `locals` (auth
  runs _before_ the socket opens; throw to reject the handshake).
- **End-to-end type safety** — share a message protocol between server and the
  browser client; `on('chat', data => …)` narrows `data`, `send` is constrained.
- **`ws` is bundled in** — nothing extra to install for the runtime.
- **A scaffolding CLI** — `npx @rellity/ws-rr init` writes the production server
  entrypoint for you, so you don't have to know how custom servers work.

> React Router has no native WebSocket support and (unlike SvelteKit) **no
> build-target adapter**. Its default server, `react-router-serve`, can't host
> WebSockets and exposes no extension points — [its own docs](https://reactrouter.com/api/other-api/serve)
> say to "manage the server completely instead." So ws-rr is the small glue: a
> Vite plugin for dev, and a generated Express server for production. It targets a
> **single long-running Node process** — not serverless or edge.

## Install

Published to **GitHub Packages**. Point the `@rellity` scope at the GitHub
registry once, in your project's `.npmrc`:

```
@rellity:registry=https://npm.pkg.github.com
```

Authenticate with a token that has `read:packages`, then:

```sh
npm install @rellity/ws-rr
```

`ws` is bundled into ws-rr, so you don't install it. For the **production**
server you'll also want the Express adapter (the CLI reminds you):

```sh
npm install express @react-router/express
```

## Quick start

```sh
npx @rellity/ws-rr init
```

That one command wires everything: it writes the production `server.js`, scaffolds
a starter `app/ws.server.ts`, inserts `wsRR()` into your vite config's plugins
array, adds the registration import to `app/entry.server.tsx` (generating that
file if you don't have one — React Router uses a built-in default), and installs
`express` + `@react-router/express`. Anything it can't safely auto-edit it prints
as a manual step. Then:

```sh
react-router dev                          # dev — WebSockets just work
react-router build && node server.js      # production
```

The pieces it sets up are described below.

### Dev — the Vite plugin

```ts
// vite.config.ts
import { reactRouter } from "@react-router/dev/vite";
import tsconfigPaths from "vite-tsconfig-paths";
import { wsRR } from "@rellity/ws-rr/vite";
import { defineConfig } from "vite";

export default defineConfig({
  plugins: [reactRouter(), tsconfigPaths(), wsRR()],
});
```

`react-router dev` boots a real Vite dev server, so `wsRR()` attaches its upgrade
handler there. WebSockets just work in dev — no custom server needed.

### Production — registration + a custom server

React Router only runs your ws module if it's in the server build, so import it
from the always-loaded server entry. The reference keeps it from being
tree-shaken (this is the analog of re-exporting `handle` from a SvelteKit
`hooks.server.ts`):

```ts
// app/entry.server.tsx (add to the top)
import { ws } from "~/ws.server";
if (!ws) throw new Error("ws.server failed to load");
```

`npx @rellity/ws-rr init` writes the `server.js` that serves your built app and
WebSockets on one port:

```js
// server.js — generated for you
import http from "node:http";
import express from "express";
import { createRequestHandler } from "@react-router/express";
import { attachWebSocketServer } from "@rellity/ws-rr/server";

const app = express();
app.use("/assets", express.static("build/client/assets", { immutable: true, maxAge: "1y" }));
app.use(express.static("build/client", { maxAge: "1h" }));

const build = await import("./build/server/index.js"); // evaluates entry.server -> registers routes
app.use(createRequestHandler({ build, mode: process.env.NODE_ENV }));

const server = http.createServer(app);
attachWebSocketServer(server);
server.listen(Number(process.env.PORT) || 3000);
```

```sh
react-router build
NODE_ENV=production node server.js
```

### Your routes

```ts
// app/ws.server.ts
import { wsRR, error } from "@rellity/ws-rr";

export const ws = new wsRR();

ws.on({
  path: "/ws/room/:id",
  // Runs at the HTTP upgrade, before the socket opens.
  // Return value becomes ctx.locals; throw to reject the handshake.
  upgrade: ({ cookies, params }) => {
    const user = authenticate(cookies.get("session"));
    if (!user) throw error(401);
    return { user, roomId: params.id };
  },
  // Runs once per connection. Attach listeners synchronously.
  handler: (ctx) => {
    ctx.subscribe(`room:${ctx.locals.roomId}`);
    ctx.on("message", (msg) => {
      ctx.publish(`room:${ctx.locals.roomId}`, { from: ctx.locals.user.name, ...msg.json() });
    });
    ctx.on("close", () => {
      /* cleanup */
    });
  },
});
```

In dev, `wsRR()` finds `app/ws.server.ts` automatically (override with
`wsRR({ server: 'app/…' })`). It also looks for `app/lib/ws.server.ts` and
`app/.server/ws.ts`.

## CLI

```
ws-rr init [options]      Wire your app for WebSockets

  --out <file>     Path for the generated server (default: server.js, root only)
  --force          Overwrite the server file if it already exists
  --no-ws-stub     Don't scaffold a starter app/ws.server.ts
  --no-patch       Don't edit vite config / entry.server (just print the steps)
  --no-install     Don't run the package manager to install server deps
  -h, --help       Show this help
```

`init` does the whole setup and is idempotent — re-running detects what's already
wired and skips it:

1. writes `server.js` (the `@react-router/express` server above)
2. scaffolds `app/ws.server.ts` if missing
3. inserts `wsRR()` into your vite config's `plugins` array
4. wires `app/entry.server.tsx` (generating it if absent) so routes register in
   the production build
5. installs `express` + `@react-router/express`

Use `--no-patch` / `--no-install` to opt out of the edits or the install and get
the steps printed instead.

## API

### `new wsRR<Send, Recv>(options?)`

| option      | default         | meaning                                                                                    |
| ----------- | --------------- | ------------------------------------------------------------------------------------------ |
| `origins`    | `'same-origin'` | Allowed `Origin`s at the handshake (CSWSH guard). Array to allowlist, `true` to allow any. |
| `heartbeat`  | `30000`         | Ping interval (ms) to drop dead connections. `false` to disable.                           |
| `maxPayload` | `1048576` (1 MiB) | Max inbound message size in bytes; a larger message closes the connection with `1009`.  |

`Send`/`Recv` are optional protocol types — see [Type safety](#type-safety).

### `ws.on({ path, upgrade?, handler })`

- `path` — supports `:params`, e.g. `/ws/room/:id` → `ctx.params.id`.
- `upgrade(ctx)` — optional. Gets `{ request, url, params, cookies }`. Return value
  becomes `ctx.locals` (its type is inferred). Throw `error(status)` (or anything
  with a numeric `status`) to reject before opening.
- `handler(ctx)` — runs once per connection.

### `ctx` (the connection)

```ts
ctx.id            // unique connection id
ctx.locals        // what upgrade() returned
ctx.params        // route params
ctx.request, ctx.url

ctx.on('message', (msg) => …)   // msg.text() / msg.json() / msg.raw / msg.isBinary
ctx.on('close', ({ code, reason }) => …)
ctx.on('error', (err) => …)

ctx.send(data)                   // string or object (object → JSON)
ctx.close(code?, reason?)
ctx.subscribe(channel)           // pub/sub
ctx.unsubscribe(channel)
ctx.publish(channel, data)       // to everyone else on the channel
ctx.raw                          // the underlying `ws` socket
```

### From anywhere in your server (`@rellity/ws-rr/server`)

```ts
import { publish, peers, attachWebSocketServer } from "@rellity/ws-rr/server";

publish("room:42", { type: "notice", text: "new post" }); // from a loader/action, cron…
for (const p of peers("room:42")) p.send(/* … */);
```

`attachWebSocketServer(httpServer, { rejectUnmatched? })` wires the upgrade
handler onto your server. `rejectUnmatched` defaults to `false` — an unmatched
upgrade is left for any other listener (so it never breaks a co-located Vite HMR
socket). Set it `true` on a server you fully own to reject unknown paths with a
`404`.

## Type safety

Define the protocol once, share it both ways:

```ts
// app/protocol.ts
export type ServerMessage =
  | { type: "welcome"; you: string; members: string[] }
  | { type: "chat"; from: string; text: string };
export type ClientMessage = { type: "say"; text: string };
```

```ts
// server: ctx.send only accepts ServerMessage; msg.json() is ClientMessage
const ws = new wsRR<ServerMessage, ClientMessage>();
```

```ts
// browser (@rellity/ws-rr/client): on() narrows by type; send() is constrained
import { wsRRClient } from "@rellity/ws-rr/client";
import type { ServerMessage, ClientMessage } from "~/protocol";

const socket = wsRRClient<ServerMessage, ClientMessage>("/ws/chat/lobby");
socket.on("welcome", (d) => d.members /* string[] */);
socket.on("chat", (d) => `${d.from}: ${d.text}`);
socket.send({ type: "say", text: "hi" }); // ✅
// socket.send({ type: 'nope' })            // ✗ compile error
```

The client auto-reconnects (exponential backoff), queues sends made before it's
connected, and dispatches incoming JSON by its `type`. Create it in the browser
(e.g. a React `useEffect`). Other methods: `onMessage(raw)`, `onOpen`, `onClose`,
`onError`, `sendRaw(string)`, `close()`, `connected`.

## Deployment

| target                                | supported                                            |
| ------------------------------------- | ---------------------------------------------------- |
| `react-router dev`                    | ✅ (the `wsRR()` Vite plugin)                        |
| custom Express server: `node server.js` | ✅ (generated by `ws-rr init`)                     |
| `react-router-serve`                  | ❌ (can't host WebSockets — use the custom server)   |
| serverless / edge                     | ❌ (can't hold a long-lived socket)                  |

Pub/sub is in-memory, sized for one process. Multi-process fan-out (Redis) is out
of scope.

## Example

A runnable anonymous chatroom (join/leave notifications, typed client, and a
React Router `action` that pushes to sockets via `publish()`) lives in
[`example/`](./example):

```sh
npm install        # at the repo root
npm run build      # build ws-rr
cd example && npm install
npm run dev        # react-router dev — open two tabs at the printed URL
```

`npm test` in `example/` builds and runs an integration suite against the real
production server (`node server.js`).

## License

MIT
