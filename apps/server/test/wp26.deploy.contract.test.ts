import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const read = (path: string) => readFileSync(join(repoRoot, path), 'utf8').replace(/\r\n/g, '\n');

function serviceBlock(compose: string, name: string): string {
  const marker = `  ${name}:\n`;
  const start = compose.indexOf(marker);
  if (start < 0) return '';
  const rest = compose.slice(start + marker.length);
  const next = rest.search(/\n  [a-z0-9-]+:\n/);
  return next < 0 ? rest : rest.slice(0, next);
}

describe('WP-26 生产部署契约', () => {
  const compose = read('deploy/compose/prod/docker-compose.yml');

  it('OPS-T01 生产编排只暴露 80/443，PDF 与 OpenClaw 使用隔离网络', () => {
    expect(compose).toContain('name: atlas');
    expect(compose).toContain('atlas_internal:\n    driver: bridge\n    internal: true');
    expect(compose).toContain('atlas_pdf_net:\n    driver: bridge\n    internal: true');
    expect(compose).toContain('atlas_openclaw_net:\n    driver: bridge\n    internal: true');
    expect((compose.match(/^    ports:/gm) ?? []).length).toBe(1);
    expect(serviceBlock(compose, 'atlas-web')).toContain('80:80');
    expect(serviceBlock(compose, 'atlas-web')).toContain('443:443');
    expect(serviceBlock(compose, 'atlas-pdf')).not.toContain('ports:');
    expect(serviceBlock(compose, 'atlas-pdf')).toContain('- atlas_pdf_net');
    expect(serviceBlock(compose, 'atlas-pdf')).not.toContain('- atlas_internal');
    expect(serviceBlock(compose, 'atlas-pdf')).not.toContain('atlas_edge');
    expect(serviceBlock(compose, 'atlas-server')).toContain('- atlas_pdf_net');
    expect(serviceBlock(compose, 'atlas-openclaw')).not.toContain('ports:');
    expect(serviceBlock(compose, 'atlas-openclaw')).toContain('- atlas_openclaw_net');
    expect(serviceBlock(compose, 'atlas-openclaw')).toContain('- atlas_openclaw_egress');
    const verify = read('deploy/scripts/verify-deployment.sh');
    expect(verify).toContain('atlas_pdf_net');
    expect(verify).toContain('SEC-T10');
  });

  it('SEC-T10 PDF 容器加固参数完整，业务容器不挂 docker.sock', () => {
    const pdf = serviceBlock(compose, 'atlas-pdf');
    expect(pdf).toContain('read_only: true');
    expect(pdf).toContain('- /tmp');
    expect(pdf).toContain('- /home/atlas');
    expect(pdf).toContain('HOME: /tmp');
    expect(pdf).toContain('- ALL');
    expect(pdf).toContain('pids_limit: 128');
    expect(pdf).toContain('mem_limit: 1g');
    expect(pdf).toContain('shm_size: 256m');
    expect(pdf).toContain("PORT: '3100'");
    expect(pdf).not.toContain('./data');
    expect(pdf).not.toContain('/var/run/docker.sock');

    const pdfServer = read('deploy/docker/atlas-pdf/server.mjs');
    expect(pdfServer).toContain('setJavaScriptEnabled(false)');
    expect(pdfServer).toContain('setRequestInterception(true)');
    expect(pdfServer).toContain("url.startsWith('data:')");
    expect(pdfServer).toContain("url.startsWith('about:')");
    expect(pdfServer).toContain("url.startsWith('blob:')");

    const server = serviceBlock(compose, 'atlas-server');
    expect(server).toContain('/run/atlas-upgrader.sock:/run/atlas-upgrader.sock');
    expect(server).not.toContain('/var/run/docker.sock');
    expect(serviceBlock(compose, 'atlas-worker')).not.toContain('/var/run/docker.sock');
  });

  it('OPS-T05 升级代理只接受验签后的 upgrade.apply，升级脚本包含备份/健康检查/回滚', () => {
    const upgrader = read('deploy/upgrader/atlas-upgrader.py');
    expect(upgrader).toContain('request.get("command") != "upgrade.apply"');
    expect(upgrader).toContain('openssl');
    expect(upgrader).toContain('"pkeyutl"');
    expect(upgrader).toContain('sha256_file(package)');
    expect(upgrader).toContain('os.chmod(SOCKET_PATH, 0o660)');
    expect(upgrader).not.toContain('shell=True');

    const upgrade = read('deploy/scripts/upgrade.sh');
    expect(upgrade).toContain('backup.sh');
    expect(upgrade).toContain('docker load');
    expect(upgrade).toContain('/api/v1/healthz');
    expect(upgrade).toContain('rolled_back');
    expect(upgrade).toContain('set_version "$OLD_VERSION"');
  });

  it('离线安装脚本生成高熵密钥、支持离线加载并可重复安装', () => {
    const install = read('deploy/scripts/install.sh');
    expect(install).toContain('openssl rand -hex');
    expect(install).toContain('openssl rand -base64');
    expect(install).toContain('chmod 600 .env');
    expect(install).toContain('--offline');
    expect(install).toContain('docker load -i images/atlas-images.tar');
    expect(install).toContain('/api/v1/healthz');
    expect(install).not.toContain('atlas_dev_password');
    expect(install).not.toContain('atlas_minio_password');
    expect(read('deploy/compose/prod/.env.example')).not.toContain('atlas_dev_password');
  });

  it('镜像与反向代理遵循 React + Caddy 基线，升级包带 Ed25519 签名', () => {
    expect(read('deploy/docker/web.Dockerfile')).toContain('FROM caddy:2.8-alpine');
    expect(read('deploy/docker/server.Dockerfile')).toContain('postgresql-client-16');
    expect(read('deploy/docker/server.Dockerfile')).toContain('USER atlas');
    expect(read('deploy/docker/pdf.Dockerfile')).toContain('USER atlas');
    expect(read('deploy/docker/openclaw.Dockerfile')).toContain('openclaw@latest');
    expect(read('deploy/docker/Caddyfile')).toContain('reverse_proxy');
    expect(read('deploy/docker/Caddyfile')).toContain('try_files {path} /index.html');

    const build = read('deploy/scripts/build-offline.sh');
    expect(build).toContain('docker save');
    expect(build).toContain('SHA256SUMS');
    expect(build).toContain('pkeyutl -sign');
    expect(build).toContain('atlas-offline-v');
  });
});
