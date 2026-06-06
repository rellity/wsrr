/**
 * Compile-time type-safety assertions. This file is checked by `npm run
 * typecheck`. Each `@ts-expect-error` must error — if the type system stops
 * catching the mistake, tsc reports an "unused directive" and the check fails.
 * Positive lines (no directive) must compile cleanly.
 */
import { wsRR } from '../src/index.js';
import { wsRRClient } from '../src/client.js';

type ServerMessage =
  | { type: 'welcome'; name: string }
  | { type: 'chat'; from: string; text: string };

type ClientMessage =
  | { type: 'say'; text: string }
  | { type: 'setName'; name: string };

// ----------------------------------------------------------------------------
// Server side
// ----------------------------------------------------------------------------
const ws = new wsRR<ServerMessage, ClientMessage>();

ws.on({
  path: '/ws/room/:id',
  upgrade: ({ params }) => ({ roomId: params.id }),
  handler: (ctx) => {
    // locals inferred from upgrade's return
    const room: string = ctx.locals.roomId;
    void room;

    // send accepts valid server->client messages
    ctx.send({ type: 'welcome', name: 'alice' });
    ctx.send({ type: 'chat', from: 'a', text: 'hi' });

    // @ts-expect-error 'welcome' requires a `name`
    ctx.send({ type: 'welcome' });

    // @ts-expect-error 'nope' is not a ServerMessage
    ctx.send({ type: 'nope' });

    // @ts-expect-error a client message is not a valid server send
    ctx.send({ type: 'say', text: 'x' });

    ctx.on('message', (msg) => {
      const m = msg.json(); // typed as ClientMessage
      if (m.type === 'say') {
        const text: string = m.text;
        void text;
      }
      // @ts-expect-error not every ClientMessage has `text`
      void m.text;
    });
  },
});

// @ts-expect-error locals.roomId is a string, not a number
ws.on({ path: '/x', upgrade: () => ({ roomId: '1' }), handler: (ctx) => assignNumber(ctx.locals.roomId) });
function assignNumber(_n: number): void { }

// ----------------------------------------------------------------------------
// Client side
// ----------------------------------------------------------------------------
const socket = wsRRClient<ServerMessage, ClientMessage>('/ws/room/42');

socket.on('welcome', (data) => {
  const name: string = data.name; // narrowed to the welcome variant
  void name;
  // @ts-expect-error the welcome variant has no `from`
  void data.from;
});

socket.on('chat', (data) => {
  const text: string = data.text;
  void text;
});

// @ts-expect-error 'bogus' is not a ServerMessage type
socket.on('bogus', () => { });

// send only accepts client->server messages
socket.send({ type: 'say', text: 'hi' });
socket.send({ type: 'setName', name: 'bob' });

// @ts-expect-error missing `text`
socket.send({ type: 'say' });

// @ts-expect-error 'welcome' is a server message, not a client message
socket.send({ type: 'welcome', name: 'x' });

// ----------------------------------------------------------------------------
// Regression: interface-based protocols (interfaces lack an implicit index
// signature, so the generic bound must be `{ type: string }`, not `MessageLike`).
// ----------------------------------------------------------------------------
interface PingMessage {
  type: 'ping';
  at: number;
}
interface PongMessage {
  type: 'pong';
  at: number;
}

const iws = new wsRR<PingMessage, PongMessage>();
iws.on({
  path: '/i',
  handler: (ctx) => {
    ctx.send({ type: 'ping', at: 1 });
    ctx.on('message', (msg) => {
      const at: number = msg.json().at;
      void at;
    });
  },
});

const iclient = wsRRClient<PingMessage, PongMessage>('ws://localhost/i');
iclient.on('ping', (data) => {
  const at: number = data.at;
  void at;
});
iclient.send({ type: 'pong', at: 2 });

export { };
