FROM node:22-bookworm-slim AS deps

WORKDIR /workspace/services/market-data
COPY services/market-data/package.json services/market-data/package-lock.json ./
RUN npm ci

FROM node:22-bookworm-slim AS build

WORKDIR /workspace
COPY package.json ./package.json
COPY --from=deps /workspace/services/market-data/node_modules ./services/market-data/node_modules
COPY services/market-data/package.json services/market-data/tsconfig.json ./services/market-data/
COPY services/graceful-shutdown.ts ./services/graceful-shutdown.ts
COPY services/market-data/src ./services/market-data/src
COPY services/market-data/scripts/copy-build-assets.mjs ./services/market-data/scripts/
COPY services/market-data/symbols ./services/market-data/symbols
COPY packages/proscript/src ./packages/proscript/src
WORKDIR /workspace/services/market-data
RUN npm run build && \
    node --input-type=module -e \
      "const module = await import('./dist/packages/proscript/src/index.js'); if (typeof module.compileProScript !== 'function') throw new Error('Compiled ProScript ESM export is missing.');"

FROM node:22-bookworm-slim AS runtime-deps

WORKDIR /app
COPY services/market-data/package.json services/market-data/package-lock.json ./
RUN npm ci --omit=dev

FROM node:22-bookworm-slim AS runtime

WORKDIR /app
ARG GIT_SHA="0000000000000000000000000000000000000000"
LABEL org.opencontainers.image.revision="$GIT_SHA"
ENV NODE_ENV=production
ENV PORT=8080

COPY --from=runtime-deps /app/node_modules ./node_modules
COPY --from=build /workspace/services/market-data/dist ./dist
COPY services/market-data/package.json ./

USER node

EXPOSE 8080

CMD ["node", "dist/services/market-data/src/index.js"]
