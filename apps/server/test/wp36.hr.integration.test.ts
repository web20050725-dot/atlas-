import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Test } from '@nestjs/testing';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { and, asc, eq, sql } from 'drizzle-orm';
import { AppModule } from '../src/app.module';
import { DATABASE } from '../src/common/db/database.module';
import { createDatabase, type Database } from '../src/common/db/db';
import { AllExceptionsFilter } from '../src/common/filters/all-exceptions.filter';
import { EnvelopeInterceptor } from '../src/common/interceptors/envelope.interceptor';
import { ZodValidationPipe } from '../src/common/pipes/zod-validation.pipe';
import { AesGcmService } from '../src/common/security/aes-gcm.service';
import { users } from '../src/common/db/schema/auth';
import { domainEvents } from '../src/common/db/schema/automation';
import { flowTasks } from '../src/common/db/schema/flow';
import { hrLeaveLedger } from '../src/common/db/schema/hr';
import { objectDefs, records } from '../src/common/db/schema/meta';
import { orgUnits } from '../src/common/db/schema/org';
import { buildOrgPath } from '../src/modules/org/org.domain';
import { AutomationService } from '../src/modules/automation/automation.service';
import { HrService } from '../src/modules/hr/hr.service';

const databaseUrl = process.env.TEST_DATABASE_URL;
const serverRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const describeWithDatabase = databaseUrl ? describe : describe.skip;
const PASSWORD = 'Atlas-WP36-strong!';
const MONTH = '2026-12';

interface InjectResponse {
  statusCode: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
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

describeWithDatabase('WP-36 HR 考勤排班、假期余额与绩效考核业务包（HR-T01 ~ T03）', () => {
  let app: NestFastifyApplication;
  let database: Database;
  let pool: { end: () => Promise<void> };
  let automation: AutomationService;
  let hr: HrService;
  let admin: Auth;
  let manager: Auth;
  let employee: Auth;
  let outsider: Auth;
  let tenantId = '';
  let hqId = '';
  let deptId = '';
  let teamId = '';
  let otherDeptId = '';
  let adminId = '';
  let managerId = '';
  let employeeId = '';
  let outsiderId = '';
  let groupId = '';
  let groupRejectId = '';
  let groupWifiId = '';
  let shiftId = '';
  let leaveTypeId = '';
  let leaveBalanceId = '';
  let planId = '';
  let evalEmpId = '';
  let evalMgrId = '';
  let attendanceRecordId = '';

  async function req(
    auth: Auth | null,
    method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE',
    url: string,
    payload?: unknown,
  ): Promise<InjectResponse> {
    const headers: Record<string, string> = {};
    if (auth) {
      headers.cookie = auth.cookie;
      if (method !== 'GET') headers['x-csrf-token'] = auth.csrf;
    }
    return (await app.inject({
      method,
      url,
      headers,
      ...(payload === undefined ? {} : { payload: payload as object }),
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

  async function apply(changesetId: string): Promise<void> {
    const response = await req(admin, 'POST', `/api/v1/config/changesets/${changesetId}/apply`, {
      confirmHighRisk: true,
    });
    expect(response.statusCode, response.body).toBe(200);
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
    expect(role?.id, `角色不存在：${roleCode}`).toBeTruthy();
    const assign = await req(admin, 'POST', `/api/v1/iam/roles/${role!.id}/assignments`, {
      subjectType: 'user',
      subjectId: userId,
    });
    expect(assign.statusCode, assign.body).toBe(200);
  }

  async function createRecord(
    auth: Auth,
    objectCode: string,
    recordData: Record<string, unknown>,
    submit = false,
  ): Promise<{ id: string; version: number; title: string; data: Record<string, unknown> }> {
    const response = await req(auth, 'POST', `/api/v1/records/${objectCode}`, {
      data: recordData,
      submit,
    });
    expect(response.statusCode, response.body).toBe(201);
    return data(response);
  }

  async function getRecord(
    auth: Auth,
    objectCode: string,
    recordId: string,
  ): Promise<{ id: string; version: number; data: Record<string, unknown>; title: string }> {
    const response = await req(auth, 'GET', `/api/v1/records/${objectCode}/${recordId}`);
    expect(response.statusCode, response.body).toBe(200);
    return data(response);
  }

  async function processOutbox(): Promise<void> {
    const events = await database
      .select()
      .from(domainEvents)
      .where(eq(domainEvents.tenantId, tenantId))
      .orderBy(asc(domainEvents.createdAt));
    for (const event of events) {
      await automation.handleEvent(event);
    }
  }

  async function approveRecordFlow(
    auth: Auth,
    recordId: string,
    expectedAssigneeId: string,
  ): Promise<void> {
    const tasks = await database
      .select()
      .from(flowTasks)
      .where(
        and(
          eq(flowTasks.tenantId, tenantId),
          eq(flowTasks.recordId, recordId),
          eq(flowTasks.status, 'pending'),
        ),
      );
    expect(tasks.length, `记录 ${recordId} 缺少待审批任务`).toBeGreaterThan(0);
    expect(tasks.some((task) => task.assigneeId === expectedAssigneeId)).toBe(true);
    const approve = await req(auth, 'POST', `/api/v1/flow/tasks/${tasks[0]!.id}/approve`, {
      comment: '同意',
    });
    expect(approve.statusCode, approve.body).toBe(200);
    await processOutbox();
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
      .useValue(new AesGcmService('wp36-test-master-key-0123456789'))
      .compile();
    app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(new ZodValidationPipe());
    app.useGlobalInterceptors(new EnvelopeInterceptor());
    app.useGlobalFilters(new AllExceptionsFilter());
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    automation = moduleRef.get(AutomationService);
    hr = moduleRef.get(HrService);

    const boot = await req(null, 'POST', '/api/v1/system/bootstrap', {
      companyName: 'WP36 HR 测试企业',
      adminUsername: 'wp36admin',
      adminName: 'WP36 管理员',
      adminPassword: PASSWORD,
    });
    expect(boot.statusCode, boot.body).toBe(200);
    admin = await login('wp36admin');
    const adminRows = await database
      .select({ id: users.id, tenantId: users.tenantId })
      .from(users)
      .where(eq(users.username, 'wp36admin'))
      .limit(1);
    tenantId = adminRows[0]?.tenantId ?? '';
    adminId = adminRows[0]?.id ?? '';
    expect(tenantId).toBeTruthy();

    hqId = randomUUID();
    deptId = randomUUID();
    teamId = randomUUID();
    otherDeptId = randomUUID();
    const hqPath = buildOrgPath(null, hqId);
    const deptPath = buildOrgPath(hqPath, deptId);
    await database.insert(orgUnits).values([
      {
        id: hqId,
        tenantId,
        typeCode: 'company',
        name: '总部',
        code: 'HQ',
        leaderId: adminId,
        path: hqPath,
        depth: 0,
        sort: 10,
      },
      {
        id: deptId,
        tenantId,
        parentId: hqId,
        typeCode: 'dept',
        name: '研发部',
        code: 'RD',
        leaderId: adminId,
        path: deptPath,
        depth: 1,
        sort: 10,
      },
      {
        id: teamId,
        tenantId,
        parentId: deptId,
        typeCode: 'team',
        name: '后端组',
        code: 'RD_BACKEND',
        path: buildOrgPath(deptPath, teamId),
        depth: 2,
        sort: 10,
      },
      {
        id: otherDeptId,
        tenantId,
        parentId: hqId,
        typeCode: 'dept',
        name: '市场部',
        code: 'MKT',
        path: buildOrgPath(hqPath, otherDeptId),
        depth: 1,
        sort: 20,
      },
    ]);

    managerId = await createUser('wp36manager', '研发主管', deptId);
    employeeId = await createUser('wp36emp', '研发工程师', teamId, managerId);
    outsiderId = await createUser('wp36other', '市场专员', otherDeptId);
    await database
      .update(users)
      .set({ mustChangePassword: false })
      .where(eq(users.tenantId, tenantId));
  });

  afterAll(async () => {
    if (app) await app.close();
    if (pool) await pool.end();
  });

  it('HR-T01 安装 HR 模板与插件，配置考勤组/班次/排班，模拟定位/WiFi 打卡、外勤异常与补卡审批回写月度统计', async () => {
    // 1) 未安装 HR 模板前插件安装应被前置角色检查拦截
    const early = await req(admin, 'POST', '/api/v1/plugins/plugin_hr/install');
    expect(early.statusCode, early.body).toBe(409);
    expect(errorCode(early)).toBe('VALIDATION_FAILED');
    expect(early.body).toContain('hr_attendance');

    // 2) 安装 HR 考勤模板与绩效模板（后者依赖前者）
    const installAtt = await req(admin, 'POST', '/api/v1/templates/hr_attendance/install', { params: {} });
    expect(installAtt.statusCode, installAtt.body).toBe(201);
    const attBody = data<{ changeset: { id: string; source: string }; templateCodes: string[] }>(installAtt);
    expect(attBody.changeset.source).toBe('template');
    expect(attBody.templateCodes).toContain('hr_attendance');
    await apply(attBody.changeset.id);

    const installPerf = await req(admin, 'POST', '/api/v1/templates/hr_performance/install', { params: {} });
    expect(installPerf.statusCode, installPerf.body).toBe(201);
    const perfBody = data<{ changeset: { id: string }; templateCodes: string[] }>(installPerf);
    expect(perfBody.templateCodes).toContain('hr_performance');
    await apply(perfBody.changeset.id);

    const objectCodes = (
      await database
        .select({ code: objectDefs.code })
        .from(objectDefs)
        .where(eq(objectDefs.tenantId, tenantId))
    ).map((row) => row.code);
    for (const code of [
      'hr_attendance_group',
      'hr_shift',
      'hr_schedule',
      'hr_attendance_record',
      'hr_leave_type',
      'hr_leave_balance',
      'hr_leave_request',
      'hr_overtime_request',
      'hr_makeup_request',
      'hr_monthly_attendance',
      'hr_perf_metric',
      'hr_perf_plan',
      'hr_perf_evaluation',
    ]) {
      expect(objectCodes).toContain(code);
    }

    // 3) 安装 plugin_hr，配置插件设置并给主管/员工/外部员工分配角色
    const installPlugin = await req(admin, 'POST', '/api/v1/plugins/plugin_hr/install');
    expect(installPlugin.statusCode, installPlugin.body).toBe(201);
    await apply(data<{ changesetId: string }>(installPlugin).changesetId);

    const settings = await req(admin, 'PATCH', '/api/v1/plugins/plugin_hr/settings', {
      defaultGeofenceRadiusM: 150,
      defaultLateToleranceMinutes: 5,
      defaultEarlyToleranceMinutes: 5,
      allowOutsideAsFieldDefault: true,
      performanceDistributionEnabled: true,
    });
    expect(settings.statusCode, settings.body).toBe(201);
    await apply(data<{ changesetId: string }>(settings).changesetId);
    const readSettings = await req(admin, 'GET', '/api/v1/plugins/plugin_hr/settings');
    expect(readSettings.statusCode, readSettings.body).toBe(200);
    expect(data<Record<string, unknown>>(readSettings)).toMatchObject({
      defaultGeofenceRadiusM: 150,
      defaultLateToleranceMinutes: 5,
      defaultEarlyToleranceMinutes: 5,
    });

    await assignRoleByCode('hr_supervisor', managerId);
    await assignRoleByCode('hr_employee', employeeId);
    await assignRoleByCode('hr_employee', outsiderId);
    manager = await login('wp36manager');
    employee = await login('wp36emp');
    outsider = await login('wp36other');

    // 4) 配置考勤组（宽松标记外勤 / 严格拒绝 / WiFi 严格）、班次、假期类型
    const group = await createRecord(admin, 'hr_attendance_group', {
      name: '深圳总部考勤组',
      timezone: 'Asia/Shanghai',
      require_gps: true,
      latitude: 22.5431,
      longitude: 114.0579,
      geofence_radius_m: 200,
      require_wifi: false,
      outside_action: 'mark_field',
      late_tolerance_minutes: 5,
      early_tolerance_minutes: 5,
      status: 'active',
    });
    groupId = group.id;
    const rejectGroup = await createRecord(admin, 'hr_attendance_group', {
      name: '严格围栏考勤组',
      timezone: 'Asia/Shanghai',
      require_gps: true,
      latitude: 22.5431,
      longitude: 114.0579,
      geofence_radius_m: 200,
      require_wifi: false,
      outside_action: 'reject',
      status: 'active',
    });
    groupRejectId = rejectGroup.id;
    const wifiGroup = await createRecord(admin, 'hr_attendance_group', {
      name: 'WiFi 校验考勤组',
      timezone: 'Asia/Shanghai',
      require_gps: true,
      latitude: 22.5431,
      longitude: 114.0579,
      geofence_radius_m: 200,
      require_wifi: true,
      wifi_ssids: 'OfficeWiFi,BackupWiFi',
      outside_action: 'reject',
      status: 'active',
    });
    groupWifiId = wifiGroup.id;
    const shift = await createRecord(admin, 'hr_shift', {
      title: '标准班 09:00-18:00',
      start_time: '09:00',
      end_time: '18:00',
      late_tolerance_minutes: 5,
      early_tolerance_minutes: 5,
      status: 'active',
    });
    shiftId = shift.id;
    const leaveType = await createRecord(admin, 'hr_leave_type', {
      title: '年假',
      code: 'annual',
      annual_quota_days: 5,
      requires_approval: true,
      status: 'active',
    });
    leaveTypeId = leaveType.id;

    // 5) 排班周期批量生成（2026-12-01 ~ 2026-12-04 工作日）
    const batch = await req(admin, 'POST', '/api/v1/plugins/plugin_hr/attendance/schedules/batch', {
      employeeId,
      attendanceGroupId: groupId,
      shiftId,
      startDate: '2026-12-01',
      endDate: '2026-12-04',
      weekdays: [1, 2, 3, 4, 5],
      cycleCode: '2026-W49',
      cycleType: 'weekly',
    });
    expect(batch.statusCode, batch.body).toBe(200);
    const batchData = data<{ created: number; skipped: number; items: Array<{ id: string; scheduleDate: string }> }>(batch);
    expect(batchData.created).toBe(4);
    expect(batchData.skipped).toBe(0);
    expect(batchData.items.map((item) => item.scheduleDate)).toEqual([
      '2026-12-01',
      '2026-12-02',
      '2026-12-03',
      '2026-12-04',
    ]);

    // 6) 员工打卡：围栏内正常 / 围栏外标记外勤 / 迟到
    const punch1 = await req(employee, 'POST', '/api/v1/plugins/plugin_hr/attendance/punch', {
      workDate: '2026-12-01',
      punchType: 'clock_in',
      punchAt: '2026-12-01T01:00:00.000Z',
      latitude: 22.5431,
      longitude: 114.0579,
    });
    expect(punch1.statusCode, punch1.body).toBe(200);
    const punch1Data = data<{
      record: { id: string; data: Record<string, unknown> };
      result: string;
      isField: boolean;
      locationStatus: string;
      monthly: { plannedDays: number; attendedDays: number };
    }>(punch1);
    expect(punch1Data.result).toBe('normal');
    expect(punch1Data.isField).toBe(false);
    expect(punch1Data.locationStatus).toBe('inside');
    attendanceRecordId = punch1Data.record.id;
    expect(punch1Data.monthly).toMatchObject({ plannedDays: 4, attendedDays: 1 });

    const punch2 = await req(employee, 'POST', '/api/v1/plugins/plugin_hr/attendance/punch', {
      workDate: '2026-12-02',
      punchType: 'clock_in',
      punchAt: '2026-12-02T01:00:00.000Z',
      latitude: 22.6,
      longitude: 114.12,
    });
    expect(punch2.statusCode, punch2.body).toBe(200);
    const punch2Data = data<{ result: string; isField: boolean; locationStatus: string; exceptionReason: string }>(punch2);
    expect(punch2Data.result).toBe('field');
    expect(punch2Data.isField).toBe(true);
    expect(punch2Data.locationStatus).toBe('outside');
    expect(punch2Data.exceptionReason).toContain('外勤');

    const punch3 = await req(employee, 'POST', '/api/v1/plugins/plugin_hr/attendance/punch', {
      workDate: '2026-12-04',
      punchType: 'clock_in',
      punchAt: '2026-12-04T01:30:00.000Z',
      latitude: 22.5431,
      longitude: 114.0579,
    });
    expect(punch3.statusCode, punch3.body).toBe(200);
    expect(data<{ result: string }>(punch3).result).toBe('late');

    // 7) 严格考勤组：缺少定位拒绝、围栏外拒绝、WiFi 不匹配拒绝
    const noLocation = await req(employee, 'POST', '/api/v1/plugins/plugin_hr/attendance/punch', {
      groupId: groupRejectId,
      workDate: '2026-12-05',
      punchType: 'clock_in',
      punchAt: '2026-12-05T01:00:00.000Z',
    });
    expect(noLocation.statusCode, noLocation.body).toBe(422);
    expect(errorCode(noLocation)).toBe('HR_LOCATION_REQUIRED');

    const outsideReject = await req(employee, 'POST', '/api/v1/plugins/plugin_hr/attendance/punch', {
      groupId: groupRejectId,
      workDate: '2026-12-05',
      punchType: 'clock_in',
      punchAt: '2026-12-05T01:00:00.000Z',
      latitude: 22.6,
      longitude: 114.12,
    });
    expect(outsideReject.statusCode, outsideReject.body).toBe(422);
    expect(errorCode(outsideReject)).toBe('HR_OUTSIDE_GEOFENCE');

    const wifiMismatch = await req(employee, 'POST', '/api/v1/plugins/plugin_hr/attendance/punch', {
      groupId: groupWifiId,
      workDate: '2026-12-05',
      punchType: 'clock_in',
      punchAt: '2026-12-05T01:00:00.000Z',
      latitude: 22.5431,
      longitude: 114.0579,
      wifiSsid: 'WrongWiFi',
    });
    expect(wifiMismatch.statusCode, wifiMismatch.body).toBe(422);
    expect(errorCode(wifiMismatch)).toBe('HR_WIFI_MISMATCH');

    // 8) 异常补卡审批通过后生成补卡记录并回写月度统计（12-03 补卡）
    const makeup = await createRecord(
      employee,
      'hr_makeup_request',
      {
        title: '补卡申请 12-03 上班',
        employee: employeeId,
        dept: teamId,
        attendance_group: groupId,
        work_date: '2026-12-03',
        punch_type: 'clock_in',
        punch_at: '2026-12-03T01:00:00.000Z',
        reason: '忘记打卡',
      },
      true,
    );
    await approveRecordFlow(manager, makeup.id, managerId);

    const makeupRecords = await database
      .select({ id: records.id, data: records.data })
      .from(records)
      .where(
        and(
          eq(records.tenantId, tenantId),
          eq(records.objectCode, 'hr_attendance_record'),
          sql`${records.data}->>'source_request_id' = ${makeup.id}`,
        ),
      );
    expect(makeupRecords.length).toBe(1);
    expect(makeupRecords[0]?.data).toMatchObject({
      source: 'makeup',
      result: 'normal',
      location_status: 'makeup',
      work_date: '2026-12-03',
    });

    const monthly = await req(
      admin,
      'GET',
      `/api/v1/plugins/plugin_hr/attendance/monthly?month=${MONTH}&employeeId=${employeeId}`,
    );
    expect(monthly.statusCode, monthly.body).toBe(200);
    const monthlyData = data<{
      month: string;
      items: Array<Record<string, unknown>>;
      totals: Record<string, number>;
    }>(monthly);
    expect(monthlyData.month).toBe(MONTH);
    expect(monthlyData.items.length).toBe(1);
    expect(monthlyData.items[0]).toMatchObject({
      employeeId,
      employeeName: '研发工程师',
      deptName: '后端组',
      plannedDays: 4,
      attendedDays: 4,
      lateCount: 1,
      fieldCount: 1,
      missedCount: 0,
      exceptionCount: 0,
    });

    // 9) 数据范围：员工仅见本人月度考勤，不能查看主管或他人记录
    const employeeMonthly = await req(employee, 'GET', `/api/v1/plugins/plugin_hr/attendance/monthly?month=${MONTH}`);
    expect(employeeMonthly.statusCode, employeeMonthly.body).toBe(200);
    const employeeMonthlyItems = data<{ items: Array<{ employeeId: string }> }>(employeeMonthly).items;
    expect(employeeMonthlyItems.every((item) => item.employeeId === employeeId)).toBe(true);

    const forbiddenMonthly = await req(
      outsider,
      'GET',
      `/api/v1/plugins/plugin_hr/attendance/monthly?month=${MONTH}&employeeId=${employeeId}`,
    );
    expect(forbiddenMonthly.statusCode, forbiddenMonthly.body).toBe(403);
    expect(errorCode(forbiddenMonthly)).toBe('IAM_FORBIDDEN');

    const otherAttendance = await req(
      outsider,
      'GET',
      `/api/v1/records/hr_attendance_record/${attendanceRecordId}`,
    );
    expect(otherAttendance.statusCode, otherAttendance.body).toBe(404);
  }, 60_000);

  it('HR-T02 发放年假 5 天，3 天请假审批后扣减至 2 天并写只追加流水，第二笔 3 天在提交前被余额校验拦截', async () => {
    const grant = await req(admin, 'POST', '/api/v1/plugins/plugin_hr/leaves/balances/grant', {
      employeeId,
      leaveTypeId,
      year: 2026,
      days: 5,
      reason: '年度年假发放',
    });
    expect(grant.statusCode, grant.body).toBe(200);
    const grantData = data<{
      balance: { id: string; totalDays: number; remainingDays: number; usedDays: number };
      ledger: { entryType: string; changeDays: number; balanceAfter: number };
    }>(grant);
    leaveBalanceId = grantData.balance.id;
    expect(grantData.balance).toMatchObject({ totalDays: 5, remainingDays: 5, usedDays: 0 });
    expect(grantData.ledger).toMatchObject({ entryType: 'grant', changeDays: 5, balanceAfter: 5 });

    // 员工可见本人余额与流水
    const employeeBalances = await req(employee, 'GET', '/api/v1/plugins/plugin_hr/leaves/balances?year=2026');
    expect(employeeBalances.statusCode, employeeBalances.body).toBe(200);
    const balanceItems = data<{ items: Array<{ id: string; remainingDays: number; totalDays: number }> }>(employeeBalances).items;
    expect(balanceItems.length).toBe(1);
    expect(balanceItems[0]).toMatchObject({ id: leaveBalanceId, remainingDays: 5, totalDays: 5 });

    // 只追加账本：应用角色仅有 SELECT/INSERT，UPDATE 被权限与触发器拒绝
    const privilege = await database.execute<{ sel: boolean; upd: boolean; del: boolean }>(sql`
      select
        has_table_privilege('atlas_app', 'hr_leave_ledger', 'SELECT') as sel,
        has_table_privilege('atlas_app', 'hr_leave_ledger', 'UPDATE') as upd,
        has_table_privilege('atlas_app', 'hr_leave_ledger', 'DELETE') as del
    `);
    expect(privilege.rows[0]?.sel).toBe(true);
    expect(privilege.rows[0]?.upd).toBe(false);
    expect(privilege.rows[0]?.del).toBe(false);
    await expect(database.execute(sql`update hr_leave_ledger set reason = '篡改'`)).rejects.toThrow();
    await expect(database.execute(sql`delete from hr_leave_ledger`)).rejects.toThrow();

    // 第一笔 3 天年假：提交前余额校验通过，审批通过后自动扣减
    const leave1 = await createRecord(
      employee,
      'hr_leave_request',
      {
        title: '年假申请 12-08~12-10',
        employee: employeeId,
        dept: teamId,
        leave_type: leaveTypeId,
        balance_id: leaveBalanceId,
        start_date: '2026-12-08',
        end_date: '2026-12-10',
        duration_days: 3,
        reason: '年度休假',
      },
      true,
    );
    expect(Number(leave1.data.available_days)).toBe(5);
    await approveRecordFlow(manager, leave1.id, managerId);

    const afterApprove = await getRecord(employee, 'hr_leave_balance', leaveBalanceId);
    expect(Number(afterApprove.data.remaining_days)).toBe(2);
    expect(Number(afterApprove.data.used_days)).toBe(3);
    expect(Number(afterApprove.data.total_days)).toBe(5);

    const leaveApproved = await getRecord(employee, 'hr_leave_request', leave1.id);
    expect(leaveApproved.data.status).toBe('approved');

    const ledgerRes = await req(employee, 'GET', `/api/v1/plugins/plugin_hr/leaves/ledger?balanceId=${leaveBalanceId}`);
    expect(ledgerRes.statusCode, ledgerRes.body).toBe(200);
    const ledgerItems = data<{
      items: Array<{
        entryType: string;
        changeDays: number;
        balanceAfter: number;
        requestId: string | null;
        reason: string;
      }>;
    }>(ledgerRes).items;
    expect(ledgerItems.length).toBe(2);
    const deduct = ledgerItems.find((item) => item.entryType === 'deduct');
    expect(deduct).toMatchObject({
      changeDays: -3,
      balanceAfter: 2,
      requestId: leave1.id,
    });
    expect(ledgerItems.some((item) => item.entryType === 'grant' && item.changeDays === 5)).toBe(true);

    // 月度考勤统计自动回写请假天数
    const monthly = await req(
      admin,
      'GET',
      `/api/v1/plugins/plugin_hr/attendance/monthly?month=${MONTH}&employeeId=${employeeId}`,
    );
    expect(monthly.statusCode, monthly.body).toBe(200);
    expect(data<{ items: Array<{ leaveDays: number; attendedDays: number }> }>(monthly).items[0]).toMatchObject({
      leaveDays: 3,
      attendedDays: 4,
    });

    // 第二笔 3 天年假：提交前因余额不足 2 天被拦截（422），余额与流水保持不变
    const leave2 = await req(employee, 'POST', '/api/v1/records/hr_leave_request', {
      data: {
        title: '年假申请 12-15~12-17',
        employee: employeeId,
        dept: teamId,
        leave_type: leaveTypeId,
        balance_id: leaveBalanceId,
        start_date: '2026-12-15',
        end_date: '2026-12-17',
        duration_days: 3,
        reason: '第二段休假',
      },
      submit: true,
    });
    expect(leave2.statusCode, leave2.body).toBe(422);
    expect(errorCode(leave2)).toBe('META_VALIDATION_FAILED');
    expect(leave2.body).toContain('假期余额不足');

    const balanceAfterReject = await getRecord(employee, 'hr_leave_balance', leaveBalanceId);
    expect(Number(balanceAfterReject.data.remaining_days)).toBe(2);
    const ledgerRows = await database
      .select()
      .from(hrLeaveLedger)
      .where(and(eq(hrLeaveLedger.tenantId, tenantId), eq(hrLeaveLedger.balanceId, leaveBalanceId)));
    expect(ledgerRows.length).toBe(2);

    // 员工不能查看他人流水
    const otherLedger = await req(
      outsider,
      'GET',
      `/api/v1/plugins/plugin_hr/leaves/ledger?employeeId=${employeeId}`,
    );
    expect(otherLedger.statusCode, otherLedger.body).toBe(403);
    expect(errorCode(otherLedger)).toBe('IAM_FORBIDDEN');
  }, 60_000);

  it('HR-T03 发布考核计划，完成自评/终评/申诉/归档，敏感字段脱敏、可见性隔离与部门绩效分布', async () => {
    const metric = await createRecord(admin, 'hr_perf_metric', {
      title: '综合绩效指标',
      code: 'KPI',
      weight: 100,
      max_score: 100,
      scoring_rule: '按目标达成率与组织贡献评分',
      status: 'active',
    });
    const plan = await createRecord(admin, 'hr_perf_plan', {
      title: '2026年12月绩效考核',
      period: MONTH,
      scope_dept: deptId,
      metric_id: metric.id,
      metric_name: '综合绩效指标',
      default_base_salary: 12000,
      default_bonus_amount: 3000,
      status: 'draft',
      description: '12 月月度绩效考核计划',
    });
    planId = plan.id;

    // 发布考核计划：为研发部及下级在后端组/研发部员工生成考核单（主管 + 员工），不包含市场部员工
    const publish = await req(admin, 'POST', `/api/v1/plugins/plugin_hr/performance/plans/${planId}/publish`);
    expect(publish.statusCode, publish.body).toBe(200);
    const publishData = data<{
      planId: string;
      status: string;
      createdCount: number;
      evaluations: Array<{ id: string; employeeId: string; evaluatorId: string; deptId: string }>;
    }>(publish);
    expect(publishData).toMatchObject({ planId, status: 'published', createdCount: 2 });
    const empEval = publishData.evaluations.find((item) => item.employeeId === employeeId);
    const mgrEval = publishData.evaluations.find((item) => item.employeeId === managerId);
    expect(empEval).toBeTruthy();
    expect(mgrEval).toBeTruthy();
    expect(empEval?.evaluatorId).toBe(managerId);
    expect(empEval?.deptId).toBe(teamId);
    expect(mgrEval?.evaluatorId).toBe(adminId);
    expect(mgrEval?.deptId).toBe(deptId);
    expect(publishData.evaluations.some((item) => item.employeeId === outsiderId)).toBe(false);
    evalEmpId = empEval!.id;
    evalMgrId = mgrEval!.id;

    // 重复发布应 409 状态非法
    const republish = await req(admin, 'POST', `/api/v1/plugins/plugin_hr/performance/plans/${planId}/publish`);
    expect(republish.statusCode, republish.body).toBe(409);
    expect(errorCode(republish)).toBe('HR_EVALUATION_STATE_INVALID');

    // 可见性与敏感字段脱敏：员工仅见本人考核单，薪资字段 masked
    const empDetailRes = await req(employee, 'GET', `/api/v1/plugins/plugin_hr/performance/evaluations/${evalEmpId}`);
    expect(empDetailRes.statusCode, empDetailRes.body).toBe(200);
    const empDetail = data<{ id: string; version: number; data: Record<string, unknown> }>(empDetailRes);
    expect(empDetail.data).toMatchObject({
      employee: employeeId,
      evaluator: managerId,
      period: MONTH,
      status: 'pending',
      base_salary: '****',
      bonus_amount: '****',
    });

    const empList = await req(employee, 'POST', '/api/v1/records/hr_perf_evaluation/query', {
      page: 1,
      pageSize: 100,
    });
    expect(empList.statusCode, empList.body).toBe(200);
    const empListData = data<{ items: Array<{ id: string; data: Record<string, unknown> }> }>(empList);
    expect(empListData.items.length).toBe(1);
    expect(empListData.items[0]?.id).toBe(evalEmpId);
    expect(empListData.items[0]?.data.base_salary).toBe('****');

    const otherDetail = await req(employee, 'GET', `/api/v1/records/hr_perf_evaluation/${evalMgrId}`);
    expect(otherDetail.statusCode, otherDetail.body).toBe(404);

    const mgrDetailRes = await req(manager, 'GET', `/api/v1/plugins/plugin_hr/performance/evaluations/${evalEmpId}`);
    expect(mgrDetailRes.statusCode, mgrDetailRes.body).toBe(200);
    const mgrDetail = data<{ version: number; data: Record<string, unknown> }>(mgrDetailRes);
    expect(mgrDetail.data.base_salary).toBe('****');
    expect(mgrDetail.data.bonus_amount).toBe('****');

    // 主管写入 masked 字段应被字段权限拦截 IAM_FIELD_READONLY
    const maskedWrite = await req(manager, 'PATCH', `/api/v1/records/hr_perf_evaluation/${evalEmpId}`, {
      data: { base_salary: 99999 },
      version: mgrDetail.version,
    });
    expect(maskedWrite.statusCode, maskedWrite.body).toBeGreaterThanOrEqual(400);
    expect(errorCode(maskedWrite)).toBe('IAM_FIELD_READONLY');

    // 管理员可查看明文薪资
    const adminDetailRes = await req(admin, 'GET', `/api/v1/plugins/plugin_hr/performance/evaluations/${evalEmpId}`);
    expect(adminDetailRes.statusCode, adminDetailRes.body).toBe(200);
    const adminDetail = data<{ data: Record<string, unknown> }>(adminDetailRes);
    expect(Number(adminDetail.data.base_salary)).toBe(12000);
    expect(Number(adminDetail.data.bonus_amount)).toBe(3000);

    // 员工自评 -> 主管终评 -> 归档
    const otherSelf = await req(manager, 'POST', `/api/v1/plugins/plugin_hr/performance/evaluations/${evalEmpId}/self-review`, {
      selfScore: 90,
    });
    expect(otherSelf.statusCode, otherSelf.body).toBe(403);

    const selfRes = await req(employee, 'POST', `/api/v1/plugins/plugin_hr/performance/evaluations/${evalEmpId}/self-review`, {
      selfScore: 92,
      selfComment: '完成全部目标',
    });
    expect(selfRes.statusCode, selfRes.body).toBe(200);
    expect(data<{ data: Record<string, unknown> }>(selfRes).data).toMatchObject({
      status: 'self_submitted',
      self_score: 92,
      base_salary: '****',
    });

    const mgrReview = await req(manager, 'POST', `/api/v1/plugins/plugin_hr/performance/evaluations/${evalEmpId}/manager-review`, {
      managerScore: 88,
      managerComment: '表现良好',
    });
    expect(mgrReview.statusCode, mgrReview.body).toBe(200);
    expect(data<{ data: Record<string, unknown> }>(mgrReview).data).toMatchObject({
      status: 'manager_reviewed',
      manager_score: 88,
      final_score: 88,
      final_grade: 'B',
    });

    const archive = await req(manager, 'POST', `/api/v1/plugins/plugin_hr/performance/evaluations/${evalEmpId}/archive`);
    expect(archive.statusCode, archive.body).toBe(200);
    const archived = data<{ data: Record<string, unknown> }>(archive).data;
    expect(archived.status).toBe('archived');
    expect(archived.archived_at).toBeTruthy();
    expect(archived.final_grade).toBe('B');

    // 已归档后再次申诉应状态非法 409
    const invalidAppeal = await req(
      employee,
      'POST',
      `/api/v1/plugins/plugin_hr/performance/evaluations/${evalEmpId}/appeal`,
      { reason: '已归档后仍申诉' },
    );
    expect(invalidAppeal.statusCode, invalidAppeal.body).toBe(409);
    expect(errorCode(invalidAppeal)).toBe('HR_EVALUATION_STATE_INVALID');

    // 主管本人考核单：自评 -> 管理员终评 -> 主管申诉 -> 管理员处理申诉并调整最终分数 -> 归档
    const mgrSelf = await req(manager, 'POST', `/api/v1/plugins/plugin_hr/performance/evaluations/${evalMgrId}/self-review`, {
      selfScore: 80,
      selfComment: '本月重点完成团队交付',
    });
    expect(mgrSelf.statusCode, mgrSelf.body).toBe(200);
    const adminReview = await req(admin, 'POST', `/api/v1/plugins/plugin_hr/performance/evaluations/${evalMgrId}/manager-review`, {
      managerScore: 78,
      managerComment: '有待提升',
    });
    expect(adminReview.statusCode, adminReview.body).toBe(200);
    expect(data<{ data: Record<string, unknown> }>(adminReview).data.final_grade).toBe('C');

    const appeal = await req(manager, 'POST', `/api/v1/plugins/plugin_hr/performance/evaluations/${evalMgrId}/appeal`, {
      reason: '本月额外承担跨部门项目，申请复核',
    });
    expect(appeal.statusCode, appeal.body).toBe(200);
    expect(data<{ data: Record<string, unknown> }>(appeal).data.status).toBe('appealed');

    const resolve = await req(
      admin,
      'POST',
      `/api/v1/plugins/plugin_hr/performance/evaluations/${evalMgrId}/resolve-appeal`,
      { resolution: '复核后调整分数', finalScore: 85 },
    );
    expect(resolve.statusCode, resolve.body).toBe(200);
    const resolved = data<{ data: Record<string, unknown> }>(resolve).data;
    expect(resolved).toMatchObject({
      status: 'archived',
      final_score: 85,
      final_grade: 'B',
      appeal_resolution: '复核后调整分数',
    });

    // 部门绩效分布：仅统计已归档考核单（共 2 张，B 等级 2 人，平均 86.5）
    const distRes = await req(admin, 'GET', `/api/v1/plugins/plugin_hr/performance/distribution?planId=${planId}`);
    expect(distRes.statusCode, distRes.body).toBe(200);
    const dist = data<{
      total: number;
      averageScore: number;
      grades: Record<string, number>;
      departments: Array<{
        deptId: string;
        deptName: string;
        total: number;
        averageScore: number;
        grades: Record<string, number>;
      }>;
    }>(distRes);
    expect(dist.total).toBe(2);
    expect(dist.averageScore).toBe(86.5);
    expect(dist.grades.B).toBe(2);
    expect(dist.departments.length).toBe(2);
    const teamDist = dist.departments.find((item) => item.deptId === teamId);
    const deptDist = dist.departments.find((item) => item.deptId === deptId);
    expect(teamDist).toMatchObject({ deptName: '后端组', total: 1, averageScore: 88 });
    expect(teamDist?.grades.B).toBe(1);
    expect(deptDist).toMatchObject({ deptName: '研发部', total: 1, averageScore: 85 });
    expect(deptDist?.grades.B).toBe(1);

    // 主管只能看到本部门及下级分布；普通员工无权调用部门分布接口
    const mgrDistRes = await req(manager, 'GET', `/api/v1/plugins/plugin_hr/performance/distribution?planId=${planId}`);
    expect(mgrDistRes.statusCode, mgrDistRes.body).toBe(200);
    expect(data<{ total: number }>(mgrDistRes).total).toBe(2);
    const empDistRes = await req(employee, 'GET', `/api/v1/plugins/plugin_hr/performance/distribution?planId=${planId}`);
    expect(empDistRes.statusCode, empDistRes.body).toBe(403);
    expect(errorCode(empDistRes)).toBe('IAM_FORBIDDEN');

    // 插件 summary 与自动化动作分发可用
    const summary = await req(admin, 'GET', '/api/v1/plugins/plugin_hr/summary');
    expect(summary.statusCode, summary.body).toBe(200);
    const summaryData = data<{
      enabled: boolean;
      counts: Record<string, number>;
      ledgerEntries: number;
      settings: { defaultGeofenceRadiusM: number };
    }>(summary);
    expect(summaryData.enabled).toBe(true);
    expect(summaryData.settings.defaultGeofenceRadiusM).toBe(150);
    expect(summaryData.counts.hr_perf_evaluation).toBe(2);
    expect(summaryData.ledgerEntries).toBe(2);

    // 插件动作：手动重算月度统计与查询绩效分布
    const recalc = await hr.executeAction(
      {
        user: { id: adminId } as never,
        tenant: { id: tenantId } as never,
        session: { ip: '127.0.0.1' } as never,
        currentUser: {
          id: adminId,
          username: 'wp36admin',
          name: 'WP36 管理员',
          isConfigAdmin: true,
          permissions: ['*'],
        } as never,
        via: 'bearer',
      },
      'hr.attendance.monthly.recalculate',
      { employeeId, month: MONTH },
    );
    expect(recalc).toMatchObject({ employeeId, month: MONTH, attendedDays: 4, leaveDays: 3 });
    const actionDist = await hr.executeAction(
      {
        user: { id: adminId } as never,
        tenant: { id: tenantId } as never,
        session: { ip: '127.0.0.1' } as never,
        currentUser: {
          id: adminId,
          username: 'wp36admin',
          name: 'WP36 管理员',
          isConfigAdmin: true,
          permissions: ['*'],
        } as never,
        via: 'bearer',
      },
      'hr.performance.distribution',
      { planId },
    );
    expect(actionDist).toMatchObject({ total: 2, averageScore: 86.5 });
  }, 60_000);
});