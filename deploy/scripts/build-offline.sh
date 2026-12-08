#!/usr/bin/env bash
set -euo pipefail

# 构建可离线交付的 Atlas 安装包：镜像 tar + compose + 脚本 + 升级代理 + 清单签名。
# 需要有 Docker、openssl 和 Atlas 升级私钥（Ed25519）。
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "$SCRIPT_DIR/../.." && pwd)"
cd "$ROOT_DIR"

VERSION="${ATLAS_VERSION:-$(node -p "require('./package.json').version" 2>/dev/null || echo 0.1.0)}"
OUT_DIR="${OUT_DIR:-$ROOT_DIR/deploy/offline}"
ARCH="$(uname -m)"
WITH_PDF=1
WITH_OPENCLAW=1
PRIVATE_KEY="${ATLAS_UPGRADE_PRIVATE_KEY:-}"
NO_CACHE=""

while [ $# -gt 0 ]; do
  case "$1" in
    --version) VERSION="${2:?}"; shift 2 ;;
    --out) OUT_DIR="${2:?}"; shift 2 ;;
    --without-pdf) WITH_PDF=0; shift ;;
    --without-openclaw) WITH_OPENCLAW=0; shift ;;
    --private-key) PRIVATE_KEY="${2:?}"; shift 2 ;;
    --no-cache) NO_CACHE="--no-cache"; shift ;;
    --skip-build) SKIP_BUILD=1; shift ;;
    *) echo "未知参数：$1" >&2; exit 2 ;;
  esac
done

command -v docker >/dev/null 2>&1 || { echo "需要 Docker" >&2; exit 1; }
command -v openssl >/dev/null 2>&1 || { echo "需要 openssl" >&2; exit 1; }
[ -n "$PRIVATE_KEY" ] && [ -f "$PRIVATE_KEY" ] || {
  echo "请通过 ATLAS_UPGRADE_PRIVATE_KEY 或 --private-key 指定 Ed25519 私钥" >&2
  exit 1
}

sha256_file() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | awk '{print $1}'
  else
    shasum -a 256 "$1" | awk '{print $1}'
  fi
}

IMAGES=("atlas/server:${VERSION}" "atlas/web:${VERSION}")
if [ "$WITH_PDF" -eq 1 ]; then
  IMAGES+=("atlas/pdf:${VERSION}")
fi
if [ "$WITH_OPENCLAW" -eq 1 ]; then
  IMAGES+=("atlas/openclaw:${VERSION}")
fi

if [ "$SKIP_BUILD" -eq 1 ]; then
  echo "[offline] 跳过镜像构建，复用本地已有镜像"
  for image in "${IMAGES[@]}"; do
    docker image inspect "$image" >/dev/null 2>&1 || {
      echo "缺少本地镜像 $image，不能使用 --skip-build" >&2
      exit 1
    }
  done
else
  echo "[offline] 构建服务端/Worker 镜像 atlas/server:${VERSION}"
  docker build $NO_CACHE -f deploy/docker/server.Dockerfile -t "atlas/server:${VERSION}" .
  echo "[offline] 构建 Web 镜像 atlas/web:${VERSION}"
  docker build $NO_CACHE -f deploy/docker/web.Dockerfile -t "atlas/web:${VERSION}" .
  if [ "$WITH_PDF" -eq 1 ]; then
    echo "[offline] 构建 PDF 镜像 atlas/pdf:${VERSION}"
    docker build $NO_CACHE -f deploy/docker/pdf.Dockerfile -t "atlas/pdf:${VERSION}" .
  fi
  if [ "$WITH_OPENCLAW" -eq 1 ]; then
    echo "[offline] 构建 OpenClaw 镜像 atlas/openclaw:${VERSION}（上游 latest）"
    docker build $NO_CACHE -f deploy/docker/openclaw.Dockerfile -t "atlas/openclaw:${VERSION}" .
  fi
fi

# 离线包必须自带第三方基础镜像，否则 --offline 安装仍会访问外网。
BASE_IMAGES=("pgvector/pgvector:pg16" "redis:7-alpine" "openebs/minio:RELEASE.2024-12-18T13-15-44Z")
for image in "${BASE_IMAGES[@]}"; do
  echo "[offline] 拉取并打包基础镜像 $image"
  docker pull "$image"
  IMAGES+=("$image")
done

BUNDLE_NAME="atlas-offline-v${VERSION}-${ARCH}"
BUNDLE="$OUT_DIR/$BUNDLE_NAME"
rm -rf "$BUNDLE"
mkdir -p "$BUNDLE/images" "$BUNDLE/initdb" "$BUNDLE/scripts" "$BUNDLE/upgrader"
cp deploy/compose/prod/docker-compose.yml "$BUNDLE/docker-compose.yml"
cp deploy/compose/prod/.env.example "$BUNDLE/.env.example"
cp deploy/compose/prod/initdb/001-extensions.sql "$BUNDLE/initdb/"
cp deploy/compose/prod/initdb/002-app-role.sh "$BUNDLE/initdb/"
cp deploy/scripts/install.sh deploy/scripts/upgrade.sh deploy/scripts/backup.sh deploy/scripts/restore.sh deploy/scripts/verify-deployment.sh "$BUNDLE/scripts/"
cp deploy/upgrader/atlas-upgrader.py deploy/upgrader/atlas-upgrader.service \
  deploy/upgrader/atlas-upgrade-public.pem "$BUNDLE/upgrader/"
printf '%s\n' "$VERSION" > "$BUNDLE/VERSION"
chmod 755 "$BUNDLE/scripts/"*.sh "$BUNDLE/initdb/002-app-role.sh" "$BUNDLE/upgrader/atlas-upgrader.py"

echo "[offline] 导出镜像 tar"
docker save -o "$BUNDLE/images/atlas-images.tar" "${IMAGES[@]}"

echo "[offline] 生成 SHA256SUMS 与签名"
(
  cd "$BUNDLE"
  find . -type f ! -name SHA256SUMS ! -name 'SHA256SUMS.sig' -exec sha256sum {} + | sort -k2 > SHA256SUMS
)
openssl pkeyutl -sign -rawin -inkey "$PRIVATE_KEY" -in "$BUNDLE/SHA256SUMS" -out "$BUNDLE/SHA256SUMS.bin"
openssl base64 -A -in "$BUNDLE/SHA256SUMS.bin" -out "$BUNDLE/SHA256SUMS.sig"
rm -f "$BUNDLE/SHA256SUMS.bin"

mkdir -p "$OUT_DIR"
PACKAGE="$OUT_DIR/${BUNDLE_NAME}.tar.gz"
tar -C "$OUT_DIR" -czf "$PACKAGE" "$BUNDLE_NAME"
sha256_file "$PACKAGE" > "$OUT_DIR/${BUNDLE_NAME}.sha256"
sha256_file "$PACKAGE" > "$OUT_DIR/${BUNDLE_NAME}.digest"
openssl pkeyutl -sign -rawin -inkey "$PRIVATE_KEY" -in "$OUT_DIR/${BUNDLE_NAME}.digest" \
  -out "$OUT_DIR/${BUNDLE_NAME}.sig.bin"
openssl base64 -A -in "$OUT_DIR/${BUNDLE_NAME}.sig.bin" -out "$OUT_DIR/${BUNDLE_NAME}.sig"
rm -f "$OUT_DIR/${BUNDLE_NAME}.sig.bin" "$OUT_DIR/${BUNDLE_NAME}.digest"

echo "[offline] 完成：$PACKAGE"
echo "[offline] 校验：$OUT_DIR/${BUNDLE_NAME}.sha256"
echo "[offline] 签名：$OUT_DIR/${BUNDLE_NAME}.sig"
