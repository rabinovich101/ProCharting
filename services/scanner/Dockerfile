FROM node:22-bookworm-slim AS deps

WORKDIR /workspace/services/scanner
COPY services/scanner/package.json services/scanner/package-lock.json ./
RUN npm ci

FROM node:22-bookworm-slim AS build

WORKDIR /workspace
# The repo root package.json must be present before tsc runs. Under `module: NodeNext` the emit
# format of every file is decided by the nearest package.json, and `packages/scanner-core` has none
# of its own (it is a plain source folder, like `packages/proscript`). Without this the package's
# files fall back to CommonJS while the service's emit ESM, and the image fails at first import.
COPY package.json ./package.json
COPY --from=deps /workspace/services/scanner/node_modules ./services/scanner/node_modules
COPY services/scanner/package.json services/scanner/tsconfig.json ./services/scanner/
COPY services/graceful-shutdown.ts ./services/graceful-shutdown.ts
COPY services/scanner/src ./services/scanner/src
COPY packages/scanner-core/src ./packages/scanner-core/src
COPY packages/proscript/src ./packages/proscript/src
WORKDIR /workspace/services/scanner
# The second check runs one calculation through the compiled worker-thread pool. A missing or
# broken worker entry leaves /health and scans green while every snapshot job fails, so it has to
# fail the build instead.
RUN npm run build && \
    node --input-type=module -e \
      "const core = await import('./dist/packages/scanner-core/src/index.js'); if (typeof core.applyScannerQuery !== 'function') throw new Error('Compiled scanner-core ESM export is missing.');" && \
    node --input-type=module -e \
      "const { SnapshotCalculationPool } = await import('./dist/services/scanner/src/snapshot-calculation-pool.js'); const { calculateSnapshotMetrics } = await import('./dist/services/scanner/src/snapshot-calculation.js'); const candles = [0, 1].map((day) => ({ time: Date.UTC(2024, 0, 2 + day), open: 10, high: 11 + day, low: 9, close: 10.5 + day, volume: 100 })); const request = { candles, venue: 'stocks', interval: '1d', metricBars: 1000, usSession: false, isCompleteVwapHistory: true, trendlineOptions: [], volumeZoneOptions: [], studies: [] }; const pool = new SnapshotCalculationPool(1, 1); const guard = setTimeout(() => { console.error('Snapshot calculation worker did not answer within 30 s.'); process.exit(1); }, 30000); try { const metrics = await pool.calculate(request); if (metrics?.close !== 11.5 || JSON.stringify(metrics) !== JSON.stringify(calculateSnapshotMetrics(request))) throw new Error('Compiled snapshot calculation worker returned a wrong result.'); console.log('snapshot calculation worker ok: close ' + metrics.close + ', ' + Object.keys(metrics.values).length + ' values'); } finally { clearTimeout(guard); await pool.close(); }"

FROM node:22-bookworm-slim AS runtime-deps

WORKDIR /app
COPY services/scanner/package.json services/scanner/package-lock.json ./
RUN npm ci --omit=dev

FROM node:22-bookworm-slim AS runtime

WORKDIR /app
ARG GIT_SHA="0000000000000000000000000000000000000000"
LABEL org.opencontainers.image.revision="$GIT_SHA"
ENV NODE_ENV=production
ENV PORT=8090

COPY --from=runtime-deps /app/node_modules ./node_modules
COPY --from=build /workspace/services/scanner/dist ./dist
COPY services/scanner/package.json ./

USER node

EXPOSE 8090

CMD ["node", "dist/services/scanner/src/index.js"]
