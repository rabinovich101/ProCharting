FROM node:22-bookworm-slim AS deps

WORKDIR /workspace/services/data-quality
COPY services/data-quality/package.json services/data-quality/package-lock.json ./
RUN npm ci

FROM node:22-bookworm-slim AS build

WORKDIR /workspace
# NodeNext uses the nearest package manifest to preserve shared sources as ESM.
COPY package.json ./package.json
COPY --from=deps /workspace/services/data-quality/node_modules ./node_modules
COPY services/data-quality/package.json services/data-quality/tsconfig.json ./services/data-quality/
COPY services/graceful-shutdown.ts ./services/graceful-shutdown.ts
# The logger redacts error messages with the collector's shared rules.
COPY services/observability/src/redaction.mjs ./services/observability/src/redaction.mjs
COPY services/data-quality/src ./services/data-quality/src
COPY services/market-data/package.json ./services/market-data/package.json
COPY services/market-data/src ./services/market-data/src
COPY services/scanner/package.json ./services/scanner/package.json
COPY services/scanner/src ./services/scanner/src
COPY packages/scanner-core/src ./packages/scanner-core/src
WORKDIR /workspace/services/data-quality
# tsc exits 0 even when it emits the shared sources as CommonJS (root package.json without
# "type": "module"), and `npm test` runs the sources, not dist/. Importing the compiled shared
# files fails the build instead of the container start. index.js is not imported: it starts the
# server.
RUN npm run build && \
    node --input-type=module -e \
      "const shutdown = await import('./dist/services/graceful-shutdown.js'); if (typeof shutdown.runGracefulShutdown !== 'function') throw new Error('Compiled graceful-shutdown ESM export is missing.'); const core = await import('./dist/packages/scanner-core/src/index.js'); if (typeof core.parseScannerTrendlineOptions !== 'function') throw new Error('Compiled scanner-core ESM export is missing.'); const logger = await import('./dist/services/data-quality/src/logger.js'); if (typeof logger.errorMessage !== 'function') throw new Error('Compiled logger or its shared redaction is missing.');"

FROM node:22-bookworm-slim AS runtime-deps

WORKDIR /app
COPY services/data-quality/package.json services/data-quality/package-lock.json ./
RUN npm ci --omit=dev

FROM node:22-bookworm-slim AS runtime

WORKDIR /app
ARG GIT_SHA="0000000000000000000000000000000000000000"
LABEL org.opencontainers.image.revision="$GIT_SHA"
ENV NODE_ENV=production
ENV PORT=8095

COPY --from=runtime-deps /app/node_modules ./node_modules
COPY --from=build /workspace/services/data-quality/dist ./dist
COPY services/data-quality/package.json ./

USER node

EXPOSE 8095

CMD ["node", "dist/services/data-quality/src/index.js"]
