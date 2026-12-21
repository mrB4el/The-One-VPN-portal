# Build from repository root. No application secrets needed at build time.
FROM node:22-alpine AS base
RUN apk add --no-cache openssl
WORKDIR /app

FROM base AS deps
RUN corepack enable
ENV npm_config_node_linker=hoisted
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/server/package.json ./apps/server/
RUN pnpm install --frozen-lockfile --filter server

FROM deps AS build
COPY tsconfig.base.json ./
COPY apps/server/tsconfig.json ./apps/server/
COPY apps/server/prisma ./apps/server/prisma
RUN pnpm --filter server exec prisma generate
COPY apps/server/src ./apps/server/src
RUN pnpm --filter server build

# Reuse the download store and keep test tooling out of the final image.
FROM deps AS prod
RUN CI=true pnpm install --offline --prod --frozen-lockfile --filter server

FROM base AS runtime
ENV NODE_ENV=production
COPY --from=prod /app/node_modules ./node_modules
COPY --from=build /app/node_modules/.prisma ./node_modules/.prisma
WORKDIR /app/apps/server
COPY --from=build /app/apps/server/package.json ./
COPY --from=build /app/apps/server/dist ./dist
COPY --from=build /app/apps/server/prisma ./prisma
COPY scripts/postgres-grants.sql scripts/postgres-xui-grants.sql /opt/portal/
USER node
EXPOSE 8080
CMD ["node", "dist/index.js"]
