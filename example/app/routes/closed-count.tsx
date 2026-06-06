import { closedDuringAwaitCount } from '~/ws.server';

// Resource route (no UI) that exposes the witness counter from ws.server, so the
// integration test can observe that a close arriving during an async handler's
// await still reached a late-attached close listener.
export function loader() {
  return Response.json({ count: closedDuringAwaitCount() });
}
