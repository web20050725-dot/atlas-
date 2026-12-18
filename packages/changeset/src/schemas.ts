import { z } from 'zod';

export const CHANGESET_SOURCES = ['ui', 'agent', 'template', 'api', 'rollback'] as const;
export type ChangesetSource = (typeof CHANGESET_SOURCES)[number];

const codeSchema = z
  .string()
  .trim()
  .regex(/^[A-Za-z][A-Za-z0-9_.-]{0,63}$/, '编码格式不合法');
const idSchema = z.string().trim().min(1).max(128);
const uuidSchema = z.string().uuid();
const patchSchema = z.record(z.unknown());
const fieldSchema = z
  .object({
    code: z
      .string()
      .trim()
      .regex(/^[A-Za-z][A-Za-z0-9_]{0,63}$/, '字段编码格式不合法'),
    name: z.string().trim().min(1).max(100),
    type: z.string().trim().min(1).max(32),
  })
  .passthrough();
const objectSchemaSchema = z
  .object({
    fields: z.array(fieldSchema).min(1),
  })
  .passthrough();
const flowDefinitionSchema = z
  .object({
    root: z.record(z.unknown()),
  })
  .passthrough();
const layoutSchema = z.record(z.unknown());
const viewSchema = z
  .object({
    code: codeSchema,
    name: z.string().trim().min(1).max(100),
  })
  .passthrough();
const printTemplateSchema = z
  .object({
    code: codeSchema,
    name: z.string().trim().min(1).max(100),
  })
  .passthrough();
const automationActionSchema = z.record(z.unknown());
const branchSchema = z
  .object({
    id: idSchema,
    name: z.string().trim().min(1).max(100),
    priority: z.number().int().min(1).max(1000),
  })
  .passthrough();

const atomicOpSchemas = [
  z.object({
    op: z.literal('org.type.upsert'),
    code: codeSchema,
    name: z.string().trim().min(1).max(100),
    allowedParents: z.array(codeSchema).optional(),
    icon: z.string().max(100).optional(),
  }),
  z.object({
    op: z.literal('org.unit.create'),
    code: codeSchema,
    name: z.string().trim().min(1).max(100),
    typeCode: codeSchema,
    parentCode: codeSchema.optional(),
    leaderId: uuidSchema.optional(),
    sort: z.number().int().optional(),
  }),
  z.object({
    op: z.literal('org.unit.update'),
    code: codeSchema,
    patch: z
      .object({
        name: z.string().trim().min(1).max(100).optional(),
        leaderId: uuidSchema.nullable().optional(),
        sort: z.number().int().optional(),
      })
      .strict(),
  }),
  z.object({
    op: z.literal('org.unit.move'),
    code: codeSchema,
    newParentCode: codeSchema.nullable(),
  }),
  z.object({ op: z.literal('org.unit.archive'), code: codeSchema }),
  z.object({
    op: z.literal('position.upsert'),
    code: codeSchema,
    name: z.string().trim().min(1).max(100),
    gradeCode: codeSchema.optional(),
    description: z.string().max(500).optional(),
  }),
  z.object({
    op: z.literal('grade.upsert'),
    code: codeSchema,
    name: z.string().trim().min(1).max(100),
    level: z.number().int().min(1).max(100),
  }),
  z.object({
    op: z.literal('role.create'),
    code: codeSchema,
    name: z.string().trim().min(1).max(100),
    description: z.string().max(500).optional(),
    isConfigAdmin: z.boolean().optional(),
  }),
  z.object({
    op: z.literal('role.update'),
    code: codeSchema,
    patch: z
      .object({
        name: z.string().trim().min(1).max(100).optional(),
        description: z.string().max(500).optional(),
        isConfigAdmin: z.boolean().optional(),
      })
      .strict(),
  }),
  z.object({ op: z.literal('role.archive'), code: codeSchema }),
  z.object({
    op: z.literal('role.perm.set'),
    roleCode: codeSchema,
    grant: z.array(z.string().min(1).max(100)).optional(),
    revoke: z.array(z.string().min(1).max(100)).optional(),
  }),
  z
    .object({
      op: z.literal('role.data_scope.set'),
      roleCode: codeSchema,
      objectCode: codeSchema,
      scopeType: z.enum(['self', 'dept', 'dept_sub', 'direct_subordinate', 'orgs', 'all', 'custom']),
      orgUnitCodes: z.array(codeSchema).optional(),
      conditionAst: z.record(z.unknown()).optional(),
    })
    .superRefine((op, ctx) => {
      if (op.scopeType === 'orgs' && !op.orgUnitCodes?.length) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['orgUnitCodes'],
          message: 'orgs 数据范围必须指定组织编码',
        });
      }
      if (op.scopeType === 'custom' && !op.conditionAst) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['conditionAst'],
          message: 'custom 数据范围必须提供条件 AST',
        });
      }
    }),
  z.object({
    op: z.literal('role.field_perm.set'),
    roleCode: codeSchema,
    objectCode: codeSchema,
    fieldCode: z.string().min(1).max(64),
    access: z.enum(['hidden', 'masked', 'read', 'write']),
  }),
  z.object({
    op: z.literal('object.create'),
    code: codeSchema,
    name: z.string().trim().min(1).max(100),
    groupName: z.string().max(100).optional(),
    icon: z.string().max(100).optional(),
    schema: objectSchemaSchema,
    flowCode: codeSchema.optional(),
    isPlugin: z.boolean().optional(),
    pluginCode: codeSchema.optional(),
  }),
  z.object({
    op: z.literal('object.update'),
    code: codeSchema,
    patch: z.record(z.unknown()),
  }),
  z.object({ op: z.literal('object.archive'), code: codeSchema }),
  z.object({
    op: z.literal('field.add'),
    objectCode: codeSchema,
    field: fieldSchema,
    groupId: idSchema.optional(),
    afterFieldCode: z.string().min(1).max(64).optional(),
  }),
  z.object({
    op: z.literal('field.update'),
    objectCode: codeSchema,
    fieldCode: z.string().min(1).max(64),
    patch: patchSchema,
  }),
  z.object({
    op: z.literal('field.hide'),
    objectCode: codeSchema,
    fieldCode: z.string().min(1).max(64),
  }),
  z.object({
    op: z.literal('field.restore'),
    objectCode: codeSchema,
    fieldCode: z.string().min(1).max(64),
  }),
  z.object({
    op: z.literal('subtable.upsert'),
    objectCode: codeSchema,
    subtable: z
      .object({
        code: z.string().min(1).max(64),
        name: z.string().min(1).max(100),
        fields: z.array(fieldSchema).min(1),
      })
      .passthrough(),
  }),
  z.object({
    op: z.literal('layout.update'),
    objectCode: codeSchema,
    layout: layoutSchema,
  }),
  z.object({
    op: z.literal('rule.upsert'),
    objectCode: codeSchema,
    rule: z.object({ id: idSchema }).passthrough(),
  }),
  z.object({
    op: z.literal('rule.remove'),
    objectCode: codeSchema,
    ruleId: idSchema,
  }),
  z.object({
    op: z.literal('state_machine.set'),
    objectCode: codeSchema,
    stateMachine: z.record(z.unknown()),
  }),
  z.object({ op: z.literal('view.upsert'), objectCode: codeSchema, view: viewSchema }),
  z.object({
    op: z.literal('view.remove'),
    objectCode: codeSchema,
    viewCode: codeSchema,
  }),
  z.object({
    op: z.literal('print_template.upsert'),
    objectCode: codeSchema,
    template: printTemplateSchema,
  }),
  z.object({
    op: z.literal('print_template.remove'),
    objectCode: codeSchema,
    templateCode: codeSchema,
  }),
  z.object({
    op: z.literal('flow.upsert'),
    code: codeSchema,
    name: z.string().trim().min(1).max(100),
    objectCode: codeSchema,
    definition: flowDefinitionSchema,
  }),
  z.object({
    op: z.literal('flow.node.add'),
    flowCode: codeSchema,
    afterNodeId: idSchema,
    node: z.record(z.unknown()),
  }),
  z.object({
    op: z.literal('flow.node.update'),
    flowCode: codeSchema,
    nodeId: idSchema,
    patch: patchSchema,
  }),
  z.object({
    op: z.literal('flow.node.remove'),
    flowCode: codeSchema,
    nodeId: idSchema,
  }),
  z.object({
    op: z.literal('flow.branch.set'),
    flowCode: codeSchema,
    gatewayId: idSchema.optional(),
    afterNodeId: idSchema.optional(),
    branches: z.array(branchSchema).min(1),
  }),
  z.object({
    op: z.literal('flow.settings.update'),
    flowCode: codeSchema,
    patch: patchSchema,
  }),
  z.object({
    op: z.literal('flow.archive'),
    code: codeSchema,
  }),
  z.object({
    op: z.literal('automation.upsert'),
    code: codeSchema,
    name: z.string().trim().min(1).max(100),
    triggerType: z.string().min(1).max(64),
    triggerConfig: z.record(z.unknown()),
    conditionAst: z.record(z.unknown()).optional(),
    actions: z.array(automationActionSchema).min(1),
    enabled: z.boolean(),
  }),
  z.object({
    op: z.literal('automation.toggle'),
    code: codeSchema,
    enabled: z.boolean(),
  }),
  z.object({ op: z.literal('automation.remove'), code: codeSchema }),
  z.object({
    op: z.literal('dashboard.upsert'),
    code: codeSchema,
    name: z.string().trim().min(1).max(100),
    isScreen: z.boolean().optional(),
    roleCodes: z.array(codeSchema).optional(),
    layout: z.record(z.unknown()),
  }),
  z.object({
    op: z.literal('dashboard.remove'),
    code: codeSchema,
  }),
  z.object({
    op: z.literal('system.settings.update'),
    category: z.literal('backup'),
    key: z.literal('config'),
    value: z.record(z.unknown()).nullable(),
  }),
  z.object({
    op: z.literal('plugin.enable'),
    code: codeSchema,
    name: z.string().trim().min(1).max(200),
    version: z.string().trim().min(1).max(50),
    settings: z.record(z.unknown()).optional(),
  }),
  z.object({
    op: z.literal('plugin.disable'),
    code: codeSchema,
  }),
  z.object({
    op: z.literal('plugin.settings.update'),
    code: codeSchema,
    settings: z.record(z.unknown()),
  }),
  z.object({
    op: z.literal('template.install'),
    templateCode: codeSchema,
    params: z.record(z.unknown()),
  }),
  z.object({
    op: z.literal('mcp.server.upsert'),
    code: codeSchema,
    name: z.string().trim().min(1).max(100),
    url: z
      .string()
      .trim()
      .url()
      .max(500)
      .refine((value) => /^https?:\/\//i.test(value), '仅支持 http/https 地址'),
    transport: z.literal('streamable_http').optional(),
    authType: z.enum(['none', 'bearer', 'header']).optional(),
    /** 仅写入时传入；落库前由服务端 AES-256-GCM 加密为 authTokenEnc，列表与快照不回显。 */
    authToken: z.string().min(1).max(2000).optional(),
    /** 仅服务端内部落库与回滚使用；外部提交会被服务端校验拒绝。 */
    authTokenEnc: z.string().min(1).max(4000).optional(),
    authHeaderName: z.string().trim().min(1).max(100).optional(),
    enabled: z.boolean().optional(),
    timeoutMs: z.number().int().min(1000).max(60000).optional(),
    toolPrefix: z.string().trim().max(64).optional(),
  }),
  z.object({
    op: z.literal('mcp.server.remove'),
    code: codeSchema,
  }),
  z.object({
    op: z.literal('public_form.upsert'),
    code: codeSchema,
    name: z.string().trim().min(1).max(100),
    objectCode: codeSchema,
    fields: z.array(z.string().min(1).max(64)).min(1).max(200),
    enabled: z.boolean().optional(),
    description: z.string().max(1000).optional(),
    expiresAt: z.string().trim().min(1).max(64).nullable().optional(),
    maxSubmissions: z.number().int().min(1).max(1_000_000).nullable().optional(),
    rateLimitPerMinute: z.number().int().min(1).max(1000).optional(),
    submitMessage: z.string().max(500).optional(),
    submitFlow: z.boolean().optional(),
    /** 仅写入时传入明文密码，落库前由服务端 argon2id 哈希为 passwordHash。 */
    password: z.string().min(4).max(100).nullable().optional(),
    /** 仅服务端内部落库与回滚使用；外部提交会被服务端校验拒绝。 */
    passwordHash: z.string().min(1).max(500).nullable().optional(),
    shareKey: z.string().trim().min(16).max(64).optional(),
  }),
  z.object({
    op: z.literal('public_form.remove'),
    code: codeSchema,
  }),
  z
    .object({
      op: z.literal('notify.robot.upsert'),
      code: codeSchema,
      name: z.string().trim().min(1).max(100),
      channelType: z.enum(['wecom', 'dingtalk', 'webhook']),
      /** 仅写入时传入明文 Webhook 地址；落库前由服务端 AES-256-GCM 加密为 webhookUrlEnc。 */
      webhookUrl: z
        .string()
        .trim()
        .url()
        .max(1000)
        .refine((value) => /^https?:\/\//i.test(value), '仅支持 http/https 地址')
        .optional(),
      /** 仅服务端内部落库与回滚使用；外部提交会被服务端校验拒绝。 */
      webhookUrlEnc: z.string().min(1).max(4000).optional(),
      /** 钉钉加签密钥或自定义 Webhook 签名密钥；落库前加密为 secretEnc。 */
      secret: z.string().min(1).max(1000).optional(),
      secretEnc: z.string().min(1).max(4000).optional(),
      categories: z.array(z.enum(['todo', 'flow', 'record', 'guide', 'system'])).max(10).optional(),
      enabled: z.boolean().optional(),
      description: z.string().max(500).optional(),
    })
    .superRefine((op, ctx) => {
      if (!op.webhookUrl && !op.webhookUrlEnc) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['webhookUrl'],
          message: '必须提供 webhookUrl',
        });
      }
    }),
  z.object({
    op: z.literal('notify.robot.remove'),
    code: codeSchema,
  }),
] as const;

export const atomicOpSchema = z.union(atomicOpSchemas);
export type AtomicOp = z.infer<typeof atomicOpSchema>;

export const changesetDraftSchema = z.object({
  ops: z.array(atomicOpSchema).min(1).max(500),
  baseVersion: z.number().int().nonnegative().optional(),
  autoApply: z.boolean().optional(),
  comment: z.string().max(1000).optional(),
});

export type ChangesetDraft = z.infer<typeof changesetDraftSchema>;
