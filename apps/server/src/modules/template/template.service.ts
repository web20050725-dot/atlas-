import { Inject, Injectable } from '@nestjs/common';
import {
  compileTemplate,
  compileTemplateUninstall,
  getTemplatePack,
  listTemplatePacks,
  mergeTemplateUpgrade,
  templateClosureCodes,
  templateRegistry,
  type CompiledTemplate,
  type TemplatePack,
  type TemplateParams,
} from '@atlas/templates';
import type { AtomicOp } from '@atlas/changeset';
import { AppException, ERROR_CODES } from '@atlas/shared-types';
import { assertPermission } from '../../common/auth/permissions';
import type { AuthContext } from '../auth/auth.types';
import { ConfigService } from '../config/config.service';
import { TemplateRepository } from './template.repository';
import type {
  TemplateInstallInput,
  TemplateUninstallInput,
  TemplateUpgradeInput,
} from './template.schemas';

interface InstalledManifest {
  templateCode?: unknown;
  version?: unknown;
  params?: unknown;
  pack?: unknown;
  bundle?: unknown;
}

@Injectable()
export class TemplateService {
  constructor(
    @Inject(TemplateRepository) private readonly repository: TemplateRepository,
    @Inject(ConfigService) private readonly config: ConfigService,
  ) {}

  async list(auth: AuthContext) {
    assertPermission(auth.currentUser, 'cfg:changeset:read');
    const installed = await this.repository.listInstalled(auth.tenant.id);
    const installedMap = new Map(installed.map((row) => [row.templateCode, row]));
    return {
      items: listTemplatePacks().map((pack) => {
        const row = installedMap.get(pack.code);
        return {
          code: pack.code,
          name: pack.name,
          version: pack.version,
          category: pack.category,
          description: pack.description,
          params: pack.params ?? [],
          requires: pack.requires ?? [],
          includes: (pack.includes ?? []).map((item) =>
            typeof item === 'string' ? item : item.code,
          ),
          closure: templateClosureCodes(pack.code),
          installed: !!row,
          installedVersion: row?.version ?? null,
          installedAt: row?.installedAt ?? null,
        };
      }),
      installed: installed.map((row) => ({
        templateCode: row.templateCode,
        version: row.version,
        installedAt: row.installedAt,
        manifest: summarizeManifest(row.manifestJson),
      })),
    };
  }

  async install(auth: AuthContext, code: string, input: TemplateInstallInput) {
    return this.installWithExtraOps(auth, code, input, []);
  }

  /** 配置智能体首次建体系时，可在同一变更集内追加客户口述的部门/车间。 */
  async installWithExtraOps(
    auth: AuthContext,
    code: string,
    input: TemplateInstallInput,
    extraOps: AtomicOp[],
  ) {
    assertPermission(auth.currentUser, 'cfg:changeset:propose');
    const pack = getTemplatePack(code);
    if (!pack) throw new AppException(ERROR_CODES.NOT_FOUND, '模板不存在', 404);
    const installed = await this.repository.listInstalled(auth.tenant.id);
    if (installed.some((row) => row.templateCode === code)) {
      throw new AppException(ERROR_CODES.CONFLICT, '模板已安装，请使用升级接口', 409, {
        templateCode: code,
      });
    }

    const compiled = compileTemplate(pack, {
      params: normalizeParams(input.params),
      installedCodes: installed.map((row) => row.templateCode),
      registry: templateRegistry(),
    });
    const metadata = this.installMetadata(compiled);
    const ops = [...(await this.filterExisting(auth, compiled.ops)), ...extraOps];
    const result = await this.config.create(
      auth,
      {
        title: `安装模板：${pack.name}`,
        reason: `模板安装 ${pack.code}@${pack.version}`,
        ops,
      },
      'template',
      metadata,
    );
    return {
      template: { code: pack.code, name: pack.name, version: pack.version },
      templateCodes: compiled.codes,
      guideTasks: compiled.guideTasks,
      ...result,
    };
  }

  async upgrade(auth: AuthContext, code: string, input: TemplateUpgradeInput) {
    assertPermission(auth.currentUser, 'cfg:changeset:propose');
    const installed = await this.repository.listInstalled(auth.tenant.id);
    const row = installed.find((item) => item.templateCode === code);
    if (!row) throw new AppException(ERROR_CODES.NOT_FOUND, '模板尚未安装', 404);
    const pack = getTemplatePack(code);
    if (!pack) throw new AppException(ERROR_CODES.NOT_FOUND, '模板不存在', 404);
    const oldPack = readManifestPack(row.manifestJson);
    if (!oldPack) {
      throw new AppException(
        ERROR_CODES.CONFLICT,
        '安装记录缺少原始模板基线，无法进行三方合并，请重新安装或手工迁移',
        409,
      );
    }
    if (row.version === pack.version) {
      return {
        upToDate: true,
        template: { code: pack.code, name: pack.name, version: pack.version },
        conflicts: [],
        summary: { added: 0, updated: 0, skipped: 0, conflicts: 0 },
      };
    }

    const params = normalizeParams(input.params ?? readManifestParams(row.manifestJson));
    const oldCompiled = compileTemplate(oldPack, {
      params,
      registry: templateRegistry(),
    });
    const newCompiled = compileTemplate(pack, {
      params,
      installedCodes: installed.map((item) => item.templateCode).filter((item) => item !== code),
      registry: templateRegistry(),
    });
    const snapshot = await this.repository.snapshot(
      auth.tenant.id,
      codesOf(oldCompiled, newCompiled),
    );
    const merged = mergeTemplateUpgrade(oldCompiled.ops, newCompiled.ops, snapshot);
    if (merged.ops.length === 0) {
      return {
        upToDate: false,
        template: { code: pack.code, name: pack.name, version: pack.version },
        changeset: null,
        conflicts: merged.conflicts,
        summary: merged.summary,
      };
    }
    const result = await this.config.create(
      auth,
      {
        title: `升级模板：${pack.name} ${row.version} → ${pack.version}`,
        reason: `三方合并升级 ${pack.code}`,
        ops: merged.ops,
      },
      'template',
      this.installMetadata(newCompiled),
    );
    return {
      upToDate: false,
      template: { code: pack.code, name: pack.name, version: pack.version },
      conflicts: merged.conflicts,
      summary: merged.summary,
      ...result,
    };
  }

  async uninstall(auth: AuthContext, code: string, _input: TemplateUninstallInput) {
    assertPermission(auth.currentUser, 'cfg:changeset:propose');
    const installed = await this.repository.listInstalled(auth.tenant.id);
    const row = installed.find((item) => item.templateCode === code);
    if (!row) throw new AppException(ERROR_CODES.NOT_FOUND, '模板尚未安装', 404);
    const rootPack = getTemplatePack(code);
    const manifest = readManifest(row.manifestJson);
    const bundle = Array.isArray(manifest?.bundle)
      ? manifest.bundle.filter((item): item is string => typeof item === 'string')
      : [code];
    const rootCodes =
      rootPack?.category === 'preset'
        ? bundle.filter((item) => getTemplatePack(item)?.category !== 'base')
        : [code];
    const installedCodes = new Set(installed.map((item) => item.templateCode));
    for (const item of rootCodes) installedCodes.delete(item);

    const ops: AtomicOp[] = [];
    const seen = new Set<string>();
    const objects: string[] = [];
    const flows: string[] = [];
    const automations: string[] = [];
    const dashboards: string[] = [];

    for (const item of rootCodes) {
      const itemRow = installed.find((candidate) => candidate.templateCode === item);
      const itemPack =
        (itemRow ? readManifestPack(itemRow.manifestJson) : undefined) ?? getTemplatePack(item);
      if (!itemPack) continue;
      const params = itemRow ? readManifestParams(itemRow.manifestJson) : {};
      const compiled = compileTemplate(itemPack, {
        params,
        installedCodes: [...installedCodes],
        registry: templateRegistry(),
      });
      const plan = compileTemplateUninstall(compiled);
      objects.push(...plan.objects);
      flows.push(...plan.flows);
      automations.push(...plan.automations);
      dashboards.push(...plan.dashboards);
      for (const op of plan.ops) {
        const key = `${op.op}:${'code' in op ? op.code : ''}`;
        if (seen.has(key)) continue;
        seen.add(key);
        ops.push(op);
      }
    }

    if (ops.length === 0) {
      throw new AppException(
        ERROR_CODES.CONFLICT,
        '该模板没有可归档的配置对象；基础角色模板由平台维护，不能单独卸载',
        409,
      );
    }

    const result = await this.config.create(
      auth,
      {
        title: `卸载模板：${rootPack?.name ?? code}`,
        reason: `模板卸载 ${rootCodes.join(', ')}，历史业务记录保留`,
        ops,
      },
      'template',
      { templateUninstalls: rootCodes },
    );
    return {
      template: { code, name: rootPack?.name ?? code },
      templateCodes: rootCodes,
      archived: { objects, flows, automations, dashboards },
      ...result,
    };
  }

  private async filterExisting(auth: AuthContext, ops: AtomicOp[]): Promise<AtomicOp[]> {
    const existing = await this.repository.existingCodes(auth.tenant.id);
    return ops.filter((op) => {
      if (op.op === 'org.unit.create' && existing.orgUnits.has(op.code)) return false;
      if (op.op === 'role.create' && existing.roles.has(op.code)) return false;
      return true;
    });
  }

  private installMetadata(compiled: CompiledTemplate): Record<string, unknown> {
    return {
      templateInstalls: compiled.codes.map((code) => {
        const pack = getTemplatePack(code);
        const version = pack?.version ?? 'unknown';
        return {
          templateCode: code,
          version,
          manifest: {
            templateCode: code,
            version,
            params: compiled.paramsByCode[code] ?? {},
            bundle: compiled.codes,
            pack,
          },
        };
      }),
    };
  }
}

function normalizeParams(value: unknown): TemplateParams {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return value as TemplateParams;
}

function readManifest(value: Record<string, unknown>): InstalledManifest | null {
  return value && typeof value === 'object' ? (value as InstalledManifest) : null;
}

function readManifestPack(value: Record<string, unknown>): TemplatePack | undefined {
  const manifest = readManifest(value);
  const pack = manifest?.pack;
  if (!pack || typeof pack !== 'object' || Array.isArray(pack)) return undefined;
  const candidate = pack as Partial<TemplatePack>;
  if (
    typeof candidate.code !== 'string' ||
    typeof candidate.name !== 'string' ||
    typeof candidate.version !== 'string' ||
    typeof candidate.category !== 'string'
  ) {
    return undefined;
  }
  return candidate as TemplatePack;
}

function readManifestParams(value: Record<string, unknown>): TemplateParams {
  const manifest = readManifest(value);
  return normalizeParams(manifest?.params);
}

function codesOf(...compiled: CompiledTemplate[]): {
  objects: string[];
  flows: string[];
  automations: string[];
  dashboards: string[];
} {
  const objects = new Set<string>();
  const flows = new Set<string>();
  const automations = new Set<string>();
  const dashboards = new Set<string>();
  for (const item of compiled) {
    for (const op of item.ops) {
      if (op.op === 'object.create') objects.add(op.code);
      if (op.op === 'flow.upsert') flows.add(op.code);
      if (op.op === 'automation.upsert') automations.add(op.code);
      if (op.op === 'dashboard.upsert') dashboards.add(op.code);
    }
  }
  return {
    objects: [...objects],
    flows: [...flows],
    automations: [...automations],
    dashboards: [...dashboards],
  };
}

function summarizeManifest(value: Record<string, unknown>): Record<string, unknown> {
  return {
    templateCode: value.templateCode,
    version: value.version,
    params: value.params,
    bundle: value.bundle,
  };
}
