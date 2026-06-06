import { wsRR } from '@rellity/ws-rr';

// Your WebSocket routes. Inside a handler: ctx.on('message' | 'close' | 'error'),
// ctx.send(), and ctx.subscribe()/ctx.publish() for pub/sub. Add message types
// for end-to-end type safety: new wsRR<ServerMessage, ClientMessage>().
export const ws = new wsRR();

ws.on({
  path: '/ws/echo',
  handler: (ctx) => {
    ctx.send({ type: 'welcome' });
    ctx.on('message', (msg) => ctx.send({ type: 'echo', data: msg.text() }));
  },
});
