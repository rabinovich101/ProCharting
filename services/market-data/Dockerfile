FROM node:22-bookworm-slim AS deps

WORKDIR /workspace/services/market-data
COPY services/market-data/package.json services/market-data/package-lock.json ./
RUN npm ci

FROM node:22-bookworm-slim AS build

WORKDIR /workspace
COPY --from=deps /workspace/services/market-data/node_modules ./services/market-data/node_modules
COPY services/market-data/package.json services/market-data/tsconfig.json ./services/market-data/
COPY services/market-data/src ./services/market-data/src
COPY services/market-data/scripts/copy-build-assets.mjs ./services/market-data/scripts/
COPY services/market-data/symbols ./services/market-data/symbols
COPY packages/proscript/src ./packages/proscript/src
WORKDIR /workspace/services/market-data
RUN npm run build

FROM node:22-bookworm-slim AS runtime-deps

WORKDIR /app
COPY services/market-data/package.json services/market-data/package-lock.json ./
RUN npm ci --omit=dev

FROM node:22-bookworm-slim AS runtime

WORKDIR /app
ENV NODE_ENV=production
ENV PORT=8080

COPY --from=runtime-deps /app/node_modules ./node_modules
COPY --from=build /workspace/services/market-data/dist ./dist
COPY services/market-data/package.json ./

EXPOSE 8080

CMD ["node", "dist/services/market-data/src/index.js"]
