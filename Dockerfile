FROM node:24-bookworm-slim AS builder

WORKDIR /app

COPY package.json package-lock.json* ./
RUN npm ci

COPY tsconfig.json vite.config.ts ./
COPY src ./src
COPY web ./web
COPY extension ./extension
COPY scripts ./scripts
RUN npm run build

FROM node:24-bookworm-slim AS runtime

ENV DEBIAN_FRONTEND=noninteractive
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates \
    curl \
    tzdata \
  && rm -rf /var/lib/apt/lists/*

WORKDIR /app

COPY package.json package-lock.json* ./
RUN npm ci --omit=dev && npm cache clean --force

COPY --from=builder /app/dist ./dist
COPY --from=builder /app/extension ./extension

ARG VANTAGE_REVISION=unknown
LABEL org.opencontainers.image.source="https://github.com/JhinxDev/vantage"
LABEL org.opencontainers.image.description="Self-hosted Amazon & eBay deal tracker with companion browser sync, anti-mediocre deal scoring, keyword radar, and Discord alerts"
LABEL org.opencontainers.image.licenses="MIT"
LABEL org.opencontainers.image.revision="${VANTAGE_REVISION}"

ENV NODE_ENV=production
ENV VANTAGE_HOST=0.0.0.0
ENV VANTAGE_PORT=4720
ENV VANTAGE_DATA_DIR=/data
ENV VANTAGE_REVISION="${VANTAGE_REVISION}"

VOLUME ["/data"]
EXPOSE 4720

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 CMD curl -fsS http://127.0.0.1:4720/api/health || exit 1

CMD ["node", "dist/server/cli.js", "serve"]
