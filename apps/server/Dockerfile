# syntax=docker/dockerfile:1
# Build from the repo root:  docker build -f apps/server/Dockerfile .
# Run:                       docker compose up -d --build   (see docker-compose.yml)

FROM node:22-alpine AS build
ENV PNPM_HOME=/pnpm
ENV PATH=$PNPM_HOME:$PATH
RUN corepack enable
WORKDIR /repo

# Dependency layer (cached as long as the lockfile is unchanged)
COPY pnpm-workspace.yaml package.json pnpm-lock.yaml .npmrc ./
COPY apps/server/package.json apps/server/package.json
RUN pnpm install --frozen-lockfile --filter server

# Generate the Prisma client, then compile TypeScript
COPY apps/server apps/server
RUN pnpm --filter server exec prisma generate
RUN pnpm --filter server build

FROM node:22-alpine AS runtime
ENV NODE_ENV=production
ENV PNPM_HOME=/pnpm
ENV PATH=$PNPM_HOME:$PATH
RUN corepack enable
WORKDIR /app

# Production dependencies only (hoisted layout — no symlinks, portable)
COPY pnpm-workspace.yaml package.json pnpm-lock.yaml .npmrc ./
COPY apps/server/package.json apps/server/package.json
RUN pnpm install --frozen-lockfile --prod --filter server

# Compiled server + Prisma schema (migrations + client regeneration)
COPY --from=build /repo/apps/server/dist ./apps/server/dist
COPY --from=build /repo/apps/server/prisma ./apps/server/prisma
RUN cd apps/server && node ../node_modules/prisma/build/index.js generate

WORKDIR /app/apps/server
USER node
EXPOSE 8080

# `migrate deploy` is idempotent; then start the API.
CMD ["sh", "-c", "node ../node_modules/prisma/build/index.js migrate deploy && node dist/index.js"]