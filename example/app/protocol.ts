// The chat protocol — imported by BOTH the server (app/ws.server.ts) and the
// browser client (app/routes/home.tsx). One source of truth, so a change here is
// a type error on whichever side doesn't match.

/** Messages the server sends to the browser. */
export type ServerMessage =
  | { type: 'welcome'; you: string; members: string[] }
  | { type: 'joined'; name: string }
  | { type: 'left'; name: string }
  | { type: 'chat'; from: string; text: string };

/** Messages the browser sends to the server. */
export type ClientMessage = { type: 'say'; text: string };
