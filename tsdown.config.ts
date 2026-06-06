import { defineConfig } from 'tsdown';

export default defineConfig({
  entry: ['src/index.ts', 'src/vite.ts', 'src/server.ts', 'src/client.ts', 'src/cli.ts'],
  format: ['esm'],
  target: 'node18',
  dts: true,
  clean: true,
  sourcemap: true,
  deps: {
    // `vite` is a dev-only peer (type-only in the plugin) — keep it external.
    // `ws` is intentionally NOT listed here: it's a devDependency, so tsdown
    // bundles it (runtime + inlined types) and consumers never install it.
    neverBundle: ['vite'],
  },
});
