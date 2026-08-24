FROM node:22-bookworm-slim AS deps

WORKDIR /workspace/services/scanner
COPY services/scanner/package.json services/scanner/package-lock.json ./
RUN npm ci

FROM node:22-bookworm-slim AS build

WORKDIR /workspace
COPY --from=deps /workspace/services/scanner/node_modules ./services/scanner/node_modules
COPY services/scanner/package.json services/scanner/tsconfig.json ./services/scanner/
COPY services/scanner/src ./services/scanner/src
COPY packages/scanner-core/src ./packages/scanner-core/src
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
ENV NODE_ENV=production
ENV PORT=8090

COPY --from=runtime-deps /app/node_modules ./node_modules
COPY --from=build /workspace/services/scanner/dist ./dist
COPY services/scanner/package.json ./

EXPOSE 8090

CMD ["node", "dist/services/scanner/src/index.js"]
