#!/bin/sh
set -eu

# 迁移使用数据库所有者连接；应用进程始终使用最小权限的 atlas_app。
if [ "${ATLAS_SKIP_MIGRATE:-0}" != "1" ]; then
  if [ -n "${DATABASE_MIGRATION_URL:-}" ]; then
    MIGRATE_DATABASE_URL="$DATABASE_MIGRATION_URL"
  else
    MIGRATE_DATABASE_URL="${DATABASE_URL:?DATABASE_URL 未配置}"
  fi
  echo "[atlas] 执行数据库迁移"
  DATABASE_URL="$MIGRATE_DATABASE_URL" node drizzle/migrate.mjs
fi

exec node dist/main.js
