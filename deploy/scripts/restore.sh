#!/usr/bin/env bash
set -euo pipefail

# 破坏性恢复：停止业务容器，恢复 PostgreSQL 与 MinIO 数据目录，再启动并健康检查。
# 仅限超级管理员在维护窗口执行；执行前会保留当前 MinIO 目录副本。
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ATLAS_DIR="${ATLAS_DIR:-$(cd "$SCRIPT_DIR/.." && pwd)}"
cd "$ATLAS_DIR"

if [ -f .env ]; then
  set -a
  # shellcheck disable=SC1091
  . ./.env
  set +a
fi

ARCHIVE="${1:-}"
shift || true
CONFIRM=0
while [ $# -gt 0 ]; do
  case "$1" in
    --yes) CONFIRM=1; shift ;;
    *) echo "未知参数：$1" >&2; exit 2 ;;
  esac
done
if [ -z "$ARCHIVE" ] || [ ! -f "$ARCHIVE" ]; then
  echo "用法：restore.sh <atlas-backup-*.tar.gz> --yes" >&2
  exit 2
fi
if [ "$CONFIRM" -ne 1 ]; then
  echo "拒绝执行：恢复会覆盖当前数据库与 MinIO 数据，请追加 --yes。" >&2
  exit 2
fi

COMPOSE=(docker compose --env-file .env -f docker-compose.yml)
WORK="$(mktemp -d "$ATLAS_DIR/backups/.restore.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT
echo "[restore] 解包 $ARCHIVE" >&2
tar -C "$WORK" -xzf "$ARCHIVE"
[ -f "$WORK/atlas.dump" ] || { echo "归档缺少 atlas.dump" >&2; exit 1; }

echo "[restore] 停止业务容器" >&2
"${COMPOSE[@]}" stop atlas-server atlas-worker atlas-web || true

echo "[restore] 恢复 PostgreSQL" >&2
"${COMPOSE[@]}" exec -T atlas-postgres psql -U "${POSTGRES_USER:-atlas_owner}" -d postgres \
  -c "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '${POSTGRES_DB:-atlas}' AND pid <> pg_backend_pid();" >/dev/null
"${COMPOSE[@]}" exec -T atlas-postgres pg_restore \
  -U "${POSTGRES_USER:-atlas_owner}" -d "${POSTGRES_DB:-atlas}" \
  --clean --if-exists --no-owner --no-privileges < "$WORK/atlas.dump"

if [ -f "$WORK/minio-data.tar.gz" ]; then
  echo "[restore] 恢复 MinIO 数据目录" >&2
  "${COMPOSE[@]}" stop atlas-minio || true
  if [ -d "$ATLAS_DIR/data/minio" ]; then
    mv "$ATLAS_DIR/data/minio" "$ATLAS_DIR/data/minio.before-restore-$(date -u +%Y%m%d%H%M%S)"
  fi
  mkdir -p "$ATLAS_DIR/data"
  tar -C "$ATLAS_DIR/data" -xzf "$WORK/minio-data.tar.gz"
  "${COMPOSE[@]}" start atlas-minio
else
  echo "[restore] 归档不含 MinIO 数据，跳过" >&2
fi

echo "[restore] 启动业务容器" >&2
"${COMPOSE[@]}" up -d atlas-server atlas-worker atlas-web

ok=0
for _ in $(seq 1 60); do
  if "${COMPOSE[@]}" exec -T atlas-server curl -fsS http://127.0.0.1:3000/api/v1/healthz >/dev/null 2>&1; then
    ok=1
    break
  fi
  sleep 1
done
if [ "$ok" -ne 1 ]; then
  echo "[restore] 健康检查失败，请查看 docker compose logs" >&2
  exit 1
fi
echo "[restore] 完成，/api/v1/healthz 已通过" >&2
