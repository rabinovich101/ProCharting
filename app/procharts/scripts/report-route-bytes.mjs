// Per-route client JS weight, read straight out of the build manifests.
//
// `next build` prints "First Load JS" but rounds it and folds shared chunks into
// one line, which hides the thing this pass is measuring: how much of a route's
// payload is one un-split chunk. This walks app-build-manifest.json instead, so a
// dialog moving into its own lazy chunk shows up as the route getting lighter.
//
//   node scripts/report-route-bytes.mjs                 # print the table
//   node scripts/report-route-bytes.mjs --json          # machine-readable
//   node scripts/report-route-bytes.mjs --save baseline.json
//   node scripts/report-route-bytes.mjs --against baseline.json
//
// Sizes are on-disk bytes (post-minify, pre-gzip).

import { readFileSync, writeFileSync, statSync, existsSync } from 'node:fs';
import { join, dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const APP_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const NEXT_DIR = join(APP_ROOT, '.next');
const MANIFEST = join(NEXT_DIR, 'app-build-manifest.json');

const fileSize = (relativePath) => {
  const absolute = join(NEXT_DIR, relativePath);
  return existsSync(absolute) ? statSync(absolute).size : 0;
};

/** @returns {{route: string, total: number, js: number, css: number, largestChunk: {file: string, size: number}, fileCount: number}[]} */
const collectRoutes = () => {
  if (!existsSync(MANIFEST)) {
    throw new Error(`No build manifest at ${MANIFEST}. Run \`pnpm run build\` first.`);
  }

  const manifest = JSON.parse(readFileSync(MANIFEST, 'utf8'));

  return Object.entries(manifest.pages)
    .map(([route, files]) => {
      let js = 0;
      let css = 0;
      let largestChunk = { file: '', size: 0 };

      for (const file of files) {
        const size = fileSize(file);
        if (file.endsWith('.css')) css += size;
        else js += size;
        if (size > largestChunk.size) largestChunk = { file, size };
      }

      return { route, total: js + css, js, css, largestChunk, fileCount: files.length };
    })
    .sort((left, right) => right.js - left.js);
};

const kb = (bytes) => `${(bytes / 1024).toFixed(0)} KB`;

// Signed delta, so a regression reads as "+40 KB" without squinting at the sign.
const delta = (current, previous) => {
  if (previous === undefined) return 'new';
  const difference = current - previous;
  if (difference === 0) return '—';
  return `${difference > 0 ? '+' : '-'}${(Math.abs(difference) / 1024).toFixed(0)} KB`;
};

const routes = collectRoutes();
const argv = process.argv.slice(2);

if (argv.includes('--json')) {
  console.log(JSON.stringify(routes, null, 2));
  process.exit(0);
}

const saveIndex = argv.indexOf('--save');
if (saveIndex !== -1) {
  const target = argv[saveIndex + 1];
  if (!target) throw new Error('--save needs a file path');
  writeFileSync(target, `${JSON.stringify(routes, null, 2)}\n`);
  console.log(`Saved ${routes.length} routes to ${target}`);
}

const againstIndex = argv.indexOf('--against');
/** @type {Map<string, {js: number, css: number}>} */
let baseline = new Map();
if (againstIndex !== -1) {
  const target = argv[againstIndex + 1];
  if (!target) throw new Error('--against needs a file path');
  baseline = new Map(
    JSON.parse(readFileSync(target, 'utf8')).map((entry) => [entry.route, entry]),
  );
}

const comparing = baseline.size > 0;
const header = comparing
  ? ['JS', 'Δ JS', 'CSS', 'files', 'largest chunk', 'route']
  : ['JS', 'CSS', 'files', 'largest chunk', 'route'];
console.log(header.join('\t'));

for (const route of routes) {
  const previous = baseline.get(route.route);
  const cells = [
    kb(route.js),
    ...(comparing ? [delta(route.js, previous?.js)] : []),
    kb(route.css),
    String(route.fileCount),
    kb(route.largestChunk.size),
    route.route,
  ];
  console.log(cells.join('\t'));
}

const totalJs = routes.reduce((sum, route) => sum + route.js, 0);
console.log(`\n${routes.length} routes, ${kb(totalJs)} of JS across all entrypoints.`);
