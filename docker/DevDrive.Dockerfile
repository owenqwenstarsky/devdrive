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
