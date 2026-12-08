import { Inject, Injectable, Logger } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { AppException, ERROR_CODES } from '@atlas/shared-types';
import { AuditService } from '../audit/audit.service';
import type { AuthContext } from '../auth/auth.types';
import { assertConfigAdmin } from './config.guard';
import { GuideRepository, type GuideTaskRow } from './guide.repository';
import { BASELINE_GUIDE_TASKS, GUIDE_MODULES, type GuideTaskDefinition } from './guide.tasks';

const OBJECT_MODULES: Record<string, string> = {
  office_expense: 'expense',
  office_leave: 'expense',
  office_travel: 'expense',
  office_purchase_req: 'purchase',
  office_purchase_order: 'purchase',
  mfg_production_report: 'production',
  mfg_work_order: 'production',
  mfg_quality_issue: 'production',
};

const MODULE_BY_TEMPLATE_CATEGORY: Record<string, string> = {
  office: 'expense',
  factory: 'production',
  base: 'iam',
  dashboard: 'report',
  preset: 'org',
};

interface TemplateGuideTask {
  code: string;
  title: string;
  description?: string;
  category?: string;
  targetPath?: string;
  templateCode?: string;
}

export interface GuideMap {
  modules: Array<{
    code: string;
    name: string;
    total: number;
    done: number;
    percent: number;
  }>;
  tasks: GuideTaskRow[];
  next: GuideTaskRow[];
}

@Injectable()
export class GuideService {
  private readonly logger = new Logger(GuideService.name);

  constructor(
    @Inject(GuideRepository) private readonly repository: GuideRepository,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  async getMap(auth: AuthContext): Promise<GuideMap> {
    assertConfigAdmin(auth);
    await this.ensureBaseline(auth.tenant.id);
    const counts = await this.repository.counts(auth.tenant.id);
    const doneCodes: string[] = [];
    if (counts.orgUnits > 0) doneCodes.push('setup_org');
    if (counts.roles > 0) doneCodes.push('setup_roles');
    if (counts.objectCodes.includes('office_expense')) doneCodes.push('setup_expense');
    if (counts.objectCodes.includes('office_purchase_req')) doneCodes.push('setup_purchase');
    if (counts.objectCodes.includes('mfg_production_report')) doneCodes.push('setup_production');
    if (counts.flows > 0) doneCodes.push('setup_flow');
    if (counts.dashboards > 0) doneCodes.push('setup_report');
    if (counts.kbDocuments > 0) doneCodes.push('setup_kb');
    await this.repository.markDone(auth.tenant.id, doneCodes);
    const tasks = await this.repository.listTasks(auth.tenant.id);
    return this.buildMap(tasks);
  }

  async skipTask(auth: AuthContext, code: string): Promise<{ task: GuideTaskRow; map: GuideMap }> {
    assertConfigAdmin(auth);
    const task = await this.repository.skipTask(auth.tenant.id, code);
    if (!task) throw new AppException(ERROR_CODES.NOT_FOUND, '引导任务不存在', 404);
    await this.audit.record({
      tenantId: auth.tenant.id,
      userId: auth.currentUser.id,
      channel: auth.via,
      action: 'agent.guide.skip',
      targetType: 'guide_task',
      targetId: task.id,
      result: 'ok',
      detail: { code },
      ip: auth.session.ip,
    });
    return { task, map: await this.getMap(auth) };
  }

  async syncTemplateTasks(auth: AuthContext, tasks: TemplateGuideTask[]): Promise<void> {
    if (tasks.length === 0) return;
    await this.repository.upsertTasks(
      auth.tenant.id,
      tasks.map((task, index) => ({
        code: task.code,
        module: MODULE_BY_TEMPLATE_CATEGORY[task.category ?? ''] ?? 'org',
        title: task.title,
        kind: 'setup',
        priority: 60 - Math.min(index, 20),
        estMinutes: 2,
        payload: {
          targetPath: task.targetPath ?? '/studio',
          templateCode: task.templateCode ?? null,
          description: task.description ?? null,
        },
      })),
    );
  }

  /** 每周主动扫描：数据信号转成可执行的优化引导任务，不直接改配置。 */
  async scanTenant(tenantId: string, force = false): Promise<number> {
    const profileRow = await this.repository.getProfile(tenantId);
    const profile = profileRow?.profileJson ?? {};
    const lastScan =
      typeof profile.optimizationScanAt === 'string' ? profile.optimizationScanAt : null;
    if (!force && lastScan && Date.now() - Date.parse(lastScan) < 7 * 24 * 60 * 60 * 1_000) {
      return 0;
    }
    const [slow, rejected, misses] = await Promise.all([
      this.repository.slowFlows(tenantId),
      this.repository.rejectedObjects(tenantId),
      this.repository.repeatedMisses(tenantId),
    ]);
    const definitions: GuideTaskDefinition[] = [];
    for (const item of slow) {
      definitions.push({
        code: `optimize_flow_${item.flowCode}`,
        module: 'flow',
        title: `优化审批：${item.flowCode} 平均耗时 ${item.hours.toFixed(1)} 小时`,
        kind: 'optimize',
        priority: 85,
        estMinutes: 3,
        payload: {
          action: 'open_flow',
          flowCode: item.flowCode,
          targetPath: '/studio/flows',
        },
        evidence: { signal: 'slow_approval', count: item.count, avgHours: item.hours },
      });
    }
    for (const item of rejected) {
      const percent = Math.round((item.rejected / item.total) * 100);
      definitions.push({
        code: `optimize_object_${item.objectCode}`,
        module: OBJECT_MODULES[item.objectCode] ?? 'flow',
        title: `降低驳回率：${item.objectCode} 近 30 天驳回率 ${percent}%`,
        kind: 'optimize',
        priority: 82,
        estMinutes: 3,
        payload: {
          action: 'open_object',
          objectCode: item.objectCode,
          targetPath: `/studio/objects/${item.objectCode}`,
        },
        evidence: { signal: 'high_rejection', total: item.total, rejected: item.rejected },
      });
    }
    for (const item of misses) {
      const digest = createHash('sha1').update(item.question).digest('hex').slice(0, 10);
      definitions.push({
        code: `optimize_kb_${digest}`,
        module: 'kb',
        title: `补充知识库：近 14 天重复提问 ${item.count} 次「${item.question.slice(0, 18)}」`,
        kind: 'optimize',
        priority: 78,
        estMinutes: 2,
        payload: {
          action: 'add_kb_document',
          question: item.question,
          targetPath: '/studio/kb',
        },
        evidence: { signal: 'repeated_question', count: item.count, question: item.question },
      });
    }
    if (definitions.length > 0) await this.repository.upsertTasks(tenantId, definitions);
    await this.repository.saveProfile(tenantId, {
      ...profile,
      optimizationScanAt: new Date().toISOString(),
      optimizationScanCount: definitions.length,
    });
    return definitions.length;
  }

  async scanAllTenants(): Promise<number> {
    const tenants = await this.repository.listTenantIds();
    let total = 0;
    for (const tenantId of tenants) {
      try {
        total += await this.scanTenant(tenantId);
      } catch (error) {
        this.logger.warn(
          `租户 ${tenantId} 优化扫描失败：${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    return total;
  }

  private async ensureBaseline(tenantId: string): Promise<void> {
    await this.repository.upsertTasks(tenantId, BASELINE_GUIDE_TASKS);
  }

  private buildMap(tasks: GuideTaskRow[]): GuideMap {
    const modules = GUIDE_MODULES.map((module) => {
      const scoped = tasks.filter((task) => task.module === module.code);
      const done = scoped.filter((task) => task.status === 'done').length;
      return {
        code: module.code,
        name: module.name,
        total: scoped.length,
        done,
        percent: scoped.length === 0 ? 0 : Math.round((done / scoped.length) * 100),
      };
    });
    const doneSet = new Set(
      tasks.filter((task) => task.status === 'done').map((task) => task.code),
    );
    const next = tasks
      .filter((task) => task.status === 'pending' || task.status === 'in_progress')
      .filter((task) => task.dependsOn.every((code) => doneSet.has(code)))
      .slice(0, 3);
    return { modules, tasks, next };
  }
}
