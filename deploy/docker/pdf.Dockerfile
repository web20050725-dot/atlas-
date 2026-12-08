# syntax=docker/dockerfile:1.7
# atlas-pdf：只读根文件系统、无外网、无宿主挂载的隔离 PDF 渲染容器。
FROM node:22-bookworm-slim AS deps
ENV PUPPETEER_SKIP_DOWNLOAD=1
WORKDIR /app
COPY deploy/docker/atlas-pdf/package.json deploy/docker/atlas-pdf/package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts

FROM node:22-bookworm-slim AS runtime
ENV NODE_ENV=production \
    PORT=3100 \
    HOME=/tmp \
    CHROME_BIN=/usr/bin/chromium \
    LANG=C.UTF-8
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      ca-certificates chromium fonts-noto-cjk fonts-noto-color-emoji tini \
 && rm -rf /var/lib/apt/lists/* \
 && groupadd --system --gid 10001 atlas \
 && useradd --system --uid 10001 --gid atlas --create-home --home-dir /home/atlas atlas
WORKDIR /app
COPY --from=deps --chown=atlas:atlas /app/node_modules ./node_modules
COPY --chown=atlas:atlas deploy/docker/atlas-pdf/package.json deploy/docker/atlas-pdf/server.mjs ./
USER atlas
EXPOSE 3100
HEALTHCHECK --interval=20s --timeout=5s --start-period=20s --retries=5 \
  CMD node -e "fetch('http://127.0.0.1:3100/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
ENTRYPOINT ["/usr/bin/tini", "--", "node", "server.mjs"]
