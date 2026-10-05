FROM node:22-bookworm-slim

RUN apt-get update && apt-get install --yes --no-install-recommends systemd \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY services/observability/package.json ./
COPY services/observability/src ./src
COPY services/observability/service-registry.json ./service-registry.json
ENV NODE_ENV=production
EXPOSE 8096
# Root can read the daemon socket and host journal mounts. The collector is isolated from the app,
# has no mutation API, and runs read-only with every Linux capability dropped by its deployment.
HEALTHCHECK --interval=10s --timeout=3s --retries=3 CMD node -e "fetch('http://127.0.0.1:8096/health',{signal:AbortSignal.timeout(2000)}).then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"
CMD ["node", "src/index.mjs"]
