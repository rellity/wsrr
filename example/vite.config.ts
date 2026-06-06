import { reactRouter } from '@react-router/dev/vite';
import tsconfigPaths from 'vite-tsconfig-paths';
import { defineConfig } from 'vite';
import { wsRR } from '@rellity/ws-rr/vite';

export default defineConfig({
  // `react-router dev` boots a real Vite dev server, so wsRR() attaches its
  // upgrade handler there and you get WebSockets in dev with no custom server.
  // (Production uses server.js — React Router has no build-target adapter.)
  // @ts-ignore — React Router's config type is very incomplete and doesn't include
  plugins: [wsRR(), reactRouter(), tsconfigPaths()],
  server: { port: 5180, strictPort: true },
});
