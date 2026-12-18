import { execFileSync } from 'node:child_process';
import { createHash, generateKeyPairSync, randomUUID, sign } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Test } from '@nestjs/testing';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { eq, sql } from 'drizzle-orm';
import { AppModule } from '../src/app.module';
import { DATABASE } from '../src/common/db/database.module';
import { createDatabase, type Database } from '../src/common/db/db';
import { AllExceptionsFilter } from '../src/common/filters/all-exceptions.filter';
import { EnvelopeInterceptor } from '../src/common/interceptors/envelope.interceptor';
import { ZodValidationPipe } from '../src/common/pipes/zod-validation.pipe';
import { env } from '../src/common/config/env';
import { backupRecords, tenants, upgradeJobs } from '../src/common/db/schema/system';
import { auditLogs } from '../src/common/db/schema/report';
import { userSessions, users } from '../src/common/db/schema/auth';
import type { AuthContext } from '../src/modules/auth/auth.types';
import {
  canonicalize,
  LICENSE_PUBLIC_KEY_TOKEN,
  parseLicenseFile,
  type LicensePayload,
} from '../src/modules/system/license.crypto';
import { LicenseService } from '../src/modules/system/license.service';
import { BackupService, sha256File } from '../src/modules/system/backup.service';
import { FILE_STORAGE, type FileStorage } from '../src/modules/file/file.storage';
import { ConfigService } from '../src/modules/config/config.service';
import { MonitorService } from '../src/modules/system/monitor.service';
import {
  UPGRADE_AGENT_TOKEN,
  UpgradeService,
  type UpgradeAgent,
} from '../src/modules/system/upgrade.service';

const databaseUrl = process.env.TEST_DATABASE_URL;
const serverRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const describeWithDatabase = databaseUrl ? describe : describe.skip;

const { privateKey, publicKey } = generateKeyPairSync('ed25519');
const testPublicKey = publicKey
  .export({ format: 'der', type: 'spki' })
  .subarray(12)
  .toString('base64');

function makeLicense(payload: LicensePayload, key = privateKey): string {
  const signature = sign(null, Buffer.from(canonicalize(payload), 'utf8'), key).toString('base64');
  return Buffer.from(JSON.stringify({ ...payload, signature }), 'utf8').toString('base64');
}

let stubDir = '';
let stubRestoreBin = '/bin/true';

/** Windows 本机无 PostgreSQL 客户端时，用最小可执行桩验证备份编排/归档/恢复调用链。 */
async function preparePgStub(): Promise<void> {
  if (process.platform !== 'win32') return;
  const configured = process.env.PG_DUMP_BIN;
  if (configured && existsSync(configured)) return;
  const csc = 'C:\\Windows\\Microsoft.NET\\Framework64\\v4.0.30319\\csc.exe';
  if (!existsSync(csc)) return;
  stubDir = await mkdtemp(join(tmpdir(), 'atlas-pg-stub-'));
  stubRestoreBin = join(stubDir, 'pg_stub.exe');
  const source = join(stubDir, 'pg_stub.cs');
  await writeFile(
    source,
    [
      'using System;',
      'using System.IO;',
      'class Program {',
      '  static int Main(string[] args) {',
      '    for (int i = 0; i < args.Length - 1; i++) {',
      '      if (args[i] == "--file") { File.WriteAllText(args[i + 1], "-- Atlas test pg_dump stub --"); }',
      '    }',
      '    return 0;',
      '  }',
      '}',
    ].join('\n'),
    'utf8',
  );
  execFileSync(csc, ['/nologo', '/target:exe', `/out:${stubRestoreBin}`, source], {
    windowsHide: true,
  });
  process.env.PG_DUMP_BIN = stubRestoreBin;
  process.env.PG_RESTORE_BIN = stubRestoreBin;
}

const fakeAgent: UpgradeAgent = {
  async apply() {
    return { accepted: true, message: '测试升级代理已接单' };
  },
};

describeWithDatabase('WP-25 授权、备份、升级与系统监控', () => {
  let app: NestFastifyApplication;
  let database: Database;
  let pool: { end: () => Promise<void> };
  let tenantId: string;
  let userId: string;
  let auth: AuthContext;
  let licensesService: LicenseService;
  let backups: BackupService;
  let upgrades: UpgradeService;
  let monitor: MonitorService;
  let cookie = '';
  let backupDir = '';
  let upgradeDir = '';
  let backupId = '';

  function cookieHeader(response: { headers: Record<string, unknown> }): string {
    const raw = response.headers['set-cookie'];
    const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? [raw] : [];
    return list.map((item) => String(item).split(';')[0]).join('; ');
  }

  function cookieValue(response: { headers: Record<string, unknown> }, name: string): string {
    const raw = response.headers['set-cookie'];
    const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? [raw] : [];
    const found = list.map(String).find((item) => item.startsWith(`${name}=`));
    return found ? decodeURIComponent(found.slice(name.length + 1).split(';')[0] ?? '') : '';
  }

  async function loadAuth(passwordHash: string): Promise<AuthContext> {
    const [tenant] = await database.select().from(tenants).where(eq(tenants.id, tenantId));
    const [user] = await database.select().from(users).where(eq(users.id, userId));
    if (!tenant || !user) throw new Error('测试租户或管理员不存在');
    return {
      tenant,
      user,
      session: { id: randomUUID(), ip: '127.0.0.1' },
      via: 'web',
      currentUser: {
        id: user.id,
        username: user.username,
        name: user.name,
        isConfigAdmin: true,
        permissions: ['*'],
        dataScope: 'all',
        configVersion: tenant.configVersion,
        mustChangePassword: false,
      },
    } as unknown as AuthContext;
  }

  async function login(): Promise<void> {
    const first = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { username: 'wp25admin', password: 'Atlas-WP25-strong!' },
    });
    expect(first.statusCode, first.body).toBe(200);
    const changed = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/change-password',
      headers: {
        cookie: cookieHeader(first),
        'x-csrf-token': cookieValue(first, 'atlas_csrf'),
      },
      payload: { currentPassword: 'Atlas-WP25-strong!', newPassword: 'Atlas-WP25-strong2!' },
    });
    expect(changed.statusCode, changed.body).toBe(200);
    const second = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      payload: { username: 'wp25admin', password: 'Atlas-WP25-strong2!' },
    });
    expect(second.statusCode, second.body).toBe(200);
    cookie = cookieHeader(second);
  }

  beforeAll(async () => {
    execFileSync(process.execPath, ['drizzle/migrate.mjs'], {
      cwd: serverRoot,
      env: { ...process.env, DATABASE_URL: databaseUrl },
      stdio: 'pipe',
    });
    const created = createDatabase(databaseUrl!);
    database = created.db;
    pool = created.pool;
    await database.execute(sql`truncate table tenants cascade`);

    backupDir = await mkdtempPath('atlas-wp25-backup-');
    await preparePgStub();
    upgradeDir = await mkdtempPath('atlas-wp25-upgrade-');
    env.DATABASE_URL = databaseUrl;
    env.ATLAS_BACKUP_DIR = backupDir;
    env.ATLAS_UPGRADE_DIR = upgradeDir;
    env.ATLAS_UPGRADE_PUBLIC_KEY = testPublicKey;

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(DATABASE)
      .useValue(database)
      .overrideProvider(LICENSE_PUBLIC_KEY_TOKEN)
      .useValue(testPublicKey)
      .overrideProvider(UPGRADE_AGENT_TOKEN)
      .useValue(fakeAgent)
      .compile();
    app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(new ZodValidationPipe());
    app.useGlobalInterceptors(new EnvelopeInterceptor());
    app.useGlobalFilters(new AllExceptionsFilter());
    await app.init();
    await app.getHttpAdapter().getInstance().ready();

    const boot = await app.inject({
      method: 'POST',
      url: '/api/v1/system/bootstrap',
      payload: {
        companyName: 'WP25 系统运维测试企业',
        adminUsername: 'wp25admin',
        adminName: 'WP25 管理员',
        adminPassword: 'Atlas-WP25-strong!',
      },
    });
    expect(boot.statusCode, boot.body).toBe(200);
    const [tenant] = await database.select().from(tenants).limit(1);
    const [user] = await database.select().from(users).limit(1);
    if (!tenant || !user) throw new Error('测试租户初始化失败');
    tenantId = tenant.id;
    userId = user.id;
    await database.update(users).set({ isSuperAdmin: true }).where(eq(users.id, userId));
    auth = await loadAuth(user.passwordHash);

    licensesService = app.get(LicenseService);
    backups = app.get(BackupService);
    upgrades = app.get(UpgradeService);
    monitor = app.get(MonitorService);
    await login();
  }, 90_000);

  afterAll(async () => {
    await app?.close();
    await pool?.end();
    await rm(backupDir, { recursive: true, force: true });
    await rm(upgradeDir, { recursive: true, force: true });
    if (stubDir) await rm(stubDir, { recursive: true, force: true });
  });

  it('LIC-T01 未导入授权进入 30 天试用，服务账号不占人头', async () => {
    await database.insert(users).values([
      {
        tenantId,
        username: 'wp25-human-1',
        name: '人工员工 1',
        passwordHash: 'x',
        status: 'active',
      },
      {
        tenantId,
        username: 'wp25-human-2',
        name: '人工员工 2',
        passwordHash: 'x',
        status: 'active',
      },
      {
        tenantId,
        username: 'wp25-service',
        name: '开放接口服务账号',
        passwordHash: 'x',
        status: 'active',
        isServiceAccount: true,
      },
      {
        tenantId,
        username: 'wp25-disabled',
        name: '停用员工',
        passwordHash: 'x',
        status: 'disabled',
      },
    ]);
    const status = await licensesService.getStatus(tenantId);
    expect(status.mode).toBe('trial');
    expect(status.maxActiveUsers).toBe(30);
    expect(status.activeHumanUsers).toBe(3);
    expect(status.canWrite).toBe(true);
    expect(status.canAddUsers).toBe(true);
  });

  it('LIC-T02 Ed25519 签名校验拒绝篡改，导入后按授权人头限制新增', async () => {
    const payload: LicensePayload = {
      version: 1,
      customerName: 'WP25 制造企业',
      maxActiveUsers: 4,
      enabledModules: ['factory', 'plugin_inventory', 'ai_config'],
      expiresAt: new Date(Date.now() + 365 * 86_400_000).toISOString(),
      issuedAt: new Date().toISOString(),
    };
    const key = makeLicense(payload);
    expect(parseLicenseFile(key, testPublicKey).payload.customerName).toBe('WP25 制造企业');

    const raw = JSON.parse(Buffer.from(key, 'base64').toString('utf8')) as Record<string, unknown>;
    const tampered = Buffer.from(JSON.stringify({ ...raw, maxActiveUsers: 999 }), 'utf8').toString(
      'base64',
    );
    expect(() => parseLicenseFile(tampered, testPublicKey)).toThrow();

    const imported = await licensesService.importLicense(auth, key);
    expect(imported.mode).toBe('licensed');
    expect(imported.maxActiveUsers).toBe(4);
    await expect(licensesService.assertCanAddHumanUser(tenantId, 1)).resolves.toBeUndefined();
    await expect(licensesService.assertCanAddHumanUser(tenantId, 2)).rejects.toMatchObject({
      code: 'SYS_LICENSE_LIMIT_REACHED',
    });
  });

  it('LIC-T03 到期后 14 天宽限可写，超期只禁止新建', async () => {
    const gracePayload: LicensePayload = {
      version: 1,
      customerName: 'WP25 宽限期企业',
      maxActiveUsers: 10,
      enabledModules: ['factory'],
      expiresAt: new Date(Date.now() - 24 * 60 * 60 * 1_000).toISOString(),
      issuedAt: new Date(Date.now() - 366 * 86_400_000).toISOString(),
    };
    await licensesService.importLicense(auth, makeLicense(gracePayload));
    const grace = await licensesService.getStatus(tenantId);
    expect(grace.mode).toBe('grace');
    expect(grace.canWrite).toBe(true);

    await new Promise((resolve) => setTimeout(resolve, 5));
    const expiredPayload: LicensePayload = {
      ...gracePayload,
      expiresAt: new Date(Date.now() - 15 * 24 * 60 * 60 * 1_000).toISOString(),
    };
    await licensesService.importLicense(auth, makeLicense(expiredPayload));
    const expired = await licensesService.getStatus(tenantId);
    expect(expired.mode).toBe('expired');
    expect(expired.canWrite).toBe(false);
    await expect(licensesService.assertWriteAllowed(tenantId)).rejects.toMatchObject({
      code: 'SYS_LICENSE_EXPIRED',
    });
  });

  it('BACKUP-T01 生成 pg_dump 归档、manifest 与 SHA-256 校验', async () => {
    const created = await backups.createBackup(tenantId, userId);
    backupId = created.id;
    expect(created.status).toBe('completed');
    expect(created.sizeBytes).toBeGreaterThan(0);
    expect(created.sha256).toMatch(/^[a-f0-9]{64}$/);

    const records = await database
      .select()
      .from(backupRecords)
      .where(eq(backupRecords.tenantId, tenantId));
    expect(records.length).toBeGreaterThanOrEqual(1);
    const file = await backups.downloadPath(tenantId, created.id);
    expect(existsSync(file.path)).toBe(true);
    expect(await sha256File(file.path)).toBe(created.sha256);
  }, 60_000);

  it('BACKUP-T02 恢复要求二次密码，归档哈希校验通过后才调用宿主机 pg_restore', async () => {
    process.env.PG_RESTORE_BIN = stubRestoreBin;
    const [freshUser] = await database.select().from(users).where(eq(users.id, userId));
    if (!freshUser) throw new Error('管理员不存在');
    const restoreAuth = await loadAuth(freshUser.passwordHash);
    await expect(
      backups.restoreBackup(restoreAuth, backupId, 'wrong-password'),
    ).rejects.toMatchObject({ code: 'AUTH_INVALID_CREDENTIALS' });
    await expect(
      backups.restoreBackup(restoreAuth, backupId, 'Atlas-WP25-strong2!'),
    ).resolves.toEqual({ restored: true });
  }, 60_000);

  it('BACKUP-T03 配置 MinIO 后对象与清单进入归档并可校验', async () => {
    const previous = {
      endpoint: env.S3_ENDPOINT,
      accessKey: env.S3_ACCESS_KEY,
      secretKey: env.S3_SECRET_KEY,
    };
    env.S3_ENDPOINT = 'http://127.0.0.1:9000';
    env.S3_ACCESS_KEY = 'test-access';
    env.S3_SECRET_KEY = 'test-secret';
    try {
      const storage = app.get<FileStorage>(FILE_STORAGE);
      await storage.put(
        env.S3_BUCKET,
        'wp25/tenant/notice.txt',
        Buffer.from('对象备份内容', 'utf8'),
        'text/plain',
      );
      const created = await backups.createBackup(tenantId, userId);
      expect(created.status).toBe('completed');
      const path = (await backups.downloadPath(tenantId, created.id)).path;
      const manifest = JSON.parse(
        execFileSync('tar', ['-xOf', path, './manifest.json'], { encoding: 'utf8' }),
      ) as {
        objects: { bucket: string; items: Array<{ key: string; file: string; sha256: string }> };
      };
      expect(manifest.objects.bucket).toBe(env.S3_BUCKET);
      const item = manifest.objects.items.find((row) => row.key === 'wp25/tenant/notice.txt');
      expect(item).toBeTruthy();
      expect(item!.file).toMatch(/^objects\/\d{6}\.bin$/);
      const objectBytes = execFileSync('tar', ['-xOf', path, `./${item!.file}`]);
      expect(createHash('sha256').update(objectBytes).digest('hex')).toBe(item!.sha256);
    } finally {
      env.S3_ENDPOINT = previous.endpoint;
      env.S3_ACCESS_KEY = previous.accessKey;
      env.S3_SECRET_KEY = previous.secretKey;
    }
  }, 60_000);

  it('CFG-T25 备份计划只创建变更集，apply 后才写入设置', async () => {
    const config = app.get(ConfigService);
    const before = await backups.getSettings(tenantId);
    expect(before).toEqual({ schedule: '03:00', retention: 14 });
    const draft = await backups.updateSettings(auth, { schedule: '04:30', retention: 7 });
    const changeset = draft.changeset as { id: string; status: string };
    expect(changeset.status).toBe('validated');
    expect(await backups.getSettings(tenantId)).toEqual(before);
    await config.applyChangeset(auth, changeset.id, true);
    expect(await backups.getSettings(tenantId)).toEqual({ schedule: '04:30', retention: 7 });
  });

  it('UPGRADE-T01 分片合并校验 SHA-256 与 Ed25519，异步任务可查询', async () => {
    const bytes = Buffer.from('atlas-upgrade-package-for-wp25-test');
    const sha256 = createHashHex(bytes);
    const signature = sign(null, Buffer.from(sha256, 'utf8'), privateKey).toString('base64');
    const init = await upgrades.initUpload(auth, {
      filename: 'atlas-upgrade.tar.gz',
      totalSize: bytes.length,
      totalParts: 2,
      sha256,
      signature,
      version: '9.9.9',
    });
    const half = Math.ceil(bytes.length / 2);
    await upgrades.uploadPart(auth, init.uploadId, 1, bytes.subarray(0, half));
    await upgrades.uploadPart(auth, init.uploadId, 2, bytes.subarray(half));
    const completed = await upgrades.complete(auth, init.uploadId, sha256);
    expect(completed.verified).toBe(true);

    const job = await upgrades.apply(auth, init.uploadId);
    expect(job.status).toBe('running');
    await mkdir(join(upgradeDir, 'jobs'), { recursive: true });
    await writeFile(
      join(upgradeDir, 'jobs', `${job.id}.json`),
      JSON.stringify({ status: 'succeeded', stage: 'health_check', message: '升级完成' }),
      'utf8',
    );
    const synced = await upgrades.getJob(auth, job.id);
    expect(synced.status).toBe('succeeded');
    expect(synced.stage).toBe('health_check');
    const jobs = await database
      .select()
      .from(upgradeJobs)
      .where(eq(upgradeJobs.tenantId, tenantId));
    expect(jobs).toHaveLength(1);
  });

  it('UPGRADE-T02 篡改字节或错误签名不会进入升级代理', async () => {
    const bytes = Buffer.from('tampered-upgrade');
    const sha256 = createHashHex(bytes);
    const wrongSignature = sign(null, Buffer.from('different', 'utf8'), privateKey).toString(
      'base64',
    );
    const init = await upgrades.initUpload(auth, {
      filename: 'tampered.tar.gz',
      totalSize: bytes.length,
      totalParts: 1,
      sha256,
      signature: wrongSignature,
    });
    await upgrades.uploadPart(auth, init.uploadId, 1, bytes);
    await expect(upgrades.complete(auth, init.uploadId, sha256)).rejects.toMatchObject({
      code: 'SYS_UPGRADE_INVALID',
    });
  });

  it('MON-T01 监控指标覆盖在线用户、24h 错误、磁盘、备份与授权', async () => {
    await database.insert(userSessions).values({
      tenantId,
      userId,
      tokenHash: `wp25-session-${randomUUID()}`,
      clientType: 'web',
      expiresAt: new Date(Date.now() + 3_600_000),
      lastActiveAt: new Date(),
    });
    await database.insert(auditLogs).values({
      tenantId,
      userId,
      action: 'wp25.monitor.test',
      result: 'failed',
      detail: { reason: 'test' },
    });
    const metrics = await monitor.getMetrics(auth);
    expect(metrics.onlineUsers).toBeGreaterThanOrEqual(1);
    expect(metrics.errors24h).toBeGreaterThanOrEqual(1);
    expect((metrics.disk as { totalBytes: number }).totalBytes).toBeGreaterThan(0);
    expect((metrics.license as { mode: string }).mode).toBe('expired');
    const diagnostics = await monitor.exportDiagnostics(auth);
    const text = diagnostics.buffer.toString('utf8');
    expect(text).toContain('atlas-diagnostics-v1');
    expect(text).not.toContain('WP25 系统运维测试企业');
    expect(text).not.toContain('passwordHash');
  });

  it('API-T01 /system/license 与 /system/metrics 对管理员可用', async () => {
    const licenseResponse = await app.inject({
      method: 'GET',
      url: '/api/v1/system/license',
      headers: { cookie },
    });
    expect(licenseResponse.statusCode, licenseResponse.body).toBe(200);
    const licenseBody = JSON.parse(licenseResponse.body) as {
      data: { mode: string; maxActiveUsers: number };
    };
    expect(licenseBody.data.mode).toBe('expired');

    const metricsResponse = await app.inject({
      method: 'GET',
      url: '/api/v1/system/metrics',
      headers: { cookie },
    });
    expect(metricsResponse.statusCode, metricsResponse.body).toBe(200);
  });
});

async function mkdtempPath(prefix: string): Promise<string> {
  return mkdtemp(join(tmpdir(), prefix));
}

function createHashHex(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex');
}
