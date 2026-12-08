# syntax=docker/dockerfile:1.7
# OpenClaw Gateway + 微信通道插件。版本跟随上游 latest，Atlas 只借用微信接入能力。
FROM node:24-bookworm-slim
ENV NODE_ENV=production \
    HOME=/home/node \
    OPENCLAW_GATEWAY_PORT=18789
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl git python3 make g++ tini \
 && npm install -g openclaw@latest @tencent-weixin/openclaw-weixin@latest \
 && npm cache clean --force \
 && apt-get purge -y --auto-remove git python3 make g++ \
 && rm -rf /var/lib/apt/lists/* /root/.npm
COPY --chown=node:node deploy/docker/openclaw/entrypoint.sh /usr/local/bin/atlas-openclaw-entrypoint
RUN chmod 0755 /usr/local/bin/atlas-openclaw-entrypoint \
 && mkdir -p /home/node/.openclaw \
 && chown -R node:node /home/node
USER node
EXPOSE 18789
HEALTHCHECK --interval=20s --timeout=5s --start-period=30s --retries=5 \
  CMD curl -sS -o /dev/null "http://127.0.0.1:${OPENCLAW_GATEWAY_PORT}/" || exit 1
ENTRYPOINT ["/usr/bin/tini", "--", "/usr/local/bin/atlas-openclaw-entrypoint"]
