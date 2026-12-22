# Cinehound — multi-provider film & TV stream finder.
# Runs the full Node server (worker_threads pool) on any container host.
FROM node:22-alpine

ENV NODE_ENV=production \
    PORT=8080 \
    PROVIDER_CONCURRENCY=2 \
    PROVIDER_TIMEOUT_MS=28000 \
    WORKER_HEAP_MB=128

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY server.js worker.js providers-manifest.json ./
COPY providers ./providers
COPY ui ./ui

EXPOSE 8080

USER node

CMD ["node", "server.js"]
