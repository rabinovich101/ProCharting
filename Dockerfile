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

# Next inlines every NEXT_PUBLIC_* value into the bundles at build time, so these
# must be present HERE, not at run time. Left empty the image still builds and
# serves, but the browser Supabase client is null and the UI reports that
# accounts are not connected — a green build with dead auth. The release
# workflow asserts they are non-empty; local evaluation builds may omit them.
ARG NEXT_PUBLIC_SUPABASE_URL=""
ARG NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=""
ARG NEXT_PUBLIC_SUPABASE_ANON_KEY=""
ENV NEXT_PUBLIC_SUPABASE_URL=$NEXT_PUBLIC_SUPABASE_URL
ENV NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY=$NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY
ENV NEXT_PUBLIC_SUPABASE_ANON_KEY=$NEXT_PUBLIC_SUPABASE_ANON_KEY

# Build-time, not run-time. `rewrites()` is evaluated during `next build` and its
# destinations are frozen into .next/routes-manifest.json, so setting this on the
# running container changes nothing — the /auth/v1, /rest/v1, /storage/v1 and
# /realtime/v1 proxies would keep pointing wherever the build left them. It is
# carried into the runtime stage as well so /api/ready probes the same address
# the manifest actually uses, instead of reporting a green it cannot vouch for.
ARG PROCHARTS_SUPABASE_PROXY_TARGET="http://127.0.0.1:8000"
ENV PROCHARTS_SUPABASE_PROXY_TARGET=$PROCHARTS_SUPABASE_PROXY_TARGET

RUN npm run build

FROM node:22-bookworm-slim AS runtime

WORKDIR /app
ENV HOSTNAME=0.0.0.0
ENV NEXT_TELEMETRY_DISABLED=1
ENV NODE_ENV=production
ENV PORT=3000

# `.dockerignore` excludes `.git`, so the image cannot derive its own commit.
# The deploy compares this against /api/health to prove the traffic cutover
# landed on the new container instead of re-probing the old one.
ARG GIT_SHA="unknown"
ENV PROCHARTS_BUILD_SHA=$GIT_SHA

# Same value the build baked into routes-manifest.json. Deployments must not
# override this at run time: the rewrites would not follow, and /api/ready would
# then vouch for a gateway the proxies are not using.
ARG PROCHARTS_SUPABASE_PROXY_TARGET="http://127.0.0.1:8000"
ENV PROCHARTS_SUPABASE_PROXY_TARGET=$PROCHARTS_SUPABASE_PROXY_TARGET

# `output: "standalone"` emits a traced server plus a minimal node_modules, so
# the image no longer carries the full dependency tree. `outputFileTracingRoot`
# is the monorepo root, so the tree inside .next/standalone mirrors the repo
# layout and the server entrypoint is nested at app/procharts/server.js.
COPY --from=build /app/app/procharts/.next/standalone ./
# Static assets and public files are deliberately excluded from the standalone
# trace and must be copied alongside it.
COPY --from=build /app/app/procharts/.next/static ./app/procharts/.next/static
COPY --from=build /app/app/procharts/public ./app/procharts/public
# `lib/scannerReport.server.ts` reads these TTFs through a runtime
# `path.join(process.cwd(), 'node_modules', ...)`, which static file tracing
# cannot follow, so the package is dropped from the standalone output and the
# PDF export route throws ENOENT at module load. Copy it explicitly.
COPY --from=build /app/app/procharts/node_modules/dejavu-fonts-ttf ./app/procharts/node_modules/dejavu-fonts-ttf

# Fail the build rather than ship an image whose PDF export 500s. The standalone
# server sets cwd to app/procharts, so this is the exact path that route resolves.
RUN test -f ./app/procharts/node_modules/dejavu-fonts-ttf/ttf/DejaVuSans.ttf \
  && test -f ./app/procharts/node_modules/dejavu-fonts-ttf/ttf/DejaVuSans-Bold.ttf \
  && test -d ./app/procharts/node_modules/pdfkit

USER node

EXPOSE 3000

HEALTHCHECK --interval=10s --timeout=3s --start-period=30s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3000/api/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "app/procharts/server.js"]
