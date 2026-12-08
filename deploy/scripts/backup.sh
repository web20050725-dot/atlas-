#!/usr/bin/env bash
set -euo pipefail

# 宿主机应急全量备份：PostgreSQL custom dump + MinIO 数据目录 + manifest。
# 日常备份仍由 Atlas 的 BackupService 通过 MinIO API 执行；本脚本用于升级前和灾备。
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ATLAS_DIR="${ATLAS_DIR:-$(cd "$SCRIPT_DIR/.." && pwd)}"
cd "$ATLAS_DIR"

if [ -f .env ]; then
  set -a
  # shellcheck disable=SC1091
  . ./.env
  set +a
fi

sha256_file() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | awk '{print $1}'
  else
    shasum -a 256 "$1" | awk '{print $1}'
  fi
}

LABEL="manual"
while [ $# -gt 0 ]; do
  case "$1" in
    --label)
      LABEL="${2:?--label 需要参数}"
      shift 2
      ;;
    *)
      echo "未知参数：$1" >&2
      exit 2
      ;;
  esac
done
LABEL="$(printf '%s' "$LABEL" | tr -c 'A-Za-z0-9._-' '-')"
TIMESTAMP="$(date -u +%Y%m%d-%H%M%S)"
mkdir -p backups
WORK="$(mktemp -d "$ATLAS_DIR/backups/.work.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT

COMPOSE=(docker compose --env-file .env -f docker-compose.yml)
echo "[backup] 导出 PostgreSQL" >&2
"${COMPOSE[@]}" exec -T atlas-postgres \
  pg_dump -U "${POSTGRES_USER:-atlas_owner}" -d "${POSTGRES_DB:-atlas}" \
  --format=custom --compress=6 --no-owner --no-privileges > "$WORK/atlas.dump"

MINIO_SHA="null"
MINIO_SIZE=0
if [ -d "$ATLAS_DIR/data/minio" ]; then
  echo "[backup] 打包 MinIO 数据目录" >&2
  tar -C "$ATLAS_DIR/data" -czf "$WORK/minio-data.tar.gz" minio
  MINIO_SHA="\"$(sha256_file "$WORK/minio-data.tar.gz")\""
  MINIO_SIZE="$(wc -c < "$WORK/minio-data.tar.gz" | tr -d ' ')"
fi

DB_SHA="$(sha256_file "$WORK/atlas.dump")"
DB_SIZE="$(wc -c < "$WORK/atlas.dump" | tr -d ' ')"
cat > "$WORK/manifest.json" <<EOF
{
  "format": "atlas-host-backup-v1",
  "createdAt": "$(date -u +%Y-%m-%dT%H:%M:%SZ)",
  "appVersion": "${ATLAS_VERSION:-unknown}",
  "label": "$LABEL",
  "database": { "file": "atlas.dump", "sha256": "$DB_SHA", "sizeBytes": $DB_SIZE },
  "minio": { "file": "minio-data.tar.gz", "sha256": $MINIO_SHA, "sizeBytes": $MINIO_SIZE }
}
EOF

OUT="$ATLAS_DIR/backups/atlas-backup-${TIMESTAMP}-${LABEL}.tar.gz"
tar -C "$WORK" -czf "$OUT" .
chmod 600 "$OUT"
echo "[backup] 完成：$OUT" >&2
printf '%s\n' "$OUT"
