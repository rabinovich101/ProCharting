FROM node:22-bookworm-slim AS deps

WORKDIR /app/app/procharts

COPY app/procharts/package.json app/procharts/package-lock.json ./
RUN npm ci

FROM node:22-bookworm-slim AS build

WORKDIR /app/app/procharts
ENV NEXT_TELEMETRY_DISABLED=1

COPY --from=deps /app/app/procharts/node_modules ./node_modules
COPY app/procharts ./
COPY packages/proscript /app/packages/proscript
# `lib/indicators.ts` and `lib/scanner*.ts` re-export this package by relative path, so the build
# fails without it exactly as it would without proscript.
COPY packages/scanner-core /app/packages/scanner-core
RUN npm run build

FROM node:22-bookworm-slim AS runtime

WORKDIR /app
ENV HOSTNAME=0.0.0.0
ENV NEXT_TELEMETRY_DISABLED=1
ENV NODE_ENV=production
ENV PORT=3000

COPY --from=build /app/app/procharts/.next ./.next
COPY --from=build /app/app/procharts/node_modules ./node_modules
COPY --from=build /app/app/procharts/next.config.ts ./next.config.ts
COPY --from=build /app/app/procharts/package.json ./package.json
COPY --from=build /app/app/procharts/public ./public

EXPOSE 3000

CMD ["npm", "run", "start", "--", "--hostname", "0.0.0.0", "--port", "3000"]
