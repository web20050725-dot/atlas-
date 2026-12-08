#!/bin/sh
set -eu

mkdir -p "$HOME/.openclaw"
chmod 0700 "$HOME/.openclaw"

if [ -z "${OPENCLAW_GATEWAY_TOKEN:-}" ]; then
  echo "[atlas-openclaw] OPENCLAW_GATEWAY_TOKEN 未配置，拒绝启动" >&2
  exit 1
fi

# 只借用 OpenClaw 的微信通道能力：账号会话、权限与业务会话映射都在 Atlas。
# Gateway 只监听容器网络，不映射宿主机端口；token 由安装脚本生成。
if [ -n "${OPENCLAW_GATEWAY_TOKEN:-}" ]; then
  openclaw config set gateway.auth.token "$OPENCLAW_GATEWAY_TOKEN" >/dev/null 2>&1 || true
fi

exec openclaw gateway run --bind "${OPENCLAW_GATEWAY_BIND:-lan}" --port "${OPENCLAW_GATEWAY_PORT:-18789}" --allow-unconfigured
