import { describe, expect, it } from 'vitest';
import { formSchemaSchema, resolveFormState, validateFieldValue, validateForm } from '../src';

const field = (code: string, type: string, extra: Record<string, unknown> = {}) => ({
  code,
  name: code,
  type,
  ...extra,
});

describe('form schema', () => {
  it('接受完整表单模式并补齐编号默认值', () => {
    const schema = formSchemaSchema.parse({
      titleTemplate: '{serial_no}',
      primaryField: 'title',
      serialRule: { prefix: 'BX', dateFormat: 'YYYYMMDD', seqDigits: 4, resetPolicy: 'daily' },
      fields: [
        field('title', 'text', { required: true, config: { maxLength: 30, pattern: '^[A-Z]' } }),
        field('amount', 'money', { config: { precision: 2, min: 0, max: 10000 } }),
        field('kind', 'select', { config: { options: [{ value: 'a', label: 'A' }] } }),
        field('tags', 'multi_select', { config: { options: [{ value: 'x', label: 'X' }] } }),
        field('day', 'date', { config: { defaultToday: true } }),
        field('at', 'datetime', { config: { defaultNow: true } }),
        field('ok', 'boolean', { config: { trueLabel: '是', falseLabel: '否' } }),
        field('owner', 'user', { config: { multiple: false } }),
        field('org', 'org', { config: { multiple: true, allowedTypes: ['workshop'] } }),
        field('position', 'position', { config: { multiple: false } }),
        field('relation', 'relation', {
          config: { targetObject: 'other', displayField: 'title' },
        }),
        field('lookup', 'lookup', { config: { relationField: 'relation', targetField: 'title' } }),
        field('formula', 'formula', {
          config: { expr: { type: 'literal', value: 'x' }, resultType: 'text', precision: 2 },
        }),
        field('rollup', 'rollup', {
          config: { subtableCode: 'lines', fieldCode: 'qty', agg: 'sum' },
        }),
        field('images', 'image', { config: { maxCount: 3 } }),
        field('files', 'file', { config: { maxCount: 2, maxSizeMb: 10, accept: ['pdf'] } }),
        field('signature', 'signature'),
        field('location', 'location', { config: { maxRadiusMeters: 500 } }),
        field('note', 'textarea', { config: { maxLength: 100 } }),
        field('percent', 'percent', { config: { precision: 1 } }),
      ],
      subtables: [
        {
          code: 'lines',
          name: '明细',
          fields: [field('qty', 'number'), field('price', 'money')],
          minRows: 0,
          maxRows: 10,
        },
      ],
      layout: {
        groups: [{ id: 'g1', title: '基本信息', columns: 2, items: ['title', 'amount'] }],
      },
      rules: [
        {
          id: 'r1',
          when: { field: 'kind', op: 'eq', value: 'a' },
          effects: [{ type: 'require', fields: ['note'] }],
        },
      ],
      stateMachine: {
        initial: 'draft',
        states: [
          { code: 'draft', label: '草稿' },
          { code: 'done', label: '完成' },
        ],
        transitions: [{ code: 'finish', label: '完成', from: ['draft'], to: 'done' }],
      },
      indexes: ['day'],
    });
    expect(schema.serialRule?.seqDigits).toBe(4);
    expect(schema.fields).toHaveLength(20);
  });

  it('拒绝重复字段、错误布局、错误规则与状态机引用', () => {
    const result = formSchemaSchema.safeParse({
      fields: [
        field('a', 'text'),
        field('a', 'text'),
        field('config', 'text', { config: { maxLength: 0 } }),
        field('pattern', 'text', { config: { pattern: '[' } }),
        field('num', 'number', { config: { precision: 11, min: 10, max: 1 } }),
        field('select', 'select', { config: { options: [] } }),
        field('select2', 'select', {
          config: {
            options: [
              { value: 'x', label: 'X' },
              { value: 'x', label: 'X2' },
            ],
          },
        }),
        field('rel', 'relation', { config: {} }),
        field('lookup', 'lookup', { config: {} }),
        field('formula', 'formula', { config: { resultType: 'bad' } }),
        field('rollup', 'rollup', { config: { agg: 'bad' } }),
        field('file', 'file', { config: { maxCount: 0, accept: 'pdf' } }),
        field('loc', 'location', { config: { maxRadiusMeters: 0 } }),
      ],
      subtables: [
        { code: 'a', name: '子表', fields: [field('x', 'text')] },
        {
          code: 'a',
          name: '子表2',
          fields: [field('x', 'text'), field('x', 'text')],
          minRows: 2,
          maxRows: 1,
        },
      ],
      layout: { groups: [{ id: 'g', title: 'G', items: ['missing'] }] },
      rules: [
        {
          id: 'r',
          when: { field: 'a', op: 'eq', value: 1 },
          effects: [
            { type: 'require', fields: ['missing'] },
            { type: 'set_value', field: 'formula', value: 1 },
          ],
        },
        {
          id: 'r',
          when: { field: 'a', op: 'eq', value: 1 },
          effects: [{ type: 'show', fields: ['a'] }],
        },
      ],
      stateMachine: {
        initial: 'missing',
        states: [
          { code: 'draft', label: '草稿' },
          { code: 'draft', label: '重复' },
        ],
        transitions: [{ code: 't', label: 'T', from: ['missing'], to: 'nothing' }],
      },
      indexes: ['missing'],
      primaryField: 'missing',
    });
    expect(result.success).toBe(false);
    if (!result.success) {
      const messages = result.error.issues.map((issue) => issue.message).join('\n');
      expect(messages).toContain('字段编码重复');
      expect(messages).toContain('不能大于 max');
      expect(messages).toContain('选项值重复');
      expect(messages).toContain('布局引用了不存在的字段');
      expect(messages).toContain('不能通过规则写入计算字段');
      expect(messages).toContain('初始状态不存在');
    }
  });
});

describe('form runtime', () => {
  const schema = formSchemaSchema.parse({
    fields: [
      field('kind', 'select', {
        config: {
          options: [
            { value: 'a', label: 'A' },
            { value: 'b', label: 'B' },
          ],
        },
      }),
      field('detail', 'text', { config: { maxLength: 5 } }),
      field('amount', 'money', { config: { precision: 2, min: 1 } }),
      field('total', 'formula', {
        config: {
          expr: {
            type: 'call',
            name: 'MUL',
            args: [
              { type: 'field', path: 'amount' },
              { type: 'literal', value: 2 },
            ],
          },
        },
      }),
      field('lines', 'text'),
    ],
    subtables: [
      {
        code: 'items',
        name: '明细',
        fields: [field('qty', 'number'), field('price', 'money')],
        minRows: 1,
        maxRows: 2,
      },
    ],
    rules: [
      {
        id: 'r1',
        when: { field: 'kind', op: 'eq', value: 'a' },
        effects: [
          { type: 'require', fields: ['detail'] },
          {
            type: 'set_value',
            field: 'detail',
            value: { formula: { type: 'literal', value: 'auto' } },
          },
        ],
      },
      {
        id: 'r2',
        when: { field: 'kind', op: 'eq', value: 'b' },
        effects: [
          { type: 'hide', fields: ['amount'] },
          { type: 'readonly', fields: ['detail'] },
          { type: 'editable', fields: ['detail'] },
        ],
      },
    ],
  });

  it('计算联动状态、公式与汇总', () => {
    const state = resolveFormState(
      schema,
      { kind: 'a', amount: '10' },
      {
        items: [
          { qty: '2', price: '3' },
          { qty: '4', price: '5' },
        ],
      },
    );
    expect(state.fields.detail?.required).toBe(true);
    expect(state.data.detail).toBe('auto');
    expect(state.data.total).toBe('20');
    expect(state.warnings).toEqual([]);
  });

  it('隐藏字段并执行公式/汇总失败告警', () => {
    const state = resolveFormState(schema, { kind: 'b', amount: 'x' }, { items: [] });
    expect(state.fields.amount?.visible).toBe(false);
    expect(state.fields.detail?.readonly).toBe(false);
    expect(state.warnings.some((warning) => warning.code === 'FORMULA_FAILED')).toBe(true);
  });

  it('校验必填、类型、长度、选项、子表与文件等字段', () => {
    const validation = validateForm(
      schema,
      { kind: 'bad', detail: '123456', amount: '0', total: 'not-used' },
      { items: [{ qty: 'x', price: '1' }] },
    );
    expect(validation.valid).toBe(false);
    const codes = validation.errors.map((error) => error.code);
    expect(codes).toContain('INVALID_OPTION');
    expect(codes).toContain('MAX_LENGTH');
    expect(codes).toContain('MIN_VALUE');
    expect(codes).toContain('INVALID_TYPE');
  });

  it('支持多种字段值与空值判断', () => {
    const valueSchema = formSchemaSchema.parse({
      fields: [
        field('text', 'text'),
        field('date', 'date'),
        field('datetime', 'datetime'),
        field('bool', 'boolean'),
        field('user', 'user'),
        field('users', 'user', { config: { multiple: true } }),
        field('image', 'image', { config: { maxCount: 1 } }),
        field('sig', 'signature'),
        field('loc', 'location'),
      ],
    });
    const validation = validateForm(valueSchema, {
      text: 1,
      date: '2026-02-30',
      datetime: 'not-date',
      bool: 'yes',
      user: 'bad',
      users: ['bad'],
      image: ['not-uuid'],
      sig: 'bad',
      loc: { lat: 100, lng: 0 },
    });
    expect(validation.errors.length).toBeGreaterThan(5);
  });
});

describe('form runtime additional branches', () => {
  const baseSchema = formSchemaSchema.parse({
    fields: [
      field('x', 'text'),
      field('kind', 'select', {
        config: { options: [{ value: 'show', label: 'Show' }] },
      }),
      field('hidden', 'text', { hidden: true }),
      field('required', 'text', { required: true }),
      field('amount', 'number', { config: { max: 10, precision: 1 } }),
      field('percent', 'percent'),
      field('when', 'date'),
      field('files', 'file', { config: { maxCount: 1 } }),
      field('location', 'location'),
    ],
    subtables: [
      {
        code: 'items',
        name: '明细',
        fields: [field('qty', 'number'), field('price', 'money')],
        minRows: 1,
        maxRows: 1,
      },
    ],
    rules: [
      {
        id: 'show',
        when: { field: 'kind', op: 'eq', value: 'show' },
        effects: [
          { type: 'show', fields: ['hidden'] },
          { type: 'optional', fields: ['required'] },
        ],
      },
    ],
  });

  it('处理条件求值失败、隐藏字段与可选效果', () => {
    const broken = {
      ...baseSchema,
      rules: [{ id: 'bad', when: { field: 'x', op: 'bad' }, effects: [] }],
    } as unknown as typeof baseSchema;
    const warned = resolveFormState(broken, { x: 'a' });
    expect(warned.warnings[0]?.code).toBe('RULE_CONDITION_FAILED');

    const state = resolveFormState(baseSchema, { kind: 'show', required: '' });
    expect(state.fields.hidden?.visible).toBe(true);
    expect(state.fields.required?.required).toBe(false);
  });

  it('命中必填、子表 min/max、百分比和最大值校验', () => {
    const empty = validateForm(baseSchema, { required: '' }, { items: [] });
    expect(empty.errors.some((error) => error.code === 'REQUIRED')).toBe(true);
    expect(empty.errors.some((error) => error.code === 'SUBTABLE_MIN_ROWS')).toBe(true);

    const tooMany = validateForm(
      baseSchema,
      { required: 'ok', percent: '101', amount: '11' },
      {
        items: [
          { qty: 1, price: 1 },
          { qty: 2, price: 2 },
        ],
      },
    );
    expect(tooMany.errors.some((error) => error.code === 'SUBTABLE_MAX_ROWS')).toBe(true);
    expect(tooMany.errors.some((error) => error.code === 'INVALID_VALUE')).toBe(true);
    expect(tooMany.errors.some((error) => error.code === 'MAX_VALUE')).toBe(true);
  });

  it('覆盖文件、日期、定位与直接字段校验分支', () => {
    const direct = {
      code: 'pattern',
      name: 'pattern',
      type: 'text',
      config: { pattern: '[', maxLength: 1 },
    } as never;
    const errors: Array<{ code: string }> = [];
    validateFieldValue(direct, 'too-long', errors as never);
    expect(errors.some((error) => error.code === 'MAX_LENGTH')).toBe(true);

    const invalid = validateForm(
      baseSchema,
      {
        required: 'ok',
        when: '2026-02-30',
        files: ['not-a-uuid'],
        location: { lat: 95, lng: 0 },
      },
      { items: [{ qty: 1, price: 1 }] },
    );
    expect(invalid.errors.some((error) => error.code === 'INVALID_VALUE')).toBe(true);
    expect(invalid.errors.some((error) => error.code === 'INVALID_TYPE')).toBe(true);

    const validLocation = validateForm(
      baseSchema,
      {
        required: 'ok',
        when: '2026-02-28',
        location: { lat: 22.5, lng: 114.1 },
      },
      { items: [{ qty: 1, price: 1 }] },
    );
    expect(validLocation.valid).toBe(true);
  });

  it('覆盖公式、汇总与 set_value 异常分支', () => {
    const schema = formSchemaSchema.parse({
      fields: [
        field('x', 'text'),
        field('amount', 'number'),
        field('formula', 'formula', {
          config: { expr: { type: 'call', name: 'NOPE', args: [] } },
        }),
        field('sum', 'rollup', {
          config: { subtableCode: 'items', fieldCode: 'qty', agg: 'sum' },
        }),
        field('avg', 'rollup', {
          config: { subtableCode: 'items', fieldCode: 'qty', agg: 'avg' },
        }),
        field('min', 'rollup', {
          config: { subtableCode: 'items', fieldCode: 'qty', agg: 'min' },
        }),
        field('max', 'rollup', {
          config: { subtableCode: 'items', fieldCode: 'qty', agg: 'max' },
        }),
        field('count', 'rollup', {
          config: { subtableCode: 'items', fieldCode: 'qty', agg: 'count' },
        }),
      ],
      rules: [
        {
          id: 'set-bad',
          when: { field: 'x', op: 'eq', value: 'go' },
          effects: [
            {
              type: 'set_value',
              field: 'x',
              value: { formula: { type: 'call', name: 'NOPE', args: [] } },
            },
          ],
        },
      ],
    });
    const state = resolveFormState(schema, { x: 'go' }, { items: [{ qty: '1' }, { qty: '3' }] });
    expect(state.warnings.some((warning) => warning.code === 'FORMULA_FAILED')).toBe(true);
    expect(state.data.sum).toBe('4');
    expect(state.data.avg).toBe('2');
    expect(state.data.min).toBe('1');
    expect(state.data.max).toBe('3');
    expect(state.data.count).toBe(2);

    const empty = resolveFormState(schema, {}, { items: [] });
    expect(empty.warnings.some((warning) => warning.code === 'ROLLUP_FAILED')).toBe(false);
    expect(empty.data.sum).toBe('0');
  });

  it('覆盖规则目标不存在、只读写入与最大迭代告警', () => {
    const base = formSchemaSchema.parse({ fields: [field('x', 'text')] });
    const withMissing = {
      ...base,
      rules: [
        {
          id: 'missing',
          when: { field: 'x', op: 'eq', value: 'a' },
          effects: [
            { type: 'set_value', field: 'missing', value: 1 },
            { type: 'show', fields: ['missing'] },
          ],
        },
      ],
    } as unknown as typeof base;
    const missing = resolveFormState(withMissing, { x: 'a' });
    expect(missing.warnings.some((warning) => warning.code === 'RULE_TARGET_NOT_FOUND')).toBe(true);

    const withComputed = {
      ...base,
      fields: [
        ...base.fields,
        field('formula', 'formula', { config: { expr: { type: 'literal', value: 1 } } }),
      ],
      rules: [
        {
          id: 'computed',
          when: { field: 'x', op: 'eq', value: 'a' },
          effects: [{ type: 'set_value', field: 'formula', value: 2 }],
        },
      ],
    } as unknown as typeof base;
    const computed = resolveFormState(withComputed, { x: 'a' });
    expect(computed.warnings.some((warning) => warning.code === 'RULE_SET_COMPUTED_FIELD')).toBe(
      true,
    );

    const oscillating = formSchemaSchema.parse({
      fields: [field('x', 'text')],
      rules: [
        {
          id: 'to-a',
          when: { field: 'x', op: 'neq', value: 'a' },
          effects: [{ type: 'set_value', field: 'x', value: 'a' }],
        },
        {
          id: 'to-b',
          when: { field: 'x', op: 'eq', value: 'a' },
          effects: [{ type: 'set_value', field: 'x', value: 'b' }],
        },
      ],
    });
    const maxed = resolveFormState(oscillating, {});
    expect(maxed.warnings.some((warning) => warning.code === 'RULE_MAX_ITERATIONS')).toBe(true);
  });
});
