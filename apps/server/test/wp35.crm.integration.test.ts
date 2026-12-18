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
import { domainEvents, notifications } from '../src/common/db/schema/automation';
import { objectDefs, records } from '../src/common/db/schema/meta';
import { dashboards } from '../src/common/db/schema/report';
import { flowDefs, flowTasks } from '../src/common/db/schema/flow';
import { orgUnits } from '../src/common/db/schema/org';
import { roleAssignments, rolePermissions, roles } from '../src/common/db/schema/iam';
import { crmFollowupReminders, crmLeadConversions, crmPoolLogs } from '../src/common/db/schema/crm';
import { buildOrgPath } from '../src/modules/org/org.domain';
import { AutomationService } from '../src/modules/automation/automation.service';
import { CrmService } from '../src/modules/crm/crm.service';

const databaseUrl = process.env.TEST_DATABASE_URL;
const serverRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const describeWithDatabase = databaseUrl ? describe : describe.skip;
const PASSWORD = 'Atlas-WP35-strong!';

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

describeWithDatabase('WP-35 轻量化 CRM 业务包（CRM-T01 ~ T03）', () => {
  let app: NestFastifyApplication;
  let database: Database;
  let pool: { end: () => Promise<void> };
  let automation: AutomationService;
  let crm: CrmService;
  let admin: Auth;
  let salesRep1: Auth;
  let salesRep2: Auth;
  let salesManager: Auth;
  let tenantId = '';
  let hqId = '';
  let salesDeptId = '';
  let salesTeamId = '';
  let otherDeptId = '';
  let adminId = '';
  let rep1Id = '';
  let rep2Id = '';
  let managerId = '';
  let leadId = '';
  let customerId = '';
  let contractId = '';
  let contract2Id = '';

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
  ): Promise<{ id: string; data: Record<string, unknown>; title: string }> {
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
      .useValue(new AesGcmService('wp35-test-master-key-0123456789'))
      .compile();
    app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    app.setGlobalPrefix('api/v1');
    app.useGlobalPipes(new ZodValidationPipe());
    app.useGlobalInterceptors(new EnvelopeInterceptor());
    app.useGlobalFilters(new AllExceptionsFilter());
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
    automation = moduleRef.get(AutomationService);
    crm = moduleRef.get(CrmService);

    const boot = await req(null, 'POST', '/api/v1/system/bootstrap', {
      companyName: 'WP35 CRM 测试企业',
      adminUsername: 'wp35admin',
      adminName: 'WP35 管理员',
      adminPassword: PASSWORD,
    });
    expect(boot.statusCode, boot.body).toBe(200);
    admin = await login('wp35admin');
    const adminRows = await database
      .select({ id: users.id, tenantId: users.tenantId })
      .from(users)
      .where(eq(users.username, 'wp35admin'))
      .limit(1);
    tenantId = adminRows[0]?.tenantId ?? '';
    adminId = adminRows[0]?.id ?? '';
    expect(tenantId).toBeTruthy();

    hqId = randomUUID();
    salesDeptId = randomUUID();
    salesTeamId = randomUUID();
    otherDeptId = randomUUID();
    const hqPath = buildOrgPath(null, hqId);
    const salesDeptPath = buildOrgPath(hqPath, salesDeptId);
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
        id: salesDeptId,
        tenantId,
        parentId: hqId,
        typeCode: 'dept',
        name: '销售部',
        code: 'SALES',
        path: salesDeptPath,
        depth: 1,
        sort: 10,
      },
      {
        id: salesTeamId,
        tenantId,
        parentId: salesDeptId,
        typeCode: 'team',
        name: '华东销售组',
        code: 'SALES_EAST',
        path: buildOrgPath(salesDeptPath, salesTeamId),
        depth: 2,
        sort: 10,
      },
      {
        id: otherDeptId,
        tenantId,
        parentId: hqId,
        typeCode: 'dept',
        name: '市场部',
        code: 'MARKETING',
        path: buildOrgPath(hqPath, otherDeptId),
        depth: 1,
        sort: 20,
      },
    ]);

    managerId = await createUser('wp35manager', '销售经理', salesDeptId);
    rep1Id = await createUser('wp35rep1', '销售专员一', salesTeamId, managerId);
    rep2Id = await createUser('wp35rep2', '市场专员二', otherDeptId);
    await database
      .update(users)
      .set({ mustChangePassword: false })
      .where(eq(users.tenantId, tenantId));
  });

  afterAll(async () => {
    if (app) await app.close();
    if (pool) await pool.end();
  });

  it('CRM-T01 安装业务包与插件、线索查重转化、公海领取上限与 Worker 自动回收', async () => {
    // 1) 未安装 CRM 模板前，插件应被前置角色检查拦截
    const early = await req(admin, 'POST', '/api/v1/plugins/plugin_crm/install');
    expect(early.statusCode, early.body).toBe(409);
    expect(errorCode(early)).toBe('VALIDATION_FAILED');
    expect(early.body).toContain('crm_sales');

    // 2) 安装模板（source=template 变更集）
    const installTemplate = await req(admin, 'POST', '/api/v1/templates/crm_sales/install', {
      params: {},
    });
    expect(installTemplate.statusCode, installTemplate.body).toBe(201);
    const templateBody = data<{
      changeset: { id: string; source: string };
      templateCodes: string[];
    }>(installTemplate);
    expect(templateBody.changeset.source).toBe('template');
    expect(templateBody.templateCodes).toContain('crm_sales');
    await apply(templateBody.changeset.id);

    const objectCodes = (
      await database
        .select({ code: objectDefs.code })
        .from(objectDefs)
        .where(eq(objectDefs.tenantId, tenantId))
    ).map((row) => row.code);
    for (const code of [
      'crm_lead',
      'crm_customer',
      'crm_contact',
      'crm_opportunity',
      'crm_followup',
      'crm_contract',
      'crm_payment',
      'crm_invoice',
    ]) {
      expect(objectCodes).toContain(code);
    }
    const flowRows = await database
      .select()
      .from(flowDefs)
      .where(and(eq(flowDefs.tenantId, tenantId), eq(flowDefs.code, 'crm_contract_flow')));
    expect(flowRows.length).toBeGreaterThan(0);
    const dashRows = await database
      .select()
      .from(dashboards)
      .where(and(eq(dashboards.tenantId, tenantId), eq(dashboards.code, 'dash_crm_sales')));
    expect(dashRows[0]?.name).toContain('销售漏斗');

    // 3) 安装 plugin_crm 插件，授予平台看板权限并配置持有上限/回收天数
    const installPlugin = await req(admin, 'POST', '/api/v1/plugins/plugin_crm/install');
    expect(installPlugin.statusCode, installPlugin.body).toBe(201);
    await apply(data<{ changesetId: string }>(installPlugin).changesetId);

    const settings = await req(admin, 'PATCH', '/api/v1/plugins/plugin_crm/settings', {
      maxHold: 1,
      recycleDays: 1,
      autoRecycleEnabled: true,
      followupReminderEnabled: true,
    });
    expect(settings.statusCode, settings.body).toBe(201);
    await apply(data<{ changesetId: string }>(settings).changesetId);
    const readSettings = await req(admin, 'GET', '/api/v1/plugins/plugin_crm/settings');
    expect(readSettings.statusCode, readSettings.body).toBe(200);
    expect(data<Record<string, unknown>>(readSettings)).toMatchObject({
      maxHold: 1,
      recycleDays: 1,
      autoRecycleEnabled: true,
      followupReminderEnabled: true,
    });

    for (const roleCode of ['sales_rep', 'sales_manager']) {
      const rows = await database
        .select({ id: roles.id })
        .from(roles)
        .where(and(eq(roles.tenantId, tenantId), eq(roles.code, roleCode)))
        .limit(1);
      expect(rows[0]?.id).toBeTruthy();
      const perms = await database
        .select({ code: rolePermissions.permCode })
        .from(rolePermissions)
        .where(
          and(eq(rolePermissions.tenantId, tenantId), eq(rolePermissions.roleId, rows[0]!.id)),
        );
      expect(perms.map((row) => row.code)).toContain('report:dashboard:read');
    }
    await assignRoleByCode('sales_rep', rep1Id);
    await assignRoleByCode('sales_rep', rep2Id);
    await assignRoleByCode('sales_manager', managerId);
    salesRep1 = await login('wp35rep1');
    salesRep2 = await login('wp35rep2');
    salesManager = await login('wp35manager');

    // 4) 录入线索并按手机号查重
    const lead = await createRecord(salesRep1, 'crm_lead', {
      name: '深圳星河科技线索',
      company_name: '深圳星河科技有限公司',
      contact_name: '张经理',
      phone: '13800000001',
      source: 'referral',
      intent_level: 'A',
    });
    leadId = lead.id;
    expect(lead.title).toBe('深圳星河科技线索');
    expect(String(lead.data.owner)).toBe(rep1Id);

    const dupLead = await req(salesRep1, 'POST', '/api/v1/plugins/plugin_crm/duplicates/check', {
      phone: '13800000001',
    });
    expect(dupLead.statusCode, dupLead.body).toBe(200);
    const dupLeadData = data<{
      count: number;
      duplicates: Array<{ recordId: string; matchedFields: string[] }>;
    }>(dupLead);
    expect(dupLeadData.count).toBeGreaterThanOrEqual(1);
    expect(dupLeadData.duplicates[0]?.recordId).toBe(leadId);
    expect(dupLeadData.duplicates[0]?.matchedFields).toContain('phone');

    const noCriteria = await req(salesRep1, 'POST', '/api/v1/plugins/plugin_crm/duplicates/check', {});
    expect(noCriteria.statusCode).toBe(400);

    // 5) 线索转化为客户 + 主联系人 + 初始商机（幂等）
    const convert = await req(salesRep1, 'POST', `/api/v1/plugins/plugin_crm/leads/${leadId}/convert`, {
      customerName: '深圳星河科技有限公司',
      contactName: '张经理',
      opportunityName: '星河年度服务商机',
      opportunityAmount: 50000,
    });
    expect(convert.statusCode, convert.body).toBe(200);
    const converted = data<{
      leadId: string;
      customerId: string;
      contactId: string | null;
      opportunityId: string | null;
      duplicate: boolean;
    }>(convert);
    expect(converted.duplicate).toBe(false);
    expect(converted.customerId).toBeTruthy();
    expect(converted.contactId).toBeTruthy();
    expect(converted.opportunityId).toBeTruthy();
    customerId = converted.customerId;

    const customer = await getRecord(salesRep1, 'crm_customer', customerId);
    expect(customer.data).toMatchObject({
      name: '深圳星河科技有限公司',
      phone: '13800000001',
      pool_status: 'private',
      owner: rep1Id,
    });
    const contact = await getRecord(salesRep1, 'crm_contact', converted.contactId!);
    expect(contact.data).toMatchObject({ name: '张经理', customer_id: customerId, is_primary: true });
    const opportunity = await getRecord(salesRep1, 'crm_opportunity', converted.opportunityId!);
    expect(opportunity.data).toMatchObject({
      customer_id: customerId,
      stage: 'initial',
      amount: 50000,
      win_probability: 20,
      owner: rep1Id,
    });
    const convertedLead = await getRecord(salesRep1, 'crm_lead', leadId);
    expect(convertedLead.data).toMatchObject({
      status: 'converted',
      converted_customer_id: customerId,
    });

    const convertAgain = await req(salesRep1, 'POST', `/api/v1/plugins/plugin_crm/leads/${leadId}/convert`, {});
    expect(convertAgain.statusCode, convertAgain.body).toBe(200);
    expect(data<{ duplicate: boolean; customerId: string }>(convertAgain)).toMatchObject({
      duplicate: true,
      customerId,
    });
    const conversions = await database
      .select()
      .from(crmLeadConversions)
      .where(and(eq(crmLeadConversions.tenantId, tenantId), eq(crmLeadConversions.leadId, leadId)));
    expect(conversions).toHaveLength(1);
    const convertLogs = await database
      .select()
      .from(crmPoolLogs)
      .where(
        and(
          eq(crmPoolLogs.tenantId, tenantId),
          eq(crmPoolLogs.recordId, leadId),
          eq(crmPoolLogs.action, 'convert'),
        ),
      );
    expect(convertLogs.length).toBe(1);

    const dupAfterConvert = await req(salesRep1, 'POST', '/api/v1/plugins/plugin_crm/duplicates/check', {
      phone: '13800000001',
    });
    expect(
      data<{ duplicates: Array<{ recordId: string; objectCode: string }> }>(dupAfterConvert).duplicates.some(
        (item) => item.recordId === customerId && item.objectCode === 'crm_customer',
      ),
    ).toBe(true);

    // 6) 手动释放至公海池、领取与私海持有上限校验
    const release = await req(salesRep1, 'POST', `/api/v1/plugins/plugin_crm/customers/${customerId}/release`, {
      reason: '暂由公海池重新分配',
    });
    expect(release.statusCode, release.body).toBe(200);
    const pool = await req(salesRep1, 'GET', '/api/v1/plugins/plugin_crm/public-pool');
    expect(pool.statusCode, pool.body).toBe(200);
    const poolData = data<{
      items: Array<{ id: string; data: Record<string, unknown> }>;
      holdings: number;
      maxHold: number;
      recycleDays: number;
    }>(pool);
    expect(poolData.items.map((item) => item.id)).toContain(customerId);
    expect(poolData.maxHold).toBe(1);
    expect(poolData.recycleDays).toBe(1);
    expect(poolData.holdings).toBe(0);

    const claim = await req(salesRep1, 'POST', `/api/v1/plugins/plugin_crm/customers/${customerId}/claim`);
    expect(claim.statusCode, claim.body).toBe(200);
    const claimData = data<{ customer: { data: Record<string, unknown> }; holdings: number; maxHold: number }>(claim);
    expect(claimData.holdings).toBe(1);
    expect(claimData.maxHold).toBe(1);
    expect(claimData.customer.data).toMatchObject({
      pool_status: 'private',
      owner: rep1Id,
      pool_entered_at: null,
    });

    const claimAgain = await req(salesRep1, 'POST', `/api/v1/plugins/plugin_crm/customers/${customerId}/claim`);
    expect(claimAgain.statusCode, claimAgain.body).toBe(409);
    expect(errorCode(claimAgain)).toBe('CRM_CUSTOMER_NOT_IN_POOL');

    // 经理创建一个已在公海池的客户，销售专员持有已满时领取应被上限拦截
    const publicCustomer = await createRecord(salesManager, 'crm_customer', {
      name: '公海待领取客户',
      phone: '13800000002',
      pool_status: 'public',
    });
    const overLimit = await req(
      salesRep1,
      'POST',
      `/api/v1/plugins/plugin_crm/customers/${publicCustomer.id}/claim`,
    );
    expect(overLimit.statusCode, overLimit.body).toBe(409);
    expect(errorCode(overLimit)).toBe('CRM_HOLD_LIMIT_EXCEEDED');

    // 7) Worker 周期扫描：超期未跟进客户自动回收至公海池
    const staleIso = '2020-01-01T00:00:00.000Z';
    await database
      .update(records)
      .set({
        data: sql`jsonb_set(jsonb_set(${records.data}, '{last_follow_at}', to_jsonb(${staleIso}::text)), '{claimed_at}', to_jsonb(${staleIso}::text))`,
      })
      .where(eq(records.id, customerId));
    const recycledCount = await crm.scanPublicPoolRecycle(new Date());
    expect(recycledCount).toBeGreaterThanOrEqual(1);
    const recycled = await getRecord(salesRep1, 'crm_customer', customerId);
    expect(recycled.data.pool_status).toBe('public');
    expect(recycled.data.owner).toBeNull();
    expect(String(recycled.data.recycle_reason)).toContain('自动回收');
    const recycleLogs = await database
      .select()
      .from(crmPoolLogs)
      .where(
        and(
          eq(crmPoolLogs.tenantId, tenantId),
          eq(crmPoolLogs.recordId, customerId),
          eq(crmPoolLogs.action, 'recycle'),
        ),
      );
    expect(recycleLogs.length).toBe(1);

    // 8) 跟进提醒扫描（next_follow_at 到期 -> 通知台账幂等）
    const claimedAgain = await req(salesRep1, 'POST', `/api/v1/plugins/plugin_crm/customers/${customerId}/claim`);
    expect(claimedAgain.statusCode, claimedAgain.body).toBe(200);
    const followupRecord = await createRecord(salesRep1, 'crm_followup', {
      title: '电话回访',
      customer_id: customerId,
      content: '确认采购预算与时间表',
      next_follow_at: '2020-01-01T00:00:00.000Z',
    });
    await processOutbox();
    const touched = await getRecord(salesRep1, 'crm_customer', customerId);
    expect(touched.data.last_follow_at).toBeTruthy();
    const sent = await crm.scanFollowupReminders(new Date());
    expect(sent).toBeGreaterThanOrEqual(1);
    const reminders = await database
      .select()
      .from(crmFollowupReminders)
      .where(
        and(
          eq(crmFollowupReminders.tenantId, tenantId),
          eq(crmFollowupReminders.followupId, followupRecord.id),
        ),
      );
    expect(reminders).toHaveLength(1);
    const reminderNotices = await database
      .select()
      .from(notifications)
      .where(
        and(
          eq(notifications.tenantId, tenantId),
          eq(notifications.userId, rep1Id),
          eq(notifications.category, 'todo'),
        ),
      );
    expect(reminderNotices.some((row) => row.title.includes('电话回访'))).toBe(true);
    const secondScan = await crm.scanFollowupReminders(new Date());
    expect(secondScan).toBe(0);
  });

  it('CRM-T02 合同审批生效、两笔回款自动聚合回写、开票超合同额被 data.validate 拦截', async () => {
    const contract = await createRecord(
      salesRep1,
      'crm_contract',
      {
        title: '星河年度服务合同',
        customer_id: customerId,
        contract_type: 'contract',
        contract_amount: 100000,
      },
      true,
    );
    contractId = contract.id;
    expect(contract.data.contract_status).toBe('draft');
    expect(contract.data.payment_status).toBe('unpaid');

    await approveRecordFlow(salesManager, contractId, managerId);
    const approved = await getRecord(salesRep1, 'crm_contract', contractId);
    expect(approved.data.contract_status).toBe('effective');
    expect(approved.data.payment_status).toBe('unpaid');
    expect(Number(approved.data.contract_amount)).toBe(100000);
    expect(Number(approved.data.paid_amount)).toBe(0);
    expect(Number(approved.data.unpaid_amount)).toBe(100000);

    // 第一笔回款 40000：自动化聚合 paid_amount=40000，reconcile 回写 unpaid_amount=60000, partial
    const payment1 = await createRecord(salesRep1, 'crm_payment', {
      title: '首期款',
      customer_id: customerId,
      contract_id: contractId,
      amount: 40000,
      method: 'bank',
      status: 'confirmed',
    });
    expect(payment1.id).toBeTruthy();
    await processOutbox();
    const afterPay1 = await getRecord(salesRep1, 'crm_contract', contractId);
    expect(Number(afterPay1.data.paid_amount)).toBe(40000);
    expect(Number(afterPay1.data.unpaid_amount)).toBe(60000);
    expect(afterPay1.data.payment_status).toBe('partial');

    // 第二笔回款 60000：自动化聚合并回写 paid / unpaid_amount=0
    await createRecord(salesRep1, 'crm_payment', {
      title: '尾款',
      customer_id: customerId,
      contract_id: contractId,
      amount: 60000,
      method: 'bank',
      status: 'confirmed',
    });
    await processOutbox();
    const afterPay2 = await getRecord(salesRep1, 'crm_contract', contractId);
    expect(Number(afterPay2.data.paid_amount)).toBe(100000);
    expect(Number(afterPay2.data.unpaid_amount)).toBe(0);
    expect(afterPay2.data.payment_status).toBe('paid');

    const paymentQuery = await req(salesRep1, 'POST', '/api/v1/records/crm_payment/query', {
      page: 1,
      pageSize: 50,
    });
    expect(paymentQuery.statusCode, paymentQuery.body).toBe(200);
    expect(data<{ total: number }>(paymentQuery).total).toBe(2);

    // 合法开票申请：lookup 回填合同金额
    const invoice = await createRecord(salesRep1, 'crm_invoice', {
      invoice_title: '深圳星河科技有限公司',
      customer_id: customerId,
      contract_id: contractId,
      invoice_amount: 30000,
      invoice_type: 'general',
    });
    expect(Number(invoice.data.invoice_amount)).toBe(30000);
    const invoiceView = await getRecord(salesRep1, 'crm_invoice', invoice.id);
    expect(Number(invoiceView.data.contract_amount)).toBe(100000);

    // 超合同额开票申请：data.validate 拦截（422）
    const overInvoice = await req(salesRep1, 'POST', '/api/v1/records/crm_invoice', {
      data: {
        invoice_title: '深圳星河科技有限公司',
        customer_id: customerId,
        contract_id: contractId,
        invoice_amount: 100000.01,
        invoice_type: 'general',
      },
      submit: false,
    });
    expect(overInvoice.statusCode, overInvoice.body).toBe(422);
    expect(errorCode(overInvoice)).toBe('META_VALIDATION_FAILED');
    expect(overInvoice.body).toContain('开票金额不能超过合同金额');
  });

  it('CRM-T03 销售漏斗与部门/人员业绩排行严格按 dept_sub 数据范围统计', async () => {
    // 同部门（下级华东销售组）专员一的合同与回款已在 CRM-T02 完成：100000 / 100000
    // 市场部专员二创建客户、商机与合同并审批通过：不应进入销售经理（销售部）的看板范围
    const otherCustomer = await createRecord(salesRep2, 'crm_customer', {
      name: '市场部客户',
      phone: '13900000009',
      pool_status: 'private',
    });
    await createRecord(salesRep2, 'crm_opportunity', {
      opportunity_name: '市场部商机',
      customer_id: otherCustomer.id,
      stage: 'proposal',
      amount: 50000,
    });
    const otherContract = await createRecord(salesRep2, 'crm_contract', {
      title: '市场部服务合同',
      customer_id: otherCustomer.id,
      contract_type: 'contract',
      contract_amount: 50000,
    });
    contract2Id = otherContract.id;
    // 市场部没有销售经理审批人，直接构造为已审批生效的合同用于验证数据范围隔离
    await database
      .update(records)
      .set({
        flowStatus: 'approved',
        data: sql`jsonb_set(jsonb_set(jsonb_set(${records.data}, '{contract_status}', '"effective"'::jsonb), '{payment_status}', '"unpaid"'::jsonb), '{unpaid_amount}', to_jsonb(50000::numeric))`,
      })
      .where(eq(records.id, contract2Id));

    const perfRes = await req(salesManager, 'GET', '/api/v1/plugins/plugin_crm/performance');
    expect(perfRes.statusCode, perfRes.body).toBe(200);
    const perf = data<{
      summary: { contractCount: number; contractAmount: number; paidAmount: number; unpaidAmount: number };
      funnel: Array<{ stage: string; label: string; count: number; amount: number }>;
      deptRanking: Array<{ orgName: string; contractCount: number; contractAmount: number; paidAmount: number; collectionRate: number }>;
      userRanking: Array<{ userName: string; contractCount: number; contractAmount: number; paidAmount: number }>;
      scope: { unrestricted: boolean; orgIds: string[] };
    }>(perfRes);

    expect(perf.scope.unrestricted).toBe(false);
    expect(perf.scope.orgIds).toContain(salesDeptId);
    expect(perf.scope.orgIds).not.toContain(otherDeptId);

    expect(perf.summary).toMatchObject({
      contractCount: 1,
      contractAmount: 100000,
      paidAmount: 100000,
      unpaidAmount: 0,
    });
    expect(perf.deptRanking).toHaveLength(1);
    expect(perf.deptRanking[0]).toMatchObject({
      orgName: '华东销售组',
      contractCount: 1,
      contractAmount: 100000,
      paidAmount: 100000,
      collectionRate: 100,
    });
    expect(perf.userRanking).toHaveLength(1);
    expect(perf.userRanking[0]).toMatchObject({
      userName: '销售专员一',
      contractCount: 1,
      contractAmount: 100000,
      paidAmount: 100000,
    });

    // 商机漏斗：仅统计销售部范围，专员二（市场部）的 proposal 商机被过滤
    const initial = perf.funnel.find((item) => item.stage === 'initial');
    const proposal = perf.funnel.find((item) => item.stage === 'proposal');
    expect(initial).toMatchObject({ label: '初步接触', count: 1, amount: 50000 });
    expect(proposal).toMatchObject({ label: '方案报价', count: 0, amount: 0 });
    expect(perf.funnel).toHaveLength(6);

    // 列表查询同样受数据范围约束：经理看不到市场部合同
    const contractList = await req(salesManager, 'POST', '/api/v1/records/crm_contract/query', {
      page: 1,
      pageSize: 50,
    });
    expect(contractList.statusCode, contractList.body).toBe(200);
    const visibleIds = data<{ items: Array<{ id: string }> }>(contractList).items.map((item) => item.id);
    expect(visibleIds).toContain(contractId);
    expect(visibleIds).not.toContain(contract2Id);

    // 全局范围（管理员）可看到两份合同；管理员数据范围 all，不受 dept_sub 限制
    const adminPerfRes = await req(admin, 'GET', '/api/v1/plugins/plugin_crm/performance');
    expect(adminPerfRes.statusCode, adminPerfRes.body).toBe(200);
    const adminPerf = data<{
      summary: { contractCount: number; contractAmount: number };
      scope: { unrestricted: boolean };
    }>(adminPerfRes);
    expect(adminPerf.scope.unrestricted).toBe(true);
    expect(adminPerf.summary.contractCount).toBeGreaterThanOrEqual(2);
    expect(adminPerf.summary.contractAmount).toBeGreaterThanOrEqual(150000);

    // 基础汇总接口：8 类对象计数与公海/私海客户统计
    const summaryRes = await req(salesManager, 'GET', '/api/v1/plugins/plugin_crm/summary');
    expect(summaryRes.statusCode, summaryRes.body).toBe(200);
    const summary = data<{
      counts: Record<string, number>;
      pool: { public: number; private: number };
      maxHold: number;
    }>(summaryRes);
    expect(summary.counts.crm_contract).toBeGreaterThanOrEqual(2);
    expect(summary.counts.crm_payment).toBe(2);
    expect(summary.maxHold).toBe(1);
    expect(summary.pool.public + summary.pool.private).toBeGreaterThanOrEqual(2);
  }, 60_000);
}, 60_000);