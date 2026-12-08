import { z } from 'zod';
import type { ConditionNode } from '@atlas/expr';

export const FIELD_TYPES = [
  'text',
  'textarea',
  'number',
  'money',
  'percent',
  'date',
  'datetime',
  'select',
  'multi_select',
  'boolean',
  'user',
  'org',
  'position',
  'relation',
  'lookup',
  'formula',
  'rollup',
  'image',
  'file',
  'signature',
  'location',
] as const;

export type FieldType = (typeof FIELD_TYPES)[number];

export type ComputedFieldType = 'lookup' | 'formula' | 'rollup';

export const COMPUTED_FIELD_TYPES: readonly ComputedFieldType[] = ['lookup', 'formula', 'rollup'];

export const FIELD_CODE_PATTERN = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;
export const CODE_PATTERN = /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/;

const fieldCodeSchema = z
  .string()
  .trim()
  .regex(FIELD_CODE_PATTERN, '字段编码必须以字母开头，只能包含字母、数字、下划线');
const codeSchema = z
  .string()
  .trim()
  .regex(CODE_PATTERN, '编码必须以字母开头，只能包含字母、数字、点、短横线和下划线');
const idSchema = z.string().trim().min(1).max(128);

const optionSchema = z.object({
  value: z.string().min(1).max(128),
  label: z.string().min(1).max(128),
  color: z.string().max(32).optional(),
});

export const conditionSchema = z.custom<ConditionNode>(
  (value) =>
    typeof value === 'object' &&
    value !== null &&
    ((typeof (value as { field?: unknown }).field === 'string' &&
      typeof (value as { op?: unknown }).op === 'string') ||
      (value as { logic?: unknown }).logic === 'and' ||
      (value as { logic?: unknown }).logic === 'or'),
  '条件必须是条件 AST 对象',
);

export const fieldDefinitionSchema = z
  .object({
    code: fieldCodeSchema,
    name: z.string().trim().min(1, '字段名称不能为空').max(100),
    type: z.enum(FIELD_TYPES),
    required: z.boolean().optional(),
    unique: z.boolean().optional(),
    defaultValue: z.unknown().optional(),
    placeholder: z.string().max(200).optional(),
    helpText: z.string().max(500).optional(),
    hidden: z.boolean().optional(),
    config: z.record(z.unknown()).optional(),
  })
  .superRefine((field, ctx) => {
    validateFieldConfig(field.code, field.type, field.config ?? {}, ctx);
  });

export type FieldDefinition = z.infer<typeof fieldDefinitionSchema>;

export const serialRuleSchema = z.object({
  prefix: z.string().trim().max(20).default(''),
  dateFormat: z.enum(['NONE', 'YYYY', 'YYYYMM', 'YYYYMMDD']).default('NONE'),
  seqDigits: z.number().int().min(1).max(10).default(4),
  resetPolicy: z.enum(['never', 'yearly', 'monthly', 'daily']).default('never'),
  separator: z.string().max(4).default('-'),
});

export type SerialRule = z.infer<typeof serialRuleSchema>;

export const layoutGroupSchema = z.object({
  id: idSchema,
  title: z.string().trim().min(1).max(100),
  columns: z.union([z.literal(1), z.literal(2), z.literal(3)]).default(2),
  collapsible: z.boolean().optional(),
  items: z.array(fieldCodeSchema).min(1),
});

export type LayoutGroup = z.infer<typeof layoutGroupSchema>;

export const layoutSchema = z.object({
  groups: z.array(layoutGroupSchema).min(1),
});

export type FormLayout = z.infer<typeof layoutSchema>;

export const subtableDefinitionSchema = z.object({
  code: fieldCodeSchema,
  name: z.string().trim().min(1).max(100),
  fields: z.array(fieldDefinitionSchema).min(1),
  minRows: z.number().int().min(0).max(10000).optional(),
  maxRows: z.number().int().min(0).max(10000).optional(),
});

export type SubtableDefinition = z.infer<typeof subtableDefinitionSchema>;

const effectFieldsSchema = z.array(fieldCodeSchema).min(1);
export const ruleEffectSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.enum(['show', 'hide', 'require', 'optional', 'readonly', 'editable']),
    fields: effectFieldsSchema,
  }),
  z.object({ type: z.literal('set_value'), field: fieldCodeSchema, value: z.unknown() }),
]);

export type RuleEffect = z.infer<typeof ruleEffectSchema>;

export const formRuleSchema = z.object({
  id: idSchema,
  name: z.string().trim().max(100).optional(),
  when: conditionSchema,
  effects: z.array(ruleEffectSchema).min(1),
});

export type FormRule = z.infer<typeof formRuleSchema>;

export const stateDefinitionSchema = z.object({
  code: z.string().trim().min(1).max(64),
  label: z.string().trim().min(1).max(100),
  color: z.string().max(32).optional(),
});

export const stateTransitionSchema = z.object({
  code: z.string().trim().min(1).max(64),
  label: z.string().trim().min(1).max(100),
  from: z.array(z.string().trim().min(1).max(64)).min(1),
  to: z.string().trim().min(1).max(64),
  allowedRoles: z.array(codeSchema).optional(),
  when: conditionSchema.optional(),
});

export const stateMachineSchema = z.object({
  initial: z.string().trim().min(1).max(64),
  states: z.array(stateDefinitionSchema).min(1),
  transitions: z.array(stateTransitionSchema),
});

export type StateMachine = z.infer<typeof stateMachineSchema>;

export const formSchemaSchema = z
  .object({
    titleTemplate: z.string().max(500).optional(),
    primaryField: fieldCodeSchema.optional(),
    serialRule: serialRuleSchema.optional(),
    fields: z.array(fieldDefinitionSchema).min(1),
    subtables: z.array(subtableDefinitionSchema).optional(),
    layout: layoutSchema.optional(),
    rules: z.array(formRuleSchema).optional(),
    stateMachine: stateMachineSchema.optional(),
    printTemplates: z.array(z.record(z.unknown())).optional(),
    indexes: z.array(fieldCodeSchema).optional(),
  })
  .superRefine((schema, ctx) => {
    validateFormSchemaSemantics(schema, ctx);
  });

export type FormSchema = z.infer<typeof formSchemaSchema>;

interface FormSchemaShape {
  fields: FieldDefinition[];
  subtables?: SubtableDefinition[];
  layout?: FormLayout;
  rules?: FormRule[];
  stateMachine?: StateMachine;
  primaryField?: string;
  indexes?: string[];
}

export interface FormData {
  [fieldCode: string]: unknown;
}

export type SubtableData = Record<string, Array<Record<string, unknown>>>;

export interface FormState {
  visible: boolean;
  required: boolean;
  readonly: boolean;
  value?: unknown;
}

export interface FormWarning {
  code:
    | 'RULE_CONDITION_FAILED'
    | 'RULE_MAX_ITERATIONS'
    | 'RULE_TARGET_NOT_FOUND'
    | 'RULE_SET_COMPUTED_FIELD'
    | 'FORMULA_FAILED'
    | 'ROLLUP_FAILED';
  message: string;
  ruleId?: string;
  field?: string;
}

export interface FormError {
  code:
    | 'REQUIRED'
    | 'INVALID_TYPE'
    | 'INVALID_VALUE'
    | 'INVALID_FORMAT'
    | 'MAX_LENGTH'
    | 'MIN_VALUE'
    | 'MAX_VALUE'
    | 'INVALID_OPTION'
    | 'MAX_COUNT'
    | 'SUBTABLE_MIN_ROWS'
    | 'SUBTABLE_MAX_ROWS';
  field: string;
  message: string;
  subtable?: string;
  rowIndex?: number;
}

export interface FormStateResult {
  data: FormData;
  subtables: SubtableData;
  fields: Record<string, FormState>;
  warnings: FormWarning[];
}

export interface FormValidationResult extends FormStateResult {
  valid: boolean;
  errors: FormError[];
}

function validateFieldConfig(
  fieldCode: string,
  type: FieldType,
  config: Record<string, unknown>,
  ctx: z.RefinementCtx,
): void {
  const issue = (key: string, message: string): void => {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['config', key],
      message: `${fieldCode}: ${message}`,
    });
  };
  const positiveInt = (key: string): void => {
    const value = config[key];
    if (value !== undefined && (!Number.isInteger(value) || (value as number) <= 0)) {
      issue(key, '必须是正整数');
    }
  };
  const nonNegativeInt = (key: string): void => {
    const value = config[key];
    if (value !== undefined && (!Number.isInteger(value) || (value as number) < 0)) {
      issue(key, '必须是非负整数');
    }
  };
  const finiteNumber = (key: string): void => {
    const value = config[key];
    if (value !== undefined && (typeof value !== 'number' || !Number.isFinite(value))) {
      issue(key, '必须是有限数值');
    }
  };
  const booleanValue = (key: string): void => {
    const value = config[key];
    if (value !== undefined && typeof value !== 'boolean') {
      issue(key, '必须是布尔值');
    }
  };

  if (type === 'text' || type === 'textarea') {
    positiveInt('maxLength');
    if (typeof config.pattern === 'string') {
      try {
        new RegExp(config.pattern);
      } catch {
        issue('pattern', '正则表达式不合法');
      }
    } else if (config.pattern !== undefined) {
      issue('pattern', '必须是字符串');
    }
  }
  if (type === 'number' || type === 'money' || type === 'percent') {
    nonNegativeInt('precision');
    if (typeof config.precision === 'number' && config.precision > 10) {
      issue('precision', '不能超过 10 位');
    }
    finiteNumber('min');
    finiteNumber('max');
    if (
      typeof config.min === 'number' &&
      typeof config.max === 'number' &&
      config.min > config.max
    ) {
      issue('min', '不能大于 max');
    }
  }
  if (type === 'select' || type === 'multi_select') {
    const options = config.options;
    if (!Array.isArray(options) || options.length === 0) {
      issue('options', '单选/多选必须提供至少一个选项');
    } else {
      const values = new Set<string>();
      for (const option of options) {
        const parsed = optionSchema.safeParse(option);
        if (!parsed.success) {
          issue('options', '选项格式不合法');
          break;
        }
        if (values.has(parsed.data.value)) {
          issue('options', `选项值重复：${parsed.data.value}`);
          break;
        }
        values.add(parsed.data.value);
      }
    }
  }
  if (type === 'date') booleanValue('defaultToday');
  if (type === 'datetime') booleanValue('defaultNow');
  if (type === 'boolean') {
    if (config.trueLabel !== undefined && typeof config.trueLabel !== 'string') {
      issue('trueLabel', '必须是字符串');
    }
    if (config.falseLabel !== undefined && typeof config.falseLabel !== 'string') {
      issue('falseLabel', '必须是字符串');
    }
  }
  if (type === 'user' || type === 'org' || type === 'position' || type === 'relation') {
    booleanValue('multiple');
  }
  if (type === 'org') {
    if (config.allowedTypes !== undefined) {
      if (
        !Array.isArray(config.allowedTypes) ||
        config.allowedTypes.some((item) => typeof item !== 'string')
      ) {
        issue('allowedTypes', '必须是字符串数组');
      }
    }
  }
  if (type === 'relation') {
    if (typeof config.targetObject !== 'string' || !config.targetObject) {
      issue('targetObject', '关联字段必须指定目标对象');
    }
    if (config.displayField !== undefined && typeof config.displayField !== 'string') {
      issue('displayField', '必须是字符串');
    }
  }
  if (type === 'lookup') {
    if (typeof config.relationField !== 'string' || !config.relationField) {
      issue('relationField', '查找字段必须指定关联字段');
    }
    if (typeof config.targetField !== 'string' || !config.targetField) {
      issue('targetField', '查找字段必须指定目标字段');
    }
  }
  if (type === 'formula') {
    if (
      config.expr === undefined ||
      (typeof config.expr !== 'string' && typeof config.expr !== 'object')
    ) {
      issue('expr', '公式字段必须提供字符串或 AST 表达式');
    }
    if (
      config.resultType !== undefined &&
      !['text', 'number', 'money', 'percent', 'boolean', 'date', 'datetime'].includes(
        String(config.resultType),
      )
    ) {
      issue('resultType', '结果类型不合法');
    }
    nonNegativeInt('precision');
  }
  if (type === 'rollup') {
    if (typeof config.subtableCode !== 'string' || !config.subtableCode) {
      issue('subtableCode', '汇总字段必须指定子表');
    }
    if (typeof config.fieldCode !== 'string' || !config.fieldCode) {
      issue('fieldCode', '汇总字段必须指定子表字段');
    }
    if (!['sum', 'avg', 'min', 'max', 'count'].includes(String(config.agg))) {
      issue('agg', '汇总方式必须是 sum/avg/min/max/count');
    }
  }
  if (type === 'image' || type === 'file') {
    positiveInt('maxCount');
    if (type === 'file') {
      positiveInt('maxSizeMb');
      if (
        config.accept !== undefined &&
        (!Array.isArray(config.accept) || config.accept.some((item) => typeof item !== 'string'))
      ) {
        issue('accept', '必须是字符串数组');
      }
    }
  }
  if (type === 'location') {
    positiveInt('maxRadiusMeters');
  }
}

function validateFormSchemaSemantics(schema: FormSchemaShape, ctx: z.RefinementCtx): void {
  const mainCodes = new Set<string>();
  for (const field of schema.fields) {
    if (mainCodes.has(field.code)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['fields'],
        message: `主表字段编码重复：${field.code}`,
      });
    }
    mainCodes.add(field.code);
  }

  const subtableCodes = new Set<string>();
  for (const [index, subtable] of (schema.subtables ?? []).entries()) {
    if (subtableCodes.has(subtable.code)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['subtables', index, 'code'],
        message: `子表编码重复：${subtable.code}`,
      });
    }
    subtableCodes.add(subtable.code);
    if (mainCodes.has(subtable.code)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['subtables', index, 'code'],
        message: `子表编码不能与主表字段同名：${subtable.code}`,
      });
    }
    const fieldCodes = new Set<string>();
    for (const field of subtable.fields) {
      if (fieldCodes.has(field.code)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['subtables', index, 'fields'],
          message: `子表字段编码重复：${field.code}`,
        });
      }
      fieldCodes.add(field.code);
    }
    if (
      subtable.minRows !== undefined &&
      subtable.maxRows !== undefined &&
      subtable.minRows > subtable.maxRows
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['subtables', index, 'minRows'],
        message: 'minRows 不能大于 maxRows',
      });
    }
  }

  if (schema.primaryField && !mainCodes.has(schema.primaryField)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ['primaryField'],
      message: `主字段不存在：${schema.primaryField}`,
    });
  }

  if (schema.indexes) {
    for (const [index, code] of schema.indexes.entries()) {
      if (!mainCodes.has(code)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['indexes', index],
          message: `索引字段不存在：${code}`,
        });
      }
    }
  }

  if (schema.layout) {
    const groupIds = new Set<string>();
    for (const [index, group] of schema.layout.groups.entries()) {
      if (groupIds.has(group.id)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['layout', 'groups', index, 'id'],
          message: `布局分组 ID 重复：${group.id}`,
        });
      }
      groupIds.add(group.id);
      for (const item of group.items) {
        if (!mainCodes.has(item)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['layout', 'groups', index, 'items'],
            message: `布局引用了不存在的字段：${item}`,
          });
        }
      }
    }
  }

  const computedCodes = new Set(
    schema.fields
      .filter((field) => COMPUTED_FIELD_TYPES.includes(field.type as ComputedFieldType))
      .map((field) => field.code),
  );
  const ruleIds = new Set<string>();
  for (const [index, rule] of (schema.rules ?? []).entries()) {
    if (ruleIds.has(rule.id)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['rules', index, 'id'],
        message: `规则 ID 重复：${rule.id}`,
      });
    }
    ruleIds.add(rule.id);
    for (const [effectIndex, effect] of rule.effects.entries()) {
      const fields = effect.type === 'set_value' ? [effect.field] : effect.fields;
      for (const code of fields) {
        if (!mainCodes.has(code)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['rules', index, 'effects', effectIndex],
            message: `规则引用了不存在的字段：${code}`,
          });
        }
        if (effect.type === 'set_value' && computedCodes.has(code)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['rules', index, 'effects', effectIndex, 'field'],
            message: `不能通过规则写入计算字段：${code}`,
          });
        }
      }
    }
  }

  if (schema.stateMachine) {
    const stateCodes = new Set(schema.stateMachine.states.map((state) => state.code));
    if (stateCodes.size !== schema.stateMachine.states.length) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['stateMachine', 'states'],
        message: '状态编码不能重复',
      });
    }
    if (!stateCodes.has(schema.stateMachine.initial)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['stateMachine', 'initial'],
        message: `初始状态不存在：${schema.stateMachine.initial}`,
      });
    }
    const transitionCodes = new Set<string>();
    for (const [index, transition] of schema.stateMachine.transitions.entries()) {
      if (transitionCodes.has(transition.code)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['stateMachine', 'transitions', index, 'code'],
          message: `状态迁移编码重复：${transition.code}`,
        });
      }
      transitionCodes.add(transition.code);
      for (const from of transition.from) {
        if (!stateCodes.has(from)) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ['stateMachine', 'transitions', index, 'from'],
            message: `状态迁移引用了不存在的来源状态：${from}`,
          });
        }
      }
      if (!stateCodes.has(transition.to)) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['stateMachine', 'transitions', index, 'to'],
          message: `状态迁移引用了不存在的目标状态：${transition.to}`,
        });
      }
    }
  }
}
