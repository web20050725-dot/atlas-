# syntax=docker/dockerfile:1.7
# React 电脑端静态站点 + Caddy 反向代理。
FROM node:22-bookworm-slim AS base
ENV PNPM_HOME=/pnpm \
    PATH=/pnpm:$PATH \
    CI=true
RUN corepack enable && corepack prepare pnpm@9.15.4 --activate
WORKDIR /repo

FROM base AS deps
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json turbo.json tsconfig.base.json ./
COPY apps/server/package.json apps/server/
COPY apps/worker/package.json apps/worker/
COPY apps/web/package.json apps/web/
COPY packages/card/package.json packages/card/
COPY packages/changeset/package.json packages/changeset/
COPY packages/eslint-config/package.json packages/eslint-config/
COPY packages/expr/package.json packages/expr/
COPY packages/flow-core/package.json packages/flow-core/
COPY packages/form-core/package.json packages/form-core/
COPY packages/shared-types/package.json packages/shared-types/
COPY packages/templates/package.json packages/templates/
COPY packages/ui-web/package.json packages/ui-web/
RUN pnpm install --frozen-lockfile

FROM deps AS build
COPY . .
RUN pnpm turbo run build --filter=@atlas/web...

FROM caddy:2.8-alpine AS runtime
COPY deploy/docker/Caddyfile /etc/caddy/Caddyfile
COPY --from=build /repo/apps/web/dist /srv
EXPOSE 80 443
HEALTHCHECK --interval=30s --timeout=5s --retries=3 \
  CMD wget -q --spider http://127.0.0.1:2019/config/ || exit 1
