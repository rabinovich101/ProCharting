FROM node:22-bookworm-slim AS deps

WORKDIR /workspace/services/alerts
COPY services/alerts/package.json services/alerts/package-lock.json ./
RUN npm ci

FROM node:22-bookworm-slim AS build

WORKDIR /workspace
# NodeNext uses the nearest package manifest to decide ESM or CommonJS. The root manifest is
# "type": "module"; app/procharts/package.json is not, so it is deliberately left out and the two
# shared app files below compile as ESM under the root one.
COPY package.json ./package.json
COPY --from=deps /workspace/services/alerts/node_modules ./node_modules
COPY services/alerts/package.json services/alerts/tsconfig.json ./services/alerts/
COPY services/graceful-shutdown.ts ./services/graceful-shutdown.ts
COPY services/alerts/src ./services/alerts/src
COPY services/market-data/package.json ./services/market-data/package.json
COPY services/market-data/src ./services/market-data/src
COPY services/scanner/package.json ./services/scanner/package.json
COPY services/scanner/src/leader-lock.ts ./services/scanner/src/leader-lock.ts
COPY app/procharts/features/chart/lib/chart-alerts.ts ./app/procharts/features/chart/lib/chart-alerts.ts
COPY app/procharts/features/chart/lib/chart-alert-lines.ts ./app/procharts/features/chart/lib/chart-alert-lines.ts
COPY app/procharts/features/chart/lib/bar-index.ts ./app/procharts/features/chart/lib/bar-index.ts
COPY app/procharts/features/chart/lib/timeframes.ts ./app/procharts/features/chart/lib/timeframes.ts
COPY app/procharts/lib/market-breadth.ts ./app/procharts/lib/market-breadth.ts
WORKDIR /workspace/services/alerts
# tsc exits 0 even when it emits a shared source as CommonJS; importing the compiled shared files
# fails the build instead of the container start. index.js is not imported: it starts the service.
RUN npm run build && \
    node --input-type=module -e \
      "const alerts = await import('./dist/app/procharts/features/chart/lib/chart-alerts.js'); if (typeof alerts.shouldTriggerChartAlert !== 'function') throw new Error('Compiled chart-alerts ESM export is missing.'); const evaluate = await import('./dist/services/alerts/src/evaluate.js'); if (typeof evaluate.AlertEvaluator !== 'function') throw new Error('Compiled evaluator ESM export is missing.'); const leader = await import('./dist/services/scanner/src/leader-lock.js'); if (typeof leader.ScannerWorkerLeader !== 'function') throw new Error('Compiled leader lock ESM export is missing.');"

FROM node:22-bookworm-slim AS runtime-deps

WORKDIR /app
COPY services/alerts/package.json services/alerts/package-lock.json ./
RUN npm ci --omit=dev

FROM node:22-bookworm-slim AS runtime

WORKDIR /app
ARG GIT_SHA="0000000000000000000000000000000000000000"
LABEL org.opencontainers.image.revision="$GIT_SHA"
ENV NODE_ENV=production
ENV PORT=8097

COPY --from=runtime-deps /app/node_modules ./node_modules
COPY --from=build /workspace/services/alerts/dist ./dist
COPY services/alerts/package.json ./

USER node

EXPOSE 8097

CMD ["node", "dist/services/alerts/src/index.js"]
