import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Test } from '@nestjs/testing';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import multipart from '@fastify/multipart';
import { and, eq, sql } from 'drizzle-orm';
import { AppModule } from '../src/app.module';
import { DATABASE } from '../src/common/db/database.module';
import { createDatabase, type Database } from '../src/common/db/db';
import { AllExceptionsFilter } from '../src/common/filters/all-exceptions.filter';
import { EnvelopeInterceptor } from '../src/common/interceptors/envelope.interceptor';
import { ZodValidationPipe } from '../src/common/pipes/zod-validation.pipe';
import { AesGcmService } from '../src/common/security/aes-gcm.service';
import { users } from '../src/common/db/schema/auth';
import { notifications } from '../src/common/db/schema/automation';
import { orgUnits } from '../src/common/db/schema/org';
import { collabDocShares } from '../src/common/db/schema/collab';
import { buildOrgPath } from '../src/modules/org/org.domain';
import { CollabReportsService } from '../src/modules/collab/collab-reports.service';
import { CollabSchedulesService } from '../src/modules/collab/collab-schedules.service';

const databaseUrl = process.env.TEST_DATABASE_URL;
const serverRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const describeWithDatabase = databaseUrl ? describe : describe.skip;
const PASSWORD = 'Atlas-WP34-strong!';

interface InjectResponse {
  statusCode: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
  rawPayload?: Buffer;
  json: <T = unknown>() => T;
}

interface Auth {
  cookie: string;
  csrf: string;
}

function setCookies(response: InjectResponse): string[] {
  const raw = response.headers['set-cookie'];
  if (!raw) return [];
  return Array.isArray(raw) ? raw : [raw];
}

function cookieHeader(response: InjectResponse): string {
  return setCookies(response)
    .map((cookie) => cookie.split(';')[0])
    .filter(Boolean)
    .join('; ');
}

function cookieValue(response: InjectResponse, name: string): string | undefined {
  const cookie = setCookies(response).find((item) => item.startsWith(`${name}=`));
  return cookie ? decodeURIComponent(cookie.slice(name.length + 1).split(';')[0] ?? '') : undefined;
}

function localDateString(date: Date, timeZone = 'Asia/Shanghai'): string {
  const parts: Record<string, string> = {};
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  for (const part of formatter.formatToParts(date)) {
    if (part.type !== 'literal') parts[part.type] = part.value;
  }
  return `${parts.year}-${parts.month}-${parts.day}`;
}

function multipartBody(
  filename: string,
  content: Buffer,
  contentType: string,
): { boundary: string; body: Buffer } {
  const boundary = `----atlas-wp34-${randomUUID()}`;
  const head = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\n` +
      `Content-Type: ${contentType}\r\n\r\n`,
    'utf8',
  );
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8');
  return { boundary, body: Buffer.concat([head, content, tail]) };
}

describeWithDatabase('WP-34 协同办公基础套件（COL-T01 ~ T04）', () => {
  let app: NestFastifyApplication;
  let database: Database;
  let pool: { end: () => Promise<void> };
  let admin: Auth;
  let manager: Auth;
  let dev: Auth;
  let mfg: Auth;
  let tenantId = '';
  let hqId = '';
  let rdId = '';
  let mfgDeptId = '';
  let managerId = '';
  let devId = '';
  let dev2Id = '';
  let mfgUserId = '';
  let disabledId = '';
  let announcementId = '';
  let reportId = '';
  let projectId = '';
  let docFolderId = '';
  let docxDocId = '';
  let pdfDocId = '';

  async function req(
    auth: Auth | null,
    method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
    url: string,
    payload?: unknown,
    extraHeaders: Record<string, string> = {},
  ): Promise<InjectResponse> {
    const headers: Record<string, string> = { ...extraHeaders };
    if (auth) {
      headers.cookie = auth.cookie;
      if (method !== 'GET') headers['x-csrf-token'] = auth.csrf;
    }
    return (await app.inject({
      method,
      url,
      headers,
      ...(payload === undefined ? {} : { payload: payload as object | Buffer }),
    })) as unknown as InjectResponse;
  }

  function data<T>(response: InjectResponse): T {
    return response.json<{ data: T }>().data;
  }

  function errorCode(response: InjectResponse): string {
    return response.json<{ error: { code: string } }>().error.code;
  }

  async function login(username: string): Promise<Auth> {
    const response = await req(null, 'POST', '/api/v1/auth/login', { username, password: PASSWORD });
    expect(response.statusCode, response.body).toBe(200);
    return { cookie: cookieHeader(response), csrf: cookieValue(response, 'atlas_csrf') ?? '' };
  }

  async function createUser(
    username: string,
    name: string,
    orgUnitId: string,
    managerUserId?: string,
  ): Promise<string> {
    const response = await req(admin, 'POST', '/api/v1/org/users', {
      username,
      name,
      password: PASSWORD,
      employments: [
        {
          orgUnitId,
          positionId: null,
          isPrimary: true,
          ...(managerUserId ? { managerId: managerUserId } : {}),
        },
      ],
    });
    expect(response.statusCode, response.body).toBe(201);
    return data<{ id: string }>(response).id;
  }

  async function assignRoleByCode(roleCode: string, userId: string): Promise<void> {
    const rolesRes = await req(admin, 'GET', '/api/v1/iam/roles');
    expect(rolesRes.statusCode, rolesRes.body).toBe(200);
    const role = data<{ items: Array<{ id: string; code: string }> }>(rolesRes).items.find(
      (item) => item.code === roleCode,
    );
    expect(role?.id).toBeTruthy();
    const assign = await req(admin, 'POST', `/api/v1/iam/roles/${role!.id}/assignments`, {
      subjectType: 'user',
      subjectId: userId,
    });
    expect(assign.statusCode, assign.body).toBe(200);
  }

  async function upload(
    auth: Auth,
    filename: string,
    content: Buffer,
    contentType: string,
  ): Promise<string> {
    const { boundary, body } = multipartBody(filename, content, contentType);
    const response = await req(auth, 'POST', '/api/v1/files/upload', body, {
      'content-type': `multipart/form-data; boundary=${boundary}`,
    });
    expect(response.statusCode, response.body).toBe(201);
    return data<{ fileId: string }>(response).fileId;
  }

  beforeAll(async () => {
    execFileSync(process.execPath, ['drizzle/migrate.mjs'], {
      cwd: serverRoot,
      env: { ...process.env, DATABASE_URL: databaseUrl },
      stdio: 'pipe',
    });
    const created = createDatabase(databaseUrl);
    database = created.db;
    pool = created.pool;
    await database.execute(sql`truncate table tenants cascade`);

    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(DATABASE)
      .useValue(database)
      .overrideProvider(AesGcmService)
      .useValue(new AesGcmService('wp34-test-master-key-0123456789'))
      .compile();
    app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    await app.register(multipart, {
      limits: { fileSize: 20 * 1024 * 1024, files: 1, fields: 10 },
    });
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(new ZodValidationPipe());
    app.useGlobalInterceptors(new EnvelopeInterceptor());
    app.useGlobalFilters(new AllExceptionsFilter());
    await app.init();
    await app.getHttpAdapter().getInstance().ready();

    const boot = await req(null, 'POST', '/api/v1/system/bootstrap', {
      companyName: 'WP34 协同办公测试企业',
      adminUsername: 'wp34admin',
      adminName: 'WP34 管理员',
      adminPassword: PASSWORD,
    });
    expect(boot.statusCode, boot.body).toBe(200);
    admin = await login('wp34admin');
    const adminRows = await database
      .select({ id: users.id, tenantId: users.tenantId })
      .from(users)
      .where(eq(users.username, 'wp34admin'))
      .limit(1);
    tenantId = adminRows[0]?.tenantId ?? '';
    const adminId = adminRows[0]?.id ?? '';
    expect(tenantId).toBeTruthy();

    hqId = randomUUID();
    rdId = randomUUID();
    mfgDeptId = randomUUID();
    await database.insert(orgUnits).values([
      {
        id: hqId,
        tenantId,
        typeCode: 'company',
        name: '总部',
        code: 'HQ',
        leaderId: adminId,
        path: buildOrgPath(null, hqId),
        depth: 0,
        sort: 10,
      },
      {
        id: rdId,
        tenantId,
        parentId: hqId,
        typeCode: 'dept',
        name: '研发部',
        code: 'RD',
        path: buildOrgPath(buildOrgPath(null, hqId), rdId),
        depth: 1,
        sort: 10,
      },
      {
        id: mfgDeptId,
        tenantId,
        parentId: hqId,
        typeCode: 'dept',
        name: '生产部',
        code: 'MFG',
        path: buildOrgPath(buildOrgPath(null, hqId), mfgDeptId),
        depth: 1,
        sort: 20,
      },
    ]);

    managerId = await createUser('wp34manager', '研发经理', rdId);
    devId = await createUser('wp34dev', '研发专员', rdId, managerId);
    dev2Id = await createUser('wp34dev2', '请假专员', rdId, managerId);
    mfgUserId = await createUser('wp34mfg', '生产专员', mfgDeptId);
    disabledId = await createUser('wp34disabled', '停用账号', rdId);
    await database.update(orgUnits).set({ leaderId: managerId }).where(eq(orgUnits.id, rdId));
    await database
      .update(users)
      .set({ mustChangePassword: false })
      .where(eq(users.tenantId, tenantId));
    await database.update(users).set({ status: 'disabled' }).where(eq(users.id, disabledId));

    await assignRoleByCode('manager', managerId);
    await assignRoleByCode('staff', devId);
    await assignRoleByCode('staff', dev2Id);
    await assignRoleByCode('staff', mfgUserId);

    manager = await login('wp34manager');
    dev = await login('wp34dev');
    mfg = await login('wp34mfg');
  });

  afterAll(async () => {
    if (app) await app.close();
    if (pool) await pool.end();
  });

  it('COL-T01 公告定向发布：研发部可见、阅读确认幂等、未读导出与一键催阅', async () => {
    const denied = await req(dev, 'POST', '/api/v1/collab/announcements', {
      title: '越权公告',
      content: '普通员工不可发布',
      targetAll: true,
    });
    expect(denied.statusCode).toBe(403);
    expect(errorCode(denied)).toBe('IAM_FORBIDDEN');

    const created = await req(admin, 'POST', '/api/v1/collab/announcements', {
      title: '研发部安全月通知',
      content: '请研发部全体同事完成安全月学习',
      pinned: true,
      targetAll: false,
      targetOrgIds: [rdId],
    });
    expect(created.statusCode, created.body).toBe(201);
    const announcement = data<{ id: string; recipientCount: number; readCount: number }>(created);
    announcementId = announcement.id;
    expect(announcement.recipientCount).toBe(3);

    const devList = await req(dev, 'GET', '/api/v1/collab/announcements?page=1&pageSize=20');
    expect(devList.statusCode, devList.body).toBe(200);
    const devItems = data<{ items: Array<{ id: string; isRead: boolean }> }>(devList).items;
    expect(devItems.map((item) => item.id)).toContain(announcementId);
    expect(devItems.find((item) => item.id === announcementId)?.isRead).toBe(false);

    const mfgList = await req(mfg, 'GET', '/api/v1/collab/announcements?page=1&pageSize=20');
    expect(mfgList.statusCode).toBe(200);
    expect(data<{ items: Array<{ id: string }> }>(mfgList).items.map((item) => item.id)).not.toContain(
      announcementId,
    );
    const mfgDetail = await req(mfg, 'GET', `/api/v1/collab/announcements/${announcementId}`);
    expect(mfgDetail.statusCode).toBe(403);
    expect(errorCode(mfgDetail)).toBe('IAM_FORBIDDEN');

    const firstRead = await req(dev, 'POST', `/api/v1/collab/announcements/${announcementId}/read`);
    expect(firstRead.statusCode, firstRead.body).toBe(200);
    const firstReadData = data<{ readAt: string; alreadyRead: boolean }>(firstRead);
    expect(firstReadData.alreadyRead).toBe(false);
    const secondRead = await req(dev, 'POST', `/api/v1/collab/announcements/${announcementId}/read`);
    const secondReadData = data<{ readAt: string; alreadyRead: boolean }>(secondRead);
    expect(secondReadData.alreadyRead).toBe(true);
    expect(secondReadData.readAt).toBe(firstReadData.readAt);

    const receipts = await req(admin, 'GET', `/api/v1/collab/announcements/${announcementId}/reads`);
    expect(receipts.statusCode, receipts.body).toBe(200);
    const receiptData = data<{
      recipientCount: number;
      readCount: number;
      unreadCount: number;
      read: Array<{ userId: string }>;
      unread: Array<{ userId: string }>;
    }>(receipts);
    expect(receiptData.recipientCount).toBe(3);
    expect(receiptData.readCount).toBe(1);
    expect(receiptData.unreadCount).toBe(2);
    expect(receiptData.read[0]?.userId).toBe(devId);
    expect(receiptData.unread.map((row) => row.userId).sort()).toEqual([dev2Id, managerId].sort());

    const exported = await req(admin, 'GET', `/api/v1/collab/announcements/${announcementId}/unread/export`);
    expect(exported.statusCode, exported.body).toBe(200);
    expect(String(exported.headers['content-type'])).toContain('spreadsheetml.sheet');
    expect(String(exported.headers['content-disposition'])).toContain('.xlsx');
    const exportBuffer = exported.rawPayload ?? Buffer.from(exported.body, 'binary');
    expect(exportBuffer.length).toBeGreaterThan(100);

    const reminded = await req(admin, 'POST', `/api/v1/collab/announcements/${announcementId}/remind`);
    expect(reminded.statusCode, reminded.body).toBe(200);
    const remindData = data<{ reminded: number; notificationIds: string[] }>(reminded);
    expect(remindData.reminded).toBe(2);
    expect(remindData.notificationIds).toHaveLength(2);
  });

  it('COL-T02 汇报：提交/批阅/评论、未交统计排除请假与停用、worker 提醒去重', async () => {
    const templates = await req(dev, 'GET', '/api/v1/collab/report-templates');
    expect(templates.statusCode).toBe(200);
    expect(data<Array<{ code: string }>>(templates).map((item) => item.code)).toEqual([
      'daily',
      'weekly',
      'monthly',
      'shift',
    ]);

    const reportDate = localDateString(new Date());
    const created = await req(dev, 'POST', '/api/v1/collab/reports', {
      templateCode: 'daily',
      title: '研发日报-12月',
      content: '完成协同办公接口联调',
      dataJson: { todayDone: '联调' },
      reportDate,
    });
    expect(created.statusCode, created.body).toBe(201);
    const report = data<{ id: string; status: string }>(created);
    reportId = report.id;
    expect(report.status).toBe('submitted');

    const duplicate = await req(dev, 'POST', '/api/v1/collab/reports', {
      templateCode: 'daily',
      title: '重复日报',
      content: '重复提交',
      reportDate,
    });
    expect(duplicate.statusCode).toBe(409);
    expect(errorCode(duplicate)).toBe('VALIDATION_FAILED');

    const devTeam = await req(dev, 'GET', '/api/v1/collab/reports?scope=team');
    expect(devTeam.statusCode).toBe(403);

    const teamList = await req(manager, 'GET', '/api/v1/collab/reports?scope=team&page=1&pageSize=20');
    expect(teamList.statusCode, teamList.body).toBe(200);
    expect(data<{ items: Array<{ id: string }> }>(teamList).items.map((item) => item.id)).toContain(
      reportId,
    );

    const reviewed = await req(manager, 'POST', `/api/v1/collab/reports/${reportId}/review`, {
      comment: '完成质量不错，继续保持',
    });
    expect(reviewed.statusCode, reviewed.body).toBe(200);
    const reviewedData = data<{ status: string; reviewComment: string; reviewerId: string }>(reviewed);
    expect(reviewedData.status).toBe('reviewed');
    expect(reviewedData.reviewComment).toBe('完成质量不错，继续保持');
    expect(reviewedData.reviewerId).toBe(managerId);

    const comment = await req(manager, 'POST', `/api/v1/collab/reports/${reportId}/comments`, {
      content: '明天补充联调结论',
    });
    expect(comment.statusCode, comment.body).toBe(201);
    const detail = await req(dev, 'GET', `/api/v1/collab/reports/${reportId}`);
    expect(detail.statusCode).toBe(200);
    const detailData = data<{ comments: Array<{ content: string }>; reviewComment: string }>(detail);
    expect(detailData.reviewComment).toBe('完成质量不错，继续保持');
    expect(detailData.comments.map((item) => item.content)).toContain('明天补充联调结论');

    const leave = await req(manager, 'POST', '/api/v1/collab/reports/leave-days', {
      userId: dev2Id,
      dates: [reportDate],
      reason: '年假',
    });
    expect(leave.statusCode, leave.body).toBe(200);
    expect(data<{ inserted: number }>(leave).inserted).toBe(1);

    const missingRes = await req(
      manager,
      'GET',
      `/api/v1/collab/reports/missing?date=${reportDate}&templateCode=daily`,
    );
    expect(missingRes.statusCode, missingRes.body).toBe(200);
    const missing = data<{
      expectedCount: number;
      submittedCount: number;
      leaveCount: number;
      missingCount: number;
      missing: Array<{ userId: string }>;
      excludedLeave: Array<{ userId: string }>;
    }>(missingRes);
    expect(missing.expectedCount).toBe(4);
    expect(missing.submittedCount).toBe(1);
    expect(missing.leaveCount).toBe(1);
    expect(missing.missingCount).toBe(2);
    expect(missing.excludedLeave.map((row) => row.userId)).toEqual([dev2Id]);
    expect(missing.missing.map((row) => row.userId).sort()).toEqual([managerId, mfgUserId].sort());
    expect(missing.missing.some((row) => row.userId === disabledId)).toBe(false);

    const devMissing = await req(dev, 'GET', `/api/v1/collab/reports/missing?date=${reportDate}`);
    expect(devMissing.statusCode).toBe(403);

    const reportsService = app.get(CollabReportsService);
    const scanTime = new Date(`${reportDate}T12:00:00.000Z`); // Asia/Shanghai 20:00
    const reminded = await reportsService.scanMissingReportReminders(scanTime);
    expect(reminded).toBe(2);
    expect(await reportsService.scanMissingReportReminders(scanTime)).toBe(0);

    const notificationRows = await database
      .select({ id: notifications.id, userId: notifications.userId })
      .from(notifications)
      .where(
        and(eq(notifications.tenantId, tenantId), eq(notifications.title, '工作日报未提交提醒')),
      );
    expect(notificationRows).toHaveLength(2);
    expect(notificationRows.map((row) => row.userId).sort()).toEqual([managerId, mfgUserId].sort());
  });

  it('COL-T03 日程：每周重复、参与人共享、完成幂等与会前 15 分钟提醒', async () => {
    const start = new Date(Date.now() + 30 * 60_000);
    start.setSeconds(0, 0);
    const end = new Date(start.getTime() + 60 * 60_000);
    const created = await req(dev, 'POST', '/api/v1/collab/schedules', {
      title: '研发周例会',
      description: '同步项目进展',
      location: '3F 会议室',
      startAt: start.toISOString(),
      endAt: end.toISOString(),
      participantIds: [mfgUserId],
      recurrenceRule: 'FREQ=WEEKLY;COUNT=3',
      reminderMinutes: 15,
    });
    expect(created.statusCode, created.body).toBe(201);
    const schedule = data<{ id: string; participants: Array<{ userId: string }> }>(created);
    expect(schedule.participants.map((row) => row.userId).sort()).toEqual(
      [devId, mfgUserId].sort(),
    );

    const from = new Date(start.getTime() - 86_400_000).toISOString();
    const to = new Date(start.getTime() + 25 * 86_400_000).toISOString();
    const listed = await req(
      mfg,
      'GET',
      `/api/v1/collab/schedules?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`,
    );
    expect(listed.statusCode, listed.body).toBe(200);
    const items = data<{
      items: Array<{
        scheduleId: string;
        occurrenceStart: string;
        completed: boolean;
        isOrganizer: boolean;
        participants: unknown[];
      }>;
    }>(listed).items;
    expect(items).toHaveLength(3);
    expect(items[0]?.scheduleId).toBe(schedule.id);
    expect(items[0]?.completed).toBe(false);
    expect(items[0]?.isOrganizer).toBe(false);
    expect(items[0]?.participants).toHaveLength(2);
    const expectedStarts = [0, 1, 2].map(
      (index) => new Date(start.getTime() + index * 7 * 86_400_000).toISOString(),
    );
    expect(items.map((item) => new Date(item.occurrenceStart).toISOString())).toEqual(expectedStarts);

    const detail = await req(mfg, 'GET', `/api/v1/collab/schedules/${schedule.id}`);
    expect(detail.statusCode).toBe(200);

    const invalidComplete = await req(mfg, 'POST', `/api/v1/collab/schedules/${schedule.id}/complete`, {
      occurrenceStart: new Date(start.getTime() + 86_400_000).toISOString(),
    });
    expect(invalidComplete.statusCode).toBe(400);
    expect(errorCode(invalidComplete)).toBe('VALIDATION_FAILED');

    const occurrenceStart = expectedStarts[0]!;
    const firstComplete = await req(
      mfg,
      'POST',
      `/api/v1/collab/schedules/${schedule.id}/complete`,
      { occurrenceStart },
    );
    expect(firstComplete.statusCode, firstComplete.body).toBe(200);
    const firstData = data<{ completedAt: string; alreadyCompleted: boolean }>(firstComplete);
    expect(firstData.alreadyCompleted).toBe(false);
    const secondComplete = await req(
      mfg,
      'POST',
      `/api/v1/collab/schedules/${schedule.id}/complete`,
      { occurrenceStart },
    );
    expect(secondComplete.statusCode).toBe(200);
    const secondData = data<{ completedAt: string; alreadyCompleted: boolean }>(secondComplete);
    expect(secondData.alreadyCompleted).toBe(true);
    expect(secondData.completedAt).toBe(firstData.completedAt);

    const schedulesService = app.get(CollabSchedulesService);
    const scanAt = new Date(start.getTime() - 15 * 60_000);
    const reminded = await schedulesService.scanScheduleReminders(scanAt);
    expect(reminded).toBe(1); // mfg 已完成该实例，只提醒 dev
    expect(await schedulesService.scanScheduleReminders(scanAt)).toBe(0);
    const reminderRows = await database
      .select({ id: notifications.id, userId: notifications.userId })
      .from(notifications)
      .where(
        and(eq(notifications.tenantId, tenantId), eq(notifications.title, '日程提醒：研发周例会')),
      );
    expect(reminderRows.map((row) => row.userId)).toEqual([devId]);
  });

  it('COL-T04 文档库：目录权限、DOCX/PDF 安全预览、外部门 403、分享过期 410 与 token 哈希', async () => {
    const deniedSpace = await req(dev, 'POST', '/api/v1/collab/docs/spaces', { name: '越权空间' });
    expect(deniedSpace.statusCode).toBe(403);

    const spaceRes = await req(admin, 'POST', '/api/v1/collab/docs/spaces', {
      name: '研发文档空间',
      description: '研发部内部文档',
    });
    expect(spaceRes.statusCode, spaceRes.body).toBe(201);
    const spaceId = data<{ id: string }>(spaceRes).id;

    const folderRes = await req(admin, 'POST', '/api/v1/collab/docs/folders', {
      spaceId,
      name: '研发部只读目录',
    });
    expect(folderRes.statusCode, folderRes.body).toBe(201);
    docFolderId = data<{ id: string }>(folderRes).id;

    const permRes = await req(admin, 'PUT', `/api/v1/collab/docs/folders/${docFolderId}/permissions`, {
      permissions: [
        { subjectType: 'org_unit', subjectId: rdId, access: 'read', includeSubOrg: true },
      ],
    });
    expect(permRes.statusCode, permRes.body).toBe(200);
    expect(data<{ permissions: unknown[] }>(permRes).permissions).toHaveLength(1);

    const devTree = await req(dev, 'GET', '/api/v1/collab/docs/tree');
    expect(devTree.statusCode).toBe(200);
    const devSpace = data<{ spaces: Array<{ id: string; canManage: boolean; folders: Array<{ id: string; access: string; permissions?: unknown[] }> }> }>(
      devTree,
    ).spaces.find((item) => item.id === spaceId);
    expect(devSpace?.canManage).toBe(false);
    expect(devSpace?.folders[0]?.access).toBe('read');
    expect(devSpace?.folders[0]?.permissions).toBeUndefined();

    const mfgTree = await req(mfg, 'GET', '/api/v1/collab/docs/tree');
    expect(mfgTree.statusCode).toBe(200);
    expect(data<{ spaces: unknown[] }>(mfgTree).spaces).toHaveLength(0);

    const devWrite = await req(dev, 'POST', '/api/v1/collab/docs/documents', {
      folderId: docFolderId,
      title: '越权上传',
      fileId: randomUUID(),
    });
    expect(devWrite.statusCode).toBe(403);

    const docxMime = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';
    const docxBuffer = readFileSync(
      join(serverRoot, 'node_modules', 'mammoth', 'test', 'test-data', 'single-paragraph.docx'),
    );
    const pdfBuffer = readFileSync(
      join(serverRoot, 'node_modules', 'pdf-parse', 'test', 'data', '01-valid.pdf'),
    );
    const docxFileId = await upload(admin, 'security.docx', docxBuffer, docxMime);
    const pdfFileId = await upload(admin, 'handbook.pdf', pdfBuffer, 'application/pdf');

    const docxDoc = await req(admin, 'POST', '/api/v1/collab/docs/documents', {
      folderId: docFolderId,
      title: '研发安全手册（DOCX）',
      fileId: docxFileId,
    });
    expect(docxDoc.statusCode, docxDoc.body).toBe(201);
    docxDocId = data<{ id: string; version: number }>(docxDoc).id;

    const pdfDoc = await req(admin, 'POST', '/api/v1/collab/docs/documents', {
      folderId: docFolderId,
      title: '研发流程手册（PDF）',
      fileId: pdfFileId,
    });
    expect(pdfDoc.statusCode, pdfDoc.body).toBe(201);
    pdfDocId = data<{ id: string }>(pdfDoc).id;

    const docxPreview = await req(dev, 'GET', `/api/v1/collab/docs/documents/${docxDocId}/preview`);
    expect(docxPreview.statusCode, docxPreview.body).toBe(200);
    const docxPreviewData = data<{ preview: { kind: string }; contentUrl: string }>(docxPreview);
    expect(docxPreviewData.preview.kind).toBe('docx');
    expect(docxPreviewData.contentUrl).toContain(`/collab/docs/documents/${docxDocId}/content`);

    const pdfPreview = await req(dev, 'GET', `/api/v1/collab/docs/documents/${pdfDocId}/preview`);
    expect(pdfPreview.statusCode, pdfPreview.body).toBe(200);
    expect(data<{ preview: { kind: string } }>(pdfPreview).preview.kind).toBe('pdf');

    const mfgPreview = await req(mfg, 'GET', `/api/v1/collab/docs/documents/${docxDocId}/preview`);
    expect(mfgPreview.statusCode).toBe(403);
    expect(errorCode(mfgPreview)).toBe('IAM_FORBIDDEN');
    const mfgContent = await req(mfg, 'GET', `/api/v1/collab/docs/documents/${docxDocId}/content`);
    expect(mfgContent.statusCode).toBe(403);

    const content = await req(dev, 'GET', `/api/v1/collab/docs/documents/${docxDocId}/content`);
    expect(content.statusCode).toBe(200);
    expect(content.headers['content-type']).toBe(docxMime);
    expect(content.headers['x-content-type-options']).toBe('nosniff');
    expect(content.headers['content-security-policy']).toBe('sandbox');
    expect(content.headers['cache-control']).toBe('private, no-store');
    const contentBuffer = content.rawPayload ?? Buffer.from(content.body, 'binary');
    expect(contentBuffer.equals(docxBuffer)).toBe(true);

    const devVersionDenied = await req(dev, 'POST', `/api/v1/collab/docs/documents/${docxDocId}/versions`, {
      fileId: pdfFileId,
      changeNote: '无权新增版本',
    });
    expect(devVersionDenied.statusCode).toBe(403);
    const newVersion = await req(admin, 'POST', `/api/v1/collab/docs/documents/${docxDocId}/versions`, {
      fileId: docxFileId,
      changeNote: '修订措辞',
    });
    expect(newVersion.statusCode, newVersion.body).toBe(201);
    expect(data<{ version: number }>(newVersion).version).toBe(2);
    const v1Preview = await req(dev, 'GET', `/api/v1/collab/docs/documents/${docxDocId}/preview?version=1`);
    expect(v1Preview.statusCode).toBe(200);
    expect(data<{ document: { version: number } }>(v1Preview).document.version).toBe(1);

    const pastShare = await req(admin, 'POST', `/api/v1/collab/docs/documents/${docxDocId}/shares`, {
      expiresAt: new Date(Date.now() - 60_000).toISOString(),
    });
    expect(pastShare.statusCode).toBe(400);
    expect(errorCode(pastShare)).toBe('VALIDATION_FAILED');

    const shareRes = await req(admin, 'POST', `/api/v1/collab/docs/documents/${docxDocId}/shares`, {
      expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
    });
    expect(shareRes.statusCode, shareRes.body).toBe(201);
    const share = data<{ id: string; token: string; shareUrl: string }>(shareRes);
    expect(share.shareUrl).toBe(`/public/doc-share/${share.token}`);
    const shareRows = await database
      .select({ tokenHash: collabDocShares.tokenHash })
      .from(collabDocShares)
      .where(eq(collabDocShares.id, share.id))
      .limit(1);
    const expectedHash = createHash('sha256').update(share.token).digest('hex');
    expect(shareRows[0]?.tokenHash).toBe(expectedHash);
    expect(shareRows[0]?.tokenHash).not.toBe(share.token);

    const publicPreview = await req(null, 'GET', `/api/v1/public/doc-shares/${share.token}`);
    expect(publicPreview.statusCode, publicPreview.body).toBe(200);
    expect(data<{ preview: { kind: string } }>(publicPreview).preview.kind).toBe('docx');

    const publicContent = await req(null, 'GET', `/api/v1/public/doc-shares/${share.token}/content`);
    expect(publicContent.statusCode).toBe(200);
    expect(publicContent.headers['x-content-type-options']).toBe('nosniff');
    expect(publicContent.headers['content-security-policy']).toBe('sandbox');
    const publicBuffer = publicContent.rawPayload ?? Buffer.from(publicContent.body, 'binary');
    expect(publicBuffer.equals(docxBuffer)).toBe(true);

    const notFound = await req(null, 'GET', '/api/v1/public/doc-shares/not-a-real-token-value');
    expect(notFound.statusCode).toBe(404);

    await database
      .update(collabDocShares)
      .set({ expiresAt: new Date(Date.now() - 60_000) })
      .where(eq(collabDocShares.id, share.id));
    const expired = await req(null, 'GET', `/api/v1/public/doc-shares/${share.token}`);
    expect(expired.statusCode).toBe(410);
    expect(errorCode(expired)).toBe('COLLAB_SHARE_EXPIRED');

    const secondShareRes = await req(admin, 'POST', `/api/v1/collab/docs/documents/${docxDocId}/shares`, {});
    expect(secondShareRes.statusCode, secondShareRes.body).toBe(201);
    const secondShare = data<{ id: string; token: string }>(secondShareRes);
    const revoked = await req(admin, 'DELETE', `/api/v1/collab/docs/shares/${secondShare.id}`);
    expect(revoked.statusCode, revoked.body).toBe(200);
    const revokedPreview = await req(null, 'GET', `/api/v1/public/doc-shares/${secondShare.token}`);
    expect(revokedPreview.statusCode).toBe(410);
    expect(errorCode(revokedPreview)).toBe('COLLAB_SHARE_EXPIRED');

    const docsList = await req(dev, 'GET', `/api/v1/collab/docs/documents?folderId=${docFolderId}`);
    expect(docsList.statusCode).toBe(200);
    expect(data<{ items: Array<{ id: string }> }>(docsList).items).toHaveLength(2);
  });

  it('轻量项目：项目/版本/任务看板状态流转、评论与时间线', async () => {
    const created = await req(dev, 'POST', '/api/v1/collab/projects', {
      code: 'WP34-PROJ',
      name: '协同办公试点项目',
      description: '验证轻量项目管理',
      startDate: '2026-12-01',
      endDate: '2026-12-31',
    });
    expect(created.statusCode, created.body).toBe(201);
    const project = data<{ id: string; canManage: boolean }>(created);
    projectId = project.id;
    expect(project.canManage).toBe(true);

    const duplicate = await req(dev, 'POST', '/api/v1/collab/projects', {
      code: 'WP34-PROJ',
      name: '重复编码',
    });
    expect(duplicate.statusCode).toBe(409);

    const versionRes = await req(dev, 'POST', `/api/v1/collab/projects/${projectId}/versions`, {
      name: 'v1.0',
    });
    expect(versionRes.statusCode, versionRes.body).toBe(201);
    const versionId = data<{ id: string }>(versionRes).id;

    const taskRes = await req(dev, 'POST', `/api/v1/collab/projects/${projectId}/tasks`, {
      title: '完成公告回执页面',
      description: '展示已读未读并支持导出',
      versionId,
      assigneeId: mfgUserId,
      priority: 'high',
    });
    expect(taskRes.statusCode, taskRes.body).toBe(201);
    const task = data<{ id: string; status: string; versionName: string }>(taskRes);
    expect(task.status).toBe('todo');
    expect(task.versionName).toBe('v1.0');

    const updated = await req(mfg, 'PATCH', `/api/v1/collab/tasks/${task.id}`, {
      status: 'in_progress',
    });
    expect(updated.statusCode, updated.body).toBe(200);
    expect(data<{ status: string }>(updated).status).toBe('in_progress');

    const comment = await req(mfg, 'POST', `/api/v1/collab/tasks/${task.id}/comments`, {
      content: '接口字段已确认',
    });
    expect(comment.statusCode, comment.body).toBe(201);

    const taskDetail = await req(dev, 'GET', `/api/v1/collab/tasks/${task.id}`);
    expect(taskDetail.statusCode).toBe(200);
    const taskDetailData = data<{ comments: Array<{ content: string }> }>(taskDetail);
    expect(taskDetailData.comments.map((item) => item.content)).toContain('接口字段已确认');

    const timeline = await req(dev, 'GET', `/api/v1/collab/projects/${projectId}/timeline?limit=50`);
    expect(timeline.statusCode, timeline.body).toBe(200);
    const actions = data<{ items: Array<{ action: string }> }>(timeline).items.map(
      (item) => item.action,
    );
    expect(actions).toContain('project.created');
    expect(actions).toContain('version.created');
    expect(actions).toContain('task.created');
    expect(actions).toContain('task.status_changed');
    expect(actions).toContain('comment.created');

    const detail = await req(dev, 'GET', `/api/v1/collab/projects/${projectId}`);
    expect(detail.statusCode).toBe(200);
    const detailData = data<{ tasks: Array<{ status: string }>; statusCounts: Record<string, number>; progress: number }>(
      detail,
    );
    expect(detailData.statusCounts.in_progress).toBe(1);
    expect(detailData.progress).toBe(0);

    const allProjects = await req(mfg, 'GET', '/api/v1/collab/projects');
    expect(allProjects.statusCode).toBe(200);
    expect(
      data<{ items: Array<{ id: string }> }>(allProjects).items.some((item) => item.id === projectId),
    ).toBe(true);
  });
});