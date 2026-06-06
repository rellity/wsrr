import { type RouteConfig, index, route } from '@react-router/dev/routes';

export default [
  index('routes/home.tsx'),
  // A resource route whose `action` pushes a message to WebSocket clients via
  // `publish()` — proof that the ws-rr registry is reachable from React Router's
  // own server graph (loaders/actions), not just the upgrade handler.
  route('announce', 'routes/announce.tsx'),
  // Exposes ws.server's close-witness counter for the async-close regression test.
  route('closed-count', 'routes/closed-count.tsx'),
] satisfies RouteConfig;
