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
RUN npm run build && \
    node --input-type=module -e \
      "const core = await import('./dist/packages/scanner-core/src/index.js'); if (typeof core.applyScannerQuery !== 'function') throw new Error('Compiled scanner-core ESM export is missing.');"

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
