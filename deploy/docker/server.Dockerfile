# syntax=docker/dockerfile:1.7
# Atlas 服务端与 Worker 共用镜像：构建期只保留生产依赖，运行期非 root。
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
RUN pnpm turbo run build --filter=@atlas/server... --filter=@atlas/worker...
RUN pnpm --filter @atlas/server deploy --prod /out/server \
 && pnpm --filter @atlas/worker deploy --prod /out/worker \
 && rm -rf /out/server/src /out/server/test /out/server/coverage \
           /out/worker/src /out/worker/test /out/worker/coverage

FROM node:22-bookworm-slim AS runtime
ENV NODE_ENV=production \
    PORT=3000 \
    HOME=/home/atlas
RUN if [ -f /etc/apt/sources.list.d/debian.sources ]; then sed -i 's|deb.debian.org|mirrors.aliyun.com|g' /etc/apt/sources.list.d/debian.sources; else sed -i 's|deb.debian.org|mirrors.aliyun.com|g' /etc/apt/sources.list; fi \
 && apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl gnupg tini \
 && curl -fsSL https://www.postgresql.org/media/keys/ACCC4CF8.asc -o /tmp/pgdg.asc \
 && gpg --dearmor -o /usr/share/keyrings/pgdg.gpg /tmp/pgdg.asc \
 && echo "deb [signed-by=/usr/share/keyrings/pgdg.gpg] http://apt.postgresql.org/pub/repos/apt bookworm-pgdg main" > /etc/apt/sources.list.d/pgdg.list \
 && apt-get update \
 && apt-get install -y --no-install-recommends postgresql-client-16 \
 && rm -rf /var/lib/apt/lists/* /tmp/pgdg.asc \
 && groupadd --system --gid 10001 atlas \
 && useradd --system --uid 10001 --gid atlas --create-home --home-dir /home/atlas atlas
WORKDIR /app/server
COPY --from=build --chown=atlas:atlas /out/server /app/server
COPY --from=build --chown=atlas:atlas /out/worker /app/worker
COPY --chown=root:root deploy/docker/entrypoint-server.sh /usr/local/bin/atlas-server-entrypoint
RUN chmod 0755 /usr/local/bin/atlas-server-entrypoint \
 && mkdir -p /data/upgrades /backups \
 && chown -R atlas:atlas /data /backups
USER atlas
EXPOSE 3000
HEALTHCHECK --interval=15s --timeout=5s --start-period=30s --retries=5 \
  CMD curl -fsS http://127.0.0.1:3000/api/v1/healthz || exit 1
ENTRYPOINT ["/usr/bin/tini", "--", "/usr/local/bin/atlas-server-entrypoint"]
