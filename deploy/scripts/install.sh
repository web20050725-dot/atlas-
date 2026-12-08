#!/usr/bin/env bash
set -euo pipefail

# Atlas 在线/离线安装。必须以 root 在解压后的安装包目录内执行。
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BUNDLE_DIR="$(cd "$SCRIPT_DIR/.." && pwd)"
ATLAS_DIR="/opt/atlas"
OFFLINE=0
WITH_PDF=0
WITH_OPENCLAW=0
SKIP_UPGRADER=0
NO_START=0
FORCE=0
DOMAIN=""

usage() {
  cat >&2 <<'EOF'
用法：sudo ./scripts/install.sh [选项]
  --offline          从本包 images/atlas-images.tar 加载镜像
  --dir PATH         安装目录，默认 /opt/atlas
  --domain DOMAIN    对外域名；缺省使用 :80（无自动 HTTPS）
  --with-pdf         启用 atlas-pdf 隔离渲染服务
  --with-openclaw    启用 OpenClaw 微信 Gateway sidecar
  --skip-upgrader    不安装宿主机 atlas-upgrader systemd 服务
  --no-start         只生成配置和目录，不启动容器
  --force            跳过 80/443 端口占用检查
EOF
  exit 2
}

while [ $# -gt 0 ]; do
  case "$1" in
    --offline) OFFLINE=1; shift ;;
    --dir) ATLAS_DIR="${2:?--dir 需要参数}"; shift 2 ;;
    --domain) DOMAIN="${2:?--domain 需要参数}"; shift 2 ;;
    --with-pdf) WITH_PDF=1; shift ;;
    --with-openclaw) WITH_OPENCLAW=1; shift ;;
    --skip-upgrader) SKIP_UPGRADER=1; shift ;;
    --no-start) NO_START=1; shift ;;
    --force) FORCE=1; shift ;;
    -h|--help) usage ;;
    *) echo "未知参数：$1" >&2; usage ;;
  esac
done

die() { echo "[install] 错误：$*" >&2; exit 1; }
log() { echo "[install] $*" >&2; }

[ "$(id -u)" -eq 0 ] || die "请使用 root 执行"
command -v docker >/dev/null 2>&1 || die "未安装 Docker"
docker compose version >/dev/null 2>&1 || die "需要 Docker Compose v2"

if [ "$FORCE" -ne 1 ] && command -v ss >/dev/null 2>&1; then
  if ss -ltn | awk '{print $4}' | grep -Eq ':(80|443)$'; then
    die "80/443 已被占用；确认无冲突后追加 --force"
  fi
fi
mem_mb="$(awk '/MemTotal/ {print int($2/1024)}' /proc/meminfo 2>/dev/null || echo 0)"
[ "$mem_mb" -ge 3800 ] || log "警告：内存 ${mem_mb} MB，建议至少 4 GB"
mkdir -p "$ATLAS_DIR"
avail_kb="$(df -Pk "$ATLAS_DIR" | awk 'NR==2 {print $4}')"
[ "${avail_kb:-0}" -ge 20971520 ] || die "安装目录剩余空间不足 20 GB"

if [ "$BUNDLE_DIR" != "$ATLAS_DIR" ]; then
  log "复制安装包到 $ATLAS_DIR"
  mkdir -p "$ATLAS_DIR"
  cp -a "$BUNDLE_DIR/." "$ATLAS_DIR/"
fi
cd "$ATLAS_DIR"
[ -f docker-compose.yml ] || die "缺少 docker-compose.yml"
[ -f .env.example ] || die "缺少 .env.example"

sha256_file() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | awk '{print $1}'
  else
    shasum -a 256 "$1" | awk '{print $1}'
  fi
}
rand_hex() { openssl rand -hex "${1:-24}"; }
rand_b64() { openssl rand -base64 "${1:-32}" | tr -d '\n'; }

if [ "$OFFLINE" -eq 1 ]; then
  [ -f images/atlas-images.tar ] || die "离线安装缺少 images/atlas-images.tar"
  if [ -f SHA256SUMS.sig ] && [ -f upgrader/atlas-upgrade-public.pem ]; then
    tmp_sig="$(mktemp)"
    openssl base64 -d -A -in SHA256SUMS.sig -out "$tmp_sig"
    openssl pkeyutl -verify -pubin -inkey upgrader/atlas-upgrade-public.pem \
      -rawin -in SHA256SUMS -sigfile "$tmp_sig" >/dev/null \
      || die "SHA256SUMS 签名校验失败"
    rm -f "$tmp_sig"
  else
    log "警告：未找到 SHA256SUMS.sig 或公钥，跳过清单签名校验"
  fi
  log "校验离线包文件"
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum -c SHA256SUMS >/dev/null
  else
    shasum -a 256 -c SHA256SUMS >/dev/null
  fi
fi

if ! getent group atlas >/dev/null 2>&1; then
  groupadd --system atlas
fi
SOCKET_GID="$(getent group atlas | cut -d: -f3)"

if [ ! -f .env ]; then
  log "生成高熵密钥与 .env"
  PG_PW="$(rand_hex 24)"
  APP_PW="$(rand_hex 24)"
  REDIS_PW="$(rand_hex 24)"
  MINIO_PW="$(rand_hex 24)"
  MASTER_KEY="$(rand_b64 32)"
  OPENCLAW_TOKEN="$(rand_hex 32)"
  OPENCLAW_CALLBACK="$(rand_hex 32)"
  VERSION="$(cat VERSION 2>/dev/null || echo "${ATLAS_VERSION:-0.1.0}")"
  if [ -n "$DOMAIN" ]; then
    SITE="$DOMAIN"
    PUBLIC="https://$DOMAIN"
    COOKIE_SECURE=true
  else
    SITE=":80"
    PUBLIC="http://localhost"
    COOKIE_SECURE=false
    log "警告：未指定 --domain，使用 HTTP 首次安装；生产必须配置 HTTPS 后再改为 true"
  fi
  PROFILES=""
  if [ "$WITH_PDF" -eq 1 ]; then PROFILES="pdf"; fi
  if [ "$WITH_OPENCLAW" -eq 1 ]; then
    PROFILES="${PROFILES:+$PROFILES,}openclaw"
  fi
  PDF_LINE=""
  [ "$WITH_PDF" -eq 1 ] && PDF_LINE="PDF_RENDER_URL=http://atlas-pdf:3100"
  OPENCLAW_LINES=""
  if [ "$WITH_OPENCLAW" -eq 1 ]; then
    OPENCLAW_LINES="OPENCLAW_GATEWAY_URL=ws://atlas-openclaw:18789
OPENCLAW_GATEWAY_TOKEN=$OPENCLAW_TOKEN
OPENCLAW_CALLBACK_SECRET=$OPENCLAW_CALLBACK"
  fi
  cat > .env <<EOF
ATLAS_VERSION=$VERSION
ATLAS_IMAGE_PREFIX=${ATLAS_IMAGE_PREFIX:-atlas}
ATLAS_SITE_ADDRESS=$SITE
ATLAS_PUBLIC_BASE_URL=$PUBLIC
ATLAS_H5_BASE_URL=$PUBLIC/h5
CORS_ORIGIN=$PUBLIC
ATLAS_COOKIE_SECURE=$COOKIE_SECURE
COMPOSE_PROFILES=$PROFILES

POSTGRES_DB=atlas
POSTGRES_USER=atlas_owner
POSTGRES_PASSWORD=$PG_PW
ATLAS_APP_DB_PASSWORD=$APP_PW
DATABASE_URL=postgres://atlas_app:$APP_PW@atlas-postgres:5432/atlas
DATABASE_MIGRATION_URL=postgres://atlas_owner:$PG_PW@atlas-postgres:5432/atlas

REDIS_PASSWORD=$REDIS_PW
REDIS_URL=redis://:$REDIS_PW@atlas-redis:6379

MINIO_ROOT_USER=atlas_minio
MINIO_ROOT_PASSWORD=$MINIO_PW
S3_ENDPOINT=http://atlas-minio:9000
S3_REGION=us-east-1
S3_BUCKET=atlas
S3_ACCESS_KEY=atlas_minio
S3_SECRET_KEY=$MINIO_PW

ATLAS_MASTER_KEY=$MASTER_KEY
ATLAS_SOCKET_GID=$SOCKET_GID
ATLAS_BACKUP_DIR=/backups
ATLAS_UPGRADE_DIR=/data/upgrades
ATLAS_UPGRADER_SOCKET=/run/atlas-upgrader.sock

$PDF_LINE
$OPENCLAW_LINES
OPENCLAW_WEIXIN_CHANNEL=openclaw-weixin
OPENCLAW_WEIXIN_ACCOUNT_ID=default
EOF
  chmod 600 .env
else
  log "检测到已有 .env，保留不覆盖"
  set -a
  # shellcheck disable=SC1091
  . ./.env
  set +a
  PUBLIC="${ATLAS_PUBLIC_BASE_URL:-http://localhost}"
fi

mkdir -p data/{postgres,redis,minio,openclaw,upgrades} backups certs
chown -R 999:999 data/postgres data/redis
chown -R 1000:1000 data/minio data/openclaw
chown -R 10001:10001 data/upgrades backups
chmod 700 data/openclaw certs
chmod 750 data/upgrades backups

if [ "$OFFLINE" -eq 1 ]; then
  log "加载离线镜像"
  docker load -i images/atlas-images.tar
else
  log "拉取线上镜像"
  docker compose --env-file .env -f docker-compose.yml pull
fi

if [ "$SKIP_UPGRADER" -eq 0 ]; then
  log "安装宿主机 atlas-upgrader"
  install -d -m 0750 /etc/atlas
  install -m 0644 upgrader/atlas-upgrade-public.pem /etc/atlas/atlas-upgrade-public.pem
  install -d -m 0750 "$ATLAS_DIR/upgrader"
  src_upgrader="$(pwd)/upgrader/atlas-upgrader.py"
  dst_upgrader="$ATLAS_DIR/upgrader/atlas-upgrader.py"
  if [ ! "$src_upgrader" -ef "$dst_upgrader" ]; then
    install -m 0755 "$src_upgrader" "$dst_upgrader"
  fi
  install -m 0644 upgrader/atlas-upgrader.service /etc/systemd/system/atlas-upgrader.service
  if command -v systemctl >/dev/null 2>&1; then
    systemctl daemon-reload
    systemctl enable --now atlas-upgrader
  else
    log "警告：无 systemd，跳过 atlas-upgrader 启动"
  fi
fi

if [ "$NO_START" -eq 0 ]; then
  log "启动 Atlas 容器"
  docker compose --env-file .env -f docker-compose.yml up -d
  ok=0
  for _ in $(seq 1 90); do
    if docker compose --env-file .env -f docker-compose.yml \
      exec -T atlas-server curl -fsS http://127.0.0.1:3000/api/v1/healthz >/dev/null 2>&1; then
      ok=1
      break
    fi
    sleep 2
  done
  [ "$ok" -eq 1 ] || die "健康检查失败，请执行 docker compose logs 查看"
  log "健康检查通过：/api/v1/healthz"

  if docker compose --env-file .env -f docker-compose.yml exec -T minio \
    sh -c "mc alias set local http://127.0.0.1:9000 atlas_minio '$MINIO_PW' >/dev/null 2>&1 && mc mb --ignore-existing local/atlas >/dev/null 2>&1"; then
    log "对象存储桶已就绪：atlas"
  else
    log "警告：对象存储桶初始化失败，备份与附件上传可能不可用"
  fi
fi

log "安装完成。浏览器打开 ${PUBLIC:-http://localhost}，首次访问 /bootstrap 创建超级管理员。"
log "配置目录：$ATLAS_DIR；备份目录：$ATLAS_DIR/backups"
