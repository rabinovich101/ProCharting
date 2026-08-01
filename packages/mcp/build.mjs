import { chmod } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { build } from 'esbuild';

const here = path.dirname(fileURLToPath(import.meta.url));
const appRoot = path.resolve(here, '../../TEST/binance-chart-test');
const shim = (name) => path.join(here, 'src/shims', name);

// Resolve the Next app's '@/' imports into TEST/binance-chart-test, replacing
// Next-only modules ('server-only', Redis cache) with standalone shims.
const appAliasPlugin = {
  name: 'app-alias',
  setup(buildContext) {
    buildContext.onResolve({ filter: /^server-only$/ }, () => ({
      path: shim('server-only.ts'),
    }));
    buildContext.onResolve({ filter: /^@\/lib\/redis-cache$/ }, () => ({
      path: shim('redis-cache.ts'),
    }));
    buildContext.onResolve({ filter: /^@\// }, (args) => ({
      path: path.join(appRoot, `${args.path.slice(2)}.ts`),
    }));
  },
};

const outfile = path.join(here, 'dist/index.js');

await build({
  entryPoints: [path.join(here, 'src/index.ts')],
  bundle: true,
  platform: 'node',
  target: 'node18',
  format: 'esm',
  outfile,
  banner: { js: '#!/usr/bin/env node' },
  plugins: [appAliasPlugin],
  // Shared sources under TEST/binance-chart-test import '@modelcontextprotocol/sdk'.
  // Resolve those from this package's own node_modules so the bundle also builds
  // where the Next app's dependencies are not installed (CI root pnpm install).
  nodePaths: [path.join(here, 'node_modules'), path.join(here, '../../node_modules')],
  logLevel: 'info',
});

await chmod(outfile, 0o755);
