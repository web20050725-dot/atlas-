#!/usr/bin/env node
/**
 * WP-37 离线升级包演练（不依赖 Docker / OpenSSL / Python）。
 *
 * 使用临时 Ed25519 密钥按 deploy/scripts/build-offline.sh 的目录与签名约定打包一个
 * 真实 tar.gz，并验证：
 *   1. 包内 SHA256SUMS 清单与 Ed25519 签名可校验，篡改任一文件或包体可被识别；
 *   2. deploy/upgrader/atlas-upgrade-public.pem 可被 Node 正确解析，且拒绝伪造签名；
 *   3. upgrade.sh 具备 备份 → 验包 → 加载镜像 → 迁移/健康检查 → 失败回滚 的完整闭环。
 *
 * 说明：真实 Docker 镜像构建/加载与容器栈切换仍属于部署验收机职责；本演练验证可在
 * 任意 Node 环境复现的离线包完整性、签名与升级契约。
 */
import { createHash, createPublicKey, generateKeyPairSync, sign, verify } from 'node:crypto';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative, sep } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (path) => readFileSync(join(repoRoot, path), 'utf8').replace(/\r\n/g, '\n');
const sha256 = (data) => createHash('sha256').update(data).digest('hex');
const sortedFiles = (dir, base = dir) => {
  const out = [];
  for (const name of readdirSorted(dir)) {
    const full = join(dir, name);
    const stats = statSync(full);
    if (stats.isDirectory()) out.push(...sortedFiles(full, base));
    else out.push(relative(base, full).split(sep).join('/'));
  }
  return out.sort();
};

function readdirSorted(dir) {
  return readdirSync(dir).sort();
}

function assert(condition, message) {
  if (!condition) throw new Error(`断言失败：${message}`);
}

function verifyManifest(bundleDir) {
  const manifest = readFileSync(join(bundleDir, 'SHA256SUMS'), 'utf8');
  const entries = manifest
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => {
      const match = /^([0-9a-f]{64}) {2}\.?\/(.+)$/.exec(line);
      if (!match) throw new Error(`SHA256SUMS 行格式非法：${line}`);
      return { hash: match[1], path: match[2] };
    });
  for (const entry of entries) {
    const full = join(bundleDir, entry.path);
    assert(existsSync(full), `清单文件存在：${entry.path}`);
    assert(sha256(readFileSync(full)) === entry.hash, `清单哈希匹配：${entry.path}`);
  }
  return entries.length;
}

const work = mkdtempSync(join(tmpdir(), 'atlas-wp37-offline-'));
try {
  const version = '0.1.0';
  const bundleName = `atlas-offline-v${version}-drill`;
  const outDir = join(work, 'out');
  const bundleDir = join(outDir, bundleName);
  mkdirSync(join(bundleDir, 'images'), { recursive: true });
  mkdirSync(join(bundleDir, 'initdb'), { recursive: true });
  mkdirSync(join(bundleDir, 'scripts'), { recursive: true });
  mkdirSync(join(bundleDir, 'upgrader'), { recursive: true });

  const copies = [
    ['deploy/compose/prod/docker-compose.yml', 'docker-compose.yml'],
    ['deploy/compose/prod/.env.example', '.env.example'],
    ['deploy/compose/prod/initdb/001-extensions.sql', 'initdb/001-extensions.sql'],
    ['deploy/compose/prod/initdb/002-app-role.sh', 'initdb/002-app-role.sh'],
    ['deploy/scripts/install.sh', 'scripts/install.sh'],
    ['deploy/scripts/upgrade.sh', 'scripts/upgrade.sh'],
    ['deploy/scripts/backup.sh', 'scripts/backup.sh'],
    ['deploy/scripts/restore.sh', 'scripts/restore.sh'],
    ['deploy/scripts/verify-deployment.sh', 'scripts/verify-deployment.sh'],
    ['deploy/upgrader/atlas-upgrader.py', 'upgrader/atlas-upgrader.py'],
    ['deploy/upgrader/atlas-upgrader.service', 'upgrader/atlas-upgrader.service'],
    ['deploy/upgrader/atlas-upgrade-public.pem', 'upgrader/atlas-upgrade-public.pem'],
  ];
  for (const [source, target] of copies) {
    cpSync(join(repoRoot, source), join(bundleDir, target));
  }
  writeFileSync(join(bundleDir, 'VERSION'), `${version}\n`);
  // 占位镜像 tar：真实构建由 build-offline.sh 执行 docker save 生成。
  writeFileSync(join(bundleDir, 'images/atlas-images.tar'), `atlas-offline-drill:${version}\n`);

  const { privateKey, publicKey } = generateKeyPairSync('ed25519');
  const files = sortedFiles(bundleDir);
  const manifest =
    files
      .slice()
      .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
      .map((path) => `${sha256(readFileSync(join(bundleDir, path)))}  ./${path}`)
      .join('\n') + '\n';
  writeFileSync(join(bundleDir, 'SHA256SUMS'), manifest);
  const manifestSig = sign(null, Buffer.from(manifest, 'utf8'), privateKey).toString('base64');
  writeFileSync(join(bundleDir, 'SHA256SUMS.sig'), manifestSig);

  const packageName = `${bundleName}.tar.gz`;
  execFileSync('tar', ['-C', outDir, '-czf', join(outDir, packageName), bundleName], {
    stdio: 'pipe',
  });
  const packagePath = join(outDir, packageName);
  const digest = sha256(readFileSync(packagePath));
  const signature = sign(null, Buffer.from(digest, 'utf8'), privateKey).toString('base64');
  writeFileSync(join(outDir, `${bundleName}.sha256`), `${digest}  ${packageName}\n`);
  writeFileSync(join(outDir, `${bundleName}.sig`), signature);

  // 1) 包体摘要 + 外层 Ed25519 签名校验（对应 atlas-upgrader.py verify_package）。
  assert(sha256(readFileSync(packagePath)) === digest, '升级包 SHA-256 一致');
  assert(
    verify(null, Buffer.from(digest, 'utf8'), publicKey, Buffer.from(signature, 'base64')),
    '升级包 Ed25519 签名通过',
  );
  const tampered = Buffer.from(readFileSync(packagePath));
  tampered[tampered.length - 1] ^= 0xff;
  assert(sha256(tampered) !== digest, '篡改包体后摘要变化');
  assert(
    !verify(
      null,
      Buffer.from(sha256(tampered), 'utf8'),
      publicKey,
      Buffer.from(signature, 'base64'),
    ),
    '篡改包体后外层签名校验失败',
  );

  // 2) 解包并校验包内 SHA256SUMS 与包内签名。
  const extractDir = join(work, 'extract');
  mkdirSync(extractDir, { recursive: true });
  execFileSync('tar', ['-C', extractDir, '-xzf', packagePath], { stdio: 'pipe' });
  const extractedBundle = join(extractDir, bundleName);
  const entryCount = verifyManifest(extractedBundle);
  assert(
    verify(
      null,
      Buffer.from(readFileSync(join(extractedBundle, 'SHA256SUMS'), 'utf8'), 'utf8'),
      publicKey,
      Buffer.from(readFileSync(join(extractedBundle, 'SHA256SUMS.sig'), 'utf8'), 'base64'),
    ),
    '包内 SHA256SUMS 签名通过',
  );
  const tamperedScript = join(extractedBundle, 'scripts/upgrade.sh');
  writeFileSync(tamperedScript, `${readFileSync(tamperedScript, 'utf8')}\n# tampered\n`);
  let tamperDetected = false;
  try {
    verifyManifest(extractedBundle);
  } catch {
    tamperDetected = true;
  }
  assert(tamperDetected, '篡改包内脚本后清单校验失败');

  // 3) 仓库真实公钥可解析且拒绝伪造签名。
  const repoPublicKey = createPublicKey(read('deploy/upgrader/atlas-upgrade-public.pem'));
  assert(repoPublicKey.asymmetricKeyType === 'ed25519', '仓库升级公钥为 Ed25519');
  const forged = sign(null, Buffer.from(digest, 'utf8'), privateKey);
  assert(
    !verify(null, Buffer.from(digest, 'utf8'), repoPublicKey, forged),
    '仓库公钥拒绝演练临时私钥签名',
  );

  // 4) 升级脚本闭环顺序：验包 → 备份 → 加载镜像 → 迁移/健康检查 → 失败回滚。
  const upgrade = read('deploy/scripts/upgrade.sh');
  const order = [
    ['版本校验', upgrade.indexOf('升级包缺少 VERSION')],
    ['SHA256SUMS 校验', upgrade.indexOf('sha256sum -c SHA256SUMS')],
    ['升级前备份', upgrade.indexOf('scripts/backup.sh')],
    ['加载镜像', upgrade.indexOf('docker load')],
    ['迁移启动', upgrade.indexOf('--force-recreate atlas-server')],
    ['健康检查失败分支', upgrade.indexOf('if ! health_ok; then')],
    ['回滚状态', upgrade.indexOf('status rolled_back')],
  ];
  let last = -1;
  for (const [label, index] of order) {
    assert(index > last, `upgrade.sh 顺序包含且递增：${label}`);
    last = index;
  }
  assert(
    upgrade.lastIndexOf('set_version "$OLD_VERSION"') > order[5][1],
    'upgrade.sh 健康检查失败后恢复旧版本号',
  );

  console.log(
    JSON.stringify(
      {
        ok: true,
        bundle: bundleName,
        files: entryCount,
        packageSha256: digest,
        checks: [
          'package-sha256',
          'package-ed25519-signature',
          'manifest-sha256sums',
          'manifest-ed25519-signature',
          'tamper-detection',
          'repo-public-key-parse-and-reject-forgery',
          'upgrade-script-order',
        ],
      },
      null,
      2,
    ),
  );
} finally {
  rmSync(work, { recursive: true, force: true });
}
