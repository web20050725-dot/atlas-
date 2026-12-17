import { randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { AppException, ERROR_CODES } from '@atlas/shared-types';
import { formSchemaSchema, type FieldDefinition, type FormSchema } from '@atlas/form-core';
import { assertPermission, hasPermission } from '../../common/auth/permissions';
import type { AuthContext } from '../auth/auth.types';
import { IamService } from '../iam/iam.service';
import { MetaRepository } from './meta.repository';
import { compileRecordFilter, compileRecordSort } from '../record/record.query';
import type { SavePersonalViewInput, SaveSearchSchemeInput } from './meta.schemas';

type SchemaField = FieldDefinition & { status?: string };
type SchemaSubtable = {
  code: string;
  name: string;
  fields: SchemaField[];
  minRows?: number;
  maxRows?: number;
};

const FIELD_PERMISSION_ACTIONS = ['read'] as const;

function isFieldVisible(field: SchemaField, access: string | undefined): boolean {
  return field.hidden !== true && field.status !== 'hidden' && access !== 'hidden';
}

function collectConditionFields(node: unknown, output: Set<string>): void {
  if (!node || typeof node !== 'object') return;
  const value = node as {
    field?: unknown;
    conditions?: unknown;
    logic?: unknown;
  };
  if (typeof value.field === 'string') output.add(value.field);
  if (Array.isArray(value.conditions)) {
    for (const child of value.conditions) collectConditionFields(child, output);
  }
}

@Injectable()
export class MetaService {
  constructor(
    @Inject(MetaRepository) private readonly repository: MetaRepository,
    @Inject(IamService) private readonly iam: IamService,
  ) {}

  async listObjects(auth: AuthContext, includeArchived: boolean) {
    if (includeArchived && !auth.currentUser.isConfigAdmin) {
      throw new AppException(ERROR_CODES.IAM_FORBIDDEN, '仅配置管理员可查看已归档业务对象', 403);
    }
    const objects = await this.repository.listObjects(auth.tenant.id, includeArchived);
    const items = objects
      .filter((object) => hasPermission(auth.currentUser, `obj:${object.code}:read`))
      .map((object) => ({
        ...object,
        permissions: {
          read: true,
          create: hasPermission(auth.currentUser, `obj:${object.code}:create`),
          update: hasPermission(auth.currentUser, `obj:${object.code}:update`),
          delete: hasPermission(auth.currentUser, `obj:${object.code}:delete`),
          export: hasPermission(auth.currentUser, `obj:${object.code}:export`),
          print: hasPermission(auth.currentUser, `obj:${object.code}:print`),
        },
        archived: object.status === 'archived',
      }));
    return { items };
  }

  async getObject(auth: AuthContext, code: string) {
    const object = await this.repository.findObject(auth.tenant.id, code);
    if (!object) throw new AppException(ERROR_CODES.META_OBJECT_NOT_FOUND, '业务对象不存在', 404);
    assertPermission(auth.currentUser, `obj:${code}:read`);

    const schema = this.parseObjectSchema(object.schemaJson);
    const fieldAccess = await this.iam.getFieldAccessMap(auth.tenant.id, auth.currentUser.id, code);

    const visibleFields = schema.fields.filter((field) =>
      isFieldVisible(field, fieldAccess.get(field.code)),
    );
    const visibleCodes = new Set(visibleFields.map((field) => field.code));
    const visibleAccess = new Map(
      [...fieldAccess.entries()].filter(([fieldCode]) => visibleCodes.has(fieldCode)),
    );

    const subtables = (schema.subtables ?? []).map((subtable) => ({
      ...(subtable as SchemaSubtable),
      fields: (subtable.fields as SchemaField[]).filter((field) =>
        isFieldVisible(field, fieldAccess.get(field.code)),
      ),
    }));

    const groups = (schema.layout?.groups ?? [])
      .map((group) => ({
        ...group,
        items: group.items.filter((fieldCode) => visibleCodes.has(fieldCode)),
      }))
      .filter((group) => group.items.length > 0);

    const rules = (schema.rules ?? []).filter((rule) => {
      const referenced = new Set<string>();
      collectConditionFields(rule.when, referenced);
      for (const effect of rule.effects) {
        if ('fields' in effect && Array.isArray(effect.fields)) {
          for (const field of effect.fields) referenced.add(field);
        }
      }
      return [...referenced].every((field) => visibleCodes.has(field));
    });

    const printTemplates = auth.currentUser.isConfigAdmin ? (schema.printTemplates ?? []) : [];

    const trimmedSchema = {
      ...schema,
      fields: visibleFields,
      subtables,
      layout: { groups },
      rules,
      printTemplates,
    };

    return {
      id: object.id,
      code: object.code,
      name: object.name,
      groupName: object.groupName,
      icon: object.icon,
      description: object.description,
      status: object.status,
      flowCode: object.flowCode,
      version: object.version,
      updatedAt: object.updatedAt,
      schema: trimmedSchema,
      fieldAccess: Object.fromEntries(visibleAccess),
      permissions: {
        read: true,
        create: object.status === 'active' && hasPermission(auth.currentUser, `obj:${code}:create`),
        update: object.status === 'active' && hasPermission(auth.currentUser, `obj:${code}:update`),
        delete: object.status === 'active' && hasPermission(auth.currentUser, `obj:${code}:delete`),
        export: hasPermission(auth.currentUser, `obj:${code}:export`),
        print: hasPermission(auth.currentUser, `obj:${code}:print`),
      },
    };
  }

  async listViews(auth: AuthContext, objectCode: string) {
    const object = await this.requireObject(auth, objectCode);
    assertPermission(auth.currentUser, `obj:${object.code}:read`);
    const views = await this.repository.listViews(auth.tenant.id, objectCode, auth.currentUser.id);
    return {
      items: views.map((view) => ({
        id: view.id,
        code: view.code,
        name: view.name,
        isPublic: view.isPublic,
        ownerUserId: view.ownerUserId,
        config: view.configJson,
        sort: view.sort,
      })),
    };
  }

  async savePersonalView(auth: AuthContext, objectCode: string, input: SavePersonalViewInput) {
    await this.requireObject(auth, objectCode);
    assertPermission(auth.currentUser, `obj:${objectCode}:read`);
    const result = await this.repository.savePersonalView(auth, objectCode, input);
    if (result.conflict) {
      throw new AppException(ERROR_CODES.CONFLICT, '该视图编码已被公共视图占用，请更换编码', 409);
    }
    return result.view;
  }

  async listSearchSchemes(auth: AuthContext, objectCode: string) {
    const object = await this.requireObject(auth, objectCode);
    assertPermission(auth.currentUser, `obj:${object.code}:read`);
    const rows = await this.repository.listSearchSchemes(
      auth.tenant.id,
      object.code,
      auth.currentUser.id,
    );
    return {
      items: rows.map((row) => ({
        id: row.id,
        code: row.code,
        name: row.name,
        shared: row.isPublic,
        ownerUserId: row.ownerUserId,
        config: row.configJson,
        editable:
          row.ownerUserId === auth.currentUser.id ||
          auth.currentUser.isConfigAdmin ||
          hasPermission(auth.currentUser, `obj:${object.code}:manage`),
      })),
    };
  }

  async saveSearchScheme(auth: AuthContext, objectCode: string, input: SaveSearchSchemeInput) {
    const object = await this.requireObject(auth, objectCode);
    assertPermission(auth.currentUser, `obj:${object.code}:read`);
    const shared = input.shared === true;
    if (
      shared &&
      !auth.currentUser.isConfigAdmin &&
      !hasPermission(auth.currentUser, `obj:${object.code}:manage`)
    ) {
      throw new AppException(ERROR_CODES.IAM_FORBIDDEN, '共享搜索方案需要对象管理权限', 403);
    }
    const schema = this.parseObjectSchema(object.schemaJson);
    const context = {
      fields: new Map(schema.fields.map((field) => [field.code, field])),
      alias: 'records',
      tenantId: auth.tenant.id,
    };
    if (input.config.filterAst !== undefined) {
      compileRecordFilter(input.config.filterAst, context);
    }
    if (input.config.sorts && input.config.sorts.length > 0) {
      compileRecordSort(input.config.sorts, context);
    }
    let code = input.code ?? `scheme_${randomUUID().slice(0, 8)}`;
    const existing = await this.repository.findView(auth.tenant.id, object.code, code);
    if (existing) {
      const canEdit =
        existing.ownerUserId === auth.currentUser.id ||
        auth.currentUser.isConfigAdmin ||
        hasPermission(auth.currentUser, `obj:${object.code}:manage`);
      if (!canEdit || existing.ownerUserId === null) {
        throw new AppException(ERROR_CODES.CONFLICT, '搜索方案编码已被占用或无权修改', 409);
      }
    }
    const configJson = { ...input.config, searchScheme: true };
    const saved = await this.repository.saveSearchScheme(auth, object.code, {
      code,
      name: input.name,
      shared,
      config: configJson,
    });
    if (!saved) {
      throw new AppException(ERROR_CODES.INTERNAL_ERROR, '搜索方案保存失败', 500);
    }
    return {
      id: saved.id,
      code: saved.code,
      name: saved.name,
      shared: saved.isPublic,
      ownerUserId: saved.ownerUserId,
      config: saved.configJson,
    };
  }

  async deleteSearchScheme(auth: AuthContext, objectCode: string, schemeCode: string) {
    const object = await this.requireObject(auth, objectCode);
    assertPermission(auth.currentUser, `obj:${object.code}:read`);
    const existing = await this.repository.findView(auth.tenant.id, object.code, schemeCode);
    const isScheme = Boolean(
      existing &&
        existing.configJson &&
        (existing.configJson as Record<string, unknown>).searchScheme === true,
    );
    if (!existing || !isScheme) {
      throw new AppException(ERROR_CODES.NOT_FOUND, '搜索方案不存在', 404);
    }
    const canDelete =
      existing.ownerUserId === auth.currentUser.id ||
      auth.currentUser.isConfigAdmin ||
      hasPermission(auth.currentUser, `obj:${object.code}:manage`);
    if (!canDelete) {
      throw new AppException(ERROR_CODES.IAM_FORBIDDEN, '无权删除该搜索方案', 403);
    }
    await this.repository.deleteView(auth.tenant.id, existing.id);
    return { deleted: true };
  }

  private async requireObject(auth: AuthContext, code: string) {
    const object = await this.repository.findObject(auth.tenant.id, code);
    if (!object) throw new AppException(ERROR_CODES.META_OBJECT_NOT_FOUND, '业务对象不存在', 404);
    return object;
  }

  private parseObjectSchema(raw: Record<string, unknown>): FormSchema {
    const parsed = formSchemaSchema.safeParse(raw);
    if (!parsed.success) {
      throw new AppException(
        ERROR_CODES.META_VALIDATION_FAILED,
        '业务对象模式配置不合法，请联系配置管理员',
        500,
        parsed.error.issues,
      );
    }
    return parsed.data;
  }
}

export { FIELD_PERMISSION_ACTIONS };
