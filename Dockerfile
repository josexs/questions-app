# syntax=docker/dockerfile:1

FROM node:22-bookworm-slim AS build
WORKDIR /app

# Install dependencies first (better layer caching)
COPY package.json package-lock.json ./
COPY apps/server/package.json ./apps/server/package.json
COPY apps/web/package.json ./apps/web/package.json
COPY apps/playtest-bots/package.json ./apps/playtest-bots/package.json
COPY packages/domain/package.json ./packages/domain/package.json
COPY packages/protocol/package.json ./packages/protocol/package.json
COPY packages/content/package.json ./packages/content/package.json

RUN npm ci

# Copy source needed to build the server and its workspace deps
COPY tsconfig.base.json ./
COPY packages/domain ./packages/domain
COPY packages/protocol ./packages/protocol
COPY packages/content ./packages/content
COPY apps/server ./apps/server

# Build shared packages then server (server postbuild verifies runtime boot shape)
RUN npm run build -w @party/domain \
 && npm run build -w @party/protocol \
 && npm run build -w @party/content \
 && npm run build -w @party/server

# Prune dev deps while keeping runtime deps (tsx is a runtime dependency of server)
RUN npm prune --omit=dev

FROM node:22-bookworm-slim AS runtime
ARG VERSION=dev
ARG VCS_REF=unknown
ARG BUILD_DATE=unknown
LABEL org.opencontainers.image.title="caos-en-la-mesa-backend" \
      org.opencontainers.image.source="https://github.com/josexs/questions-app" \
      org.opencontainers.image.description="Caos en la Mesa backend (Fastify + WebSocket)" \
      org.opencontainers.image.version="${VERSION}" \
      org.opencontainers.image.revision="${VCS_REF}" \
      org.opencontainers.image.created="${BUILD_DATE}"
ENV NODE_ENV=production
WORKDIR /app

# Non-root user
RUN groupadd --system --gid 1001 app && useradd --system --uid 1001 --gid app --create-home app

# Runtime artifacts: node_modules, workspace manifests, built server, package sources
# (workspace packages export TS from src; server runs with --import tsx), and content packs.
COPY --from=build --chown=app:app /app/package.json /app/package-lock.json ./
COPY --from=build --chown=app:app /app/node_modules ./node_modules
COPY --from=build --chown=app:app /app/packages/domain/package.json ./packages/domain/package.json
COPY --from=build --chown=app:app /app/packages/domain/src ./packages/domain/src
COPY --from=build --chown=app:app /app/packages/protocol/package.json ./packages/protocol/package.json
COPY --from=build --chown=app:app /app/packages/protocol/src ./packages/protocol/src
COPY --from=build --chown=app:app /app/packages/content/package.json ./packages/content/package.json
COPY --from=build --chown=app:app /app/packages/content/src ./packages/content/src
COPY --from=build --chown=app:app /app/packages/content/packs ./packages/content/packs
COPY --from=build --chown=app:app /app/apps/server/package.json ./apps/server/package.json
COPY --from=build --chown=app:app /app/apps/server/dist ./apps/server/dist

USER app
WORKDIR /app/apps/server
EXPOSE 3002

# Simple HTTP healthcheck (no extra packages).
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3002)+'/health').then(r=>{if(!r.ok)process.exit(1)}).catch(()=>process.exit(1))"

CMD ["node", "--import", "tsx", "dist/index.js"]
