#!/usr/bin/env bash
# WP-26 部署后验收：在已安装且运行中的 Linux Docker 主机以 root 执行。
# 覆盖 SEC-T10（PDF 专用网络/容器加固/无外连）、安装健康检查与升级代理 Socket 权限；
# OPS-T01/02/05 的计时、备份恢复和篡改升级包仍由 WP-27 验收脚本执行。
set -euo pipefail

ATLAS_DIR="${ATLAS_DIR:-/opt/atlas}"
BASE_URL="${BASE_URL:-http://127.0.0.1}"
COMPOSE=(docker compose --env-file "$ATLAS_DIR/.env" -f "$ATLAS_DIR/docker-compose.yml")

fail() {
  printf 'FAIL: %s\n' "$*" >&2
  exit 1
}

need() {
  command -v "$1" >/dev/null 2>&1 || fail "缺少命令 $1"
}

need docker
need python3
need curl

"${COMPOSE[@]}" config --quiet || fail 'docker compose config 失败'
curl -fsS "$BASE_URL/api/v1/healthz" >/dev/null || fail '健康检查失败'

pdf_id="$("${COMPOSE[@]}" ps -q atlas-pdf)"
server_id="$("${COMPOSE[@]}" ps -q atlas-server)"
[ -n "$pdf_id" ] || fail 'atlas-pdf 未运行'
[ -n "$server_id" ] || fail 'atlas-server 未运行'

inspect() {
  docker inspect -f "$1" "$2"
}

[ "$(inspect '{{.HostConfig.ReadonlyRootfs}}' "$pdf_id")" = 'true' ] || fail 'PDF 根文件系统不是只读'
[ "$(inspect '{{.HostConfig.PidsLimit}}' "$pdf_id")" = '128' ] || fail 'PDF pids_limit 不是 128'
[ "$(inspect '{{.HostConfig.Memory}}' "$pdf_id")" = '1073741824' ] || fail 'PDF mem_limit 不是 1g'
[ "$(inspect '{{.HostConfig.ShmSize}}' "$pdf_id")" = '268435456' ] || fail 'PDF shm_size 不是 256m'
[ "$(inspect '{{json .HostConfig.CapDrop}}' "$pdf_id")" = '["ALL"]' ] || fail 'PDF 未丢弃全部 capability'
[ "$(inspect '{{json .Mounts}}' "$pdf_id")" = '[]' ] || fail 'PDF 存在宿主挂载'
[ "$(inspect '{{json .HostConfig.PortBindings}}' "$pdf_id")" = '{}' ] || fail 'PDF 发布了宿主端口'

python3 - "$pdf_id" "$server_id" <<'PY'
import json
import subprocess
import sys

pdf_id, server_id = sys.argv[1:]
def inspect_json(container_id, template):
    out = subprocess.check_output(['docker', 'inspect', '-f', template, container_id], text=True)
    return json.loads(out)

def logical(networks):
    # Compose 会给网络加项目前缀，例如 atlas_atlas_pdf_net。
    return {name.removeprefix('atlas_') for name in networks}

pdf_nets = logical(inspect_json(pdf_id, '{{json .NetworkSettings.Networks}}'))
server_nets = logical(inspect_json(server_id, '{{json .NetworkSettings.Networks}}'))
if pdf_nets != {'atlas_pdf_net'}:
    raise SystemExit(f'PDF 网络不是专用 atlas_pdf_net: {sorted(pdf_nets)}')
if 'atlas_pdf_net' not in server_nets:
    raise SystemExit(f'atlas-server 未连接 atlas_pdf_net: {sorted(server_nets)}')
if 'atlas_internal' in pdf_nets or 'atlas_edge' in pdf_nets or 'atlas_openclaw_net' in pdf_nets:
    raise SystemExit(f'PDF 连接了非专用网络: {sorted(pdf_nets)}')
PY

# 专用 internal 网络没有默认路由/外网出口；PDF 容器访问外部应失败。
"${COMPOSE[@]}" exec -T atlas-pdf node -e "fetch('https://example.com',{signal:AbortSignal.timeout(3000)}).then(()=>process.exit(1)).catch(()=>process.exit(0))" ||
  fail 'PDF 容器可访问外网，违反 SEC-T10'
"${COMPOSE[@]}" exec -T atlas-server curl -fsS http://atlas-pdf:3100/healthz >/dev/null ||
  fail 'atlas-server 无法通过专用网络访问 PDF 3100'

if inspect '{{json .Mounts}}' "$server_id" | grep -q '/var/run/docker.sock'; then
  fail 'atlas-server 挂载了 docker.sock'
fi
[ -S /run/atlas-upgrader.sock ] || fail '升级代理 Socket 不存在'
[ "$(stat -c '%a' /run/atlas-upgrader.sock)" = '660' ] || fail '升级代理 Socket 权限不是 660'

printf 'PASS: SEC-T10 容器隔离、健康检查、升级代理 Socket 检查通过\n'
