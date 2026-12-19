FROM node:24-bookworm-slim AS base
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates && rm -rf /var/lib/apt/lists/* && npm install -g pnpm@10.34.5
WORKDIR /app
COPY --chown=node:node . .
RUN mkdir -p /data/files /data/git && chown node:node /app /data/files /data/git
USER node
RUN pnpm install --frozen-lockfile --ignore-scripts && pnpm generate
# Set by the release workflow; source builds report "dev". Kept after the install so changing
# the version doesn't reinstall dependencies. GET /api/v1/version reports these values.
ARG DEVDRIVE_VERSION=dev
ARG DEVDRIVE_COMMIT=unknown
ENV DEVDRIVE_VERSION=$DEVDRIVE_VERSION DEVDRIVE_COMMIT=$DEVDRIVE_COMMIT
LABEL org.opencontainers.image.source=https://github.com/owenqwenstarsky/devdrive

FROM base AS worker
# Videos (the YouTube archive): ffmpeg merges and tags downloads, gpgv checks the signature on tool
# updates, and yt-dlp is the official standalone build at a pinned version, checked against its
# published SHA-256. The worker keeps newer versions it verified itself in /data/tools (the tools
# volume); see apps/worker/src/youtube/tools.ts and docs/self-hosting/youtube.md.
USER root
ARG TARGETARCH
ARG YT_DLP_VERSION=2026.11.23
ARG YT_DLP_SHA256_AMD64=249ddb058234276bc449b9cd9492aad9f133bda5923c61a9e39983ae114ef17d
ARG YT_DLP_SHA256_ARM64=fb847a2e4a9ddc8cf5fcfb4bb7f42ba8969ecf72068def0278074f9d300bd13c
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg gpgv && rm -rf /var/lib/apt/lists/*
RUN set -eu; \
  arch="${TARGETARCH:-$(dpkg --print-architecture)}"; \
  case "$arch" in \
    amd64) asset=yt-dlp_linux; sum="$YT_DLP_SHA256_AMD64" ;; \
    arm64) asset=yt-dlp_linux_aarch64; sum="$YT_DLP_SHA256_ARM64" ;; \
    *) echo "yt-dlp has no standalone build for $arch" >&2; exit 1 ;; \
  esac; \
  mkdir -p /opt/yt-dlp; \
  node -e "fetch(process.argv[1]).then(async (r) => { if (!r.ok) throw new Error('HTTP ' + r.status); require('node:fs').writeFileSync(process.argv[2], Buffer.from(await r.arrayBuffer())) })" \
    "https://github.com/yt-dlp/yt-dlp/releases/download/$YT_DLP_VERSION/$asset" /opt/yt-dlp/yt-dlp; \
  echo "$sum  /opt/yt-dlp/yt-dlp" | sha256sum -c -; \
  chmod 755 /opt/yt-dlp/yt-dlp; \
  cp /app/docker/yt-dlp-signing-key.asc /opt/yt-dlp/signing-key.asc; \
  mkdir -p /data/tools; \
  chown node:node /data/tools
ENV YT_DLP_VERSION=$YT_DLP_VERSION
USER node
CMD ["pnpm","worker"]

FROM base AS git
USER root
RUN apt-get update && apt-get install -y --no-install-recommends git && rm -rf /var/lib/apt/lists/*
USER node
CMD ["pnpm","git-service"]

FROM base AS web
ENV NEXT_TELEMETRY_DISABLED=1
RUN pnpm --filter @drive/web build
ENV NODE_ENV=production
CMD ["pnpm","--filter","@drive/web","start"]
