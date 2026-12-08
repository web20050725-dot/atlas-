#!/usr/bin/env bash
set -euo pipefail

# 由宿主机 atlas-upgrader 调用：备份 -> 验包 -> 加载镜像 -> 迁移 -> 健康检查 -> 失败回滚。
# 不接受任意命令，只消费已由 Atlas 验签的离线包目录。
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ATLAS_DIR="${ATLAS_DIR:-$(cd "$SCRIPT_DIR/.." && pwd)}"
cd "$ATLAS_DIR"
if [ -f .env ]; then
  set -a
  # shellcheck disable=SC1091
  . ./.env
  set +a
fi

PACKAGE="${PACKAGE_PATH:-${1:-}}"
[ -n "$PACKAGE" ] || { echo "缺少 PACKAGE_PATH" >&2; exit 2; }
[ -f "$PACKAGE" ] || { echo "升级包不存在：$PACKAGE" >&2; exit 2; }
COMPOSE=(docker compose --env-file .env -f docker-compose.yml)
SOCKET_GID="${ATLAS_SOCKET_GID:-$(getent group atlas 2>/dev/null | cut -d: -f3 || true)}"
HEALTH_URL="http://127.0.0.1:3000/api/v1/healthz"

status() {
  local state="$1" stage="$2" message="$3"
  [ -n "${JOB_STATUS_FILE:-}" ] || return 0
  local tmp="${JOB_STATUS_FILE}.tmp.$$"
  printf '{"status":"%s","stage":"%s","message":"%s"}\n' "$state" "$stage" "$message" > "$tmp"
  chmod 640 "$tmp"
  if [ -n "$SOCKET_GID" ]; then chown ":$SOCKET_GID" "$tmp"; fi
  mv "$tmp" "$JOB_STATUS_FILE"
}

set_version() {
  local version="$1"
  if grep -q '^ATLAS_VERSION=' .env; then
    sed -i "s/^ATLAS_VERSION=.*/ATLAS_VERSION=$version/" .env
  else
    printf 'ATLAS_VERSION=%s\n' "$version" >> .env
  fi
}

health_ok() {
  local i=0
  while [ "$i" -lt 60 ]; do
    if "${COMPOSE[@]}" exec -T atlas-server curl -fsS "$HEALTH_URL" >/dev/null 2>&1; then
      return 0
    fi
    i=$((i + 1))
    sleep 1
  done
  return 1
}

WORK="$(mktemp -d "$ATLAS_DIR/data/upgrades/.upgrade.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT

status running verify "校验升级包"
tar -C "$WORK" -xzf "$PACKAGE"
NEW_VERSION="$(cat "$WORK/VERSION" 2>/dev/null || true)"
[ -n "$NEW_VERSION" ] || { status failed verify "升级包缺少 VERSION"; exit 1; }
[ -f "$WORK/images/atlas-images.tar" ] || { status failed verify "升级包缺少镜像"; exit 1; }
if [ -f "$WORK/SHA256SUMS" ]; then
  (cd "$WORK" && sha256sum -c SHA256SUMS >/dev/null) || {
    status failed verify "SHA256SUMS 校验失败"
    exit 1
  }
fi
OLD_VERSION="$(grep '^ATLAS_VERSION=' .env | cut -d= -f2- || true)"
if [ -z "$OLD_VERSION" ]; then
  status failed verify "当前 .env 缺少 ATLAS_VERSION，无法安全回滚"
  exit 1
fi

if [ "${SKIP_BACKUP:-0}" != "1" ]; then
  status running backup "升级前全量备份"
  "$ATLAS_DIR/scripts/backup.sh" --label "pre-upgrade-$NEW_VERSION" >/dev/null || {
    status failed backup "升级前备份失败，已中止"
    exit 1
  }
fi

status running load "加载新镜像"
docker load -i "$WORK/images/atlas-images.tar" || {
  status failed load "docker load 失败"
  exit 1
}

status running stop "停止业务容器"
"${COMPOSE[@]}" stop atlas-worker atlas-server >/dev/null 2>&1 || true
set_version "$NEW_VERSION"

status running migrate "启动新版本并执行迁移"
if ! "${COMPOSE[@]}" up -d --no-deps --force-recreate atlas-server; then
  status failed migrate "新版本服务启动失败"
  set_version "$OLD_VERSION"
  "${COMPOSE[@]}" up -d --no-deps --force-recreate atlas-server >/dev/null 2>&1 || true
  exit 1
fi

if ! health_ok; then
  status running rollback "健康检查失败，回滚旧镜像"
  set_version "$OLD_VERSION"
  "${COMPOSE[@]}" up -d --no-deps --force-recreate atlas-server atlas-worker atlas-web >/dev/null 2>&1 || true
  if health_ok; then
    status rolled_back rollback "升级失败，已回滚到 $OLD_VERSION"
  else
    status failed rollback "升级失败且旧版本健康检查未通过"
  fi
  exit 1
fi

status running start "启动 Worker 与 Web"
"${COMPOSE[@]}" up -d --no-deps --force-recreate atlas-worker atlas-web || {
  status failed start "Worker/Web 启动失败"
  exit 1
}
if ! health_ok; then
  status failed health "全链路健康检查失败"
  exit 1
fi

status succeeded done "升级到 $NEW_VERSION 成功"
echo "[upgrade] 升级到 $NEW_VERSION 成功" >&2
