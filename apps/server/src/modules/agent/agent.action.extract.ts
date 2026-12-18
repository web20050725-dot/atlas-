import type { FieldDefinition, FormSchema } from '@atlas/form-core';

export interface WorkOrderHit {
  id: string;
  title: string;
  data: Record<string, unknown>;
}

export interface BuildActionInput {
  objectCode: string;
  objectName: string;
  schema: FormSchema;
  text: string;
  userId: string;
  orgId?: string | null;
  now?: Date;
  workOrder?: WorkOrderHit | null;
}

export interface BuiltAction {
  data: Record<string, unknown>;
  subtables: Record<string, Array<Record<string, unknown>>>;
  missingFields: string[];
  summary: Array<{ label: string; value: string }>;
}

const CN_DIGITS: Record<string, number> = {
  零: 0,
  一: 1,
  二: 2,
  两: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
};
const CN_UNITS: Record<string, number> = { 十: 10, 百: 100, 千: 1000, 万: 10000 };

export function todayInCst(now = new Date()): string {
  return new Date(now.getTime() + 8 * 60 * 60 * 1000).toISOString().slice(0, 10);
}

export function parseNumberText(raw: string | undefined | null): number | undefined {
  if (!raw) return undefined;
  const normalized = raw.replace(/,/g, '').trim();
  const direct = Number(normalized);
  if (Number.isFinite(direct)) return direct;

  let total = 0;
  let section = 0;
  let number = 0;
  for (const char of normalized) {
    if (CN_DIGITS[char] !== undefined) {
      number = CN_DIGITS[char] ?? 0;
      continue;
    }
    const unit = CN_UNITS[char];
    if (!unit) continue;
    if (unit === 10000) {
      total += (section + number) * unit;
      section = 0;
      number = 0;
    } else {
      section += (number || 1) * unit;
      number = 0;
    }
  }
  const result = total + section + number;
  return result > 0 ? result : undefined;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function numberAfter(text: string, words: string[]): number | undefined {
  for (const word of words) {
    const pattern = new RegExp(
      `${escapeRegExp(word)}\\s*(?:为|是|:|：)?\\s*(-?\\d[\\d,]*(?:\\.\\d+)?)`,
    );
    const match = pattern.exec(text);
    const value = parseNumberText(match?.[1]);
    if (value !== undefined) return value;
  }
  return undefined;
}

function shiftDate(date: string, days: number): string {
  const [year, month, day] = date.split('-').map(Number);
  return new Date(Date.UTC(year ?? 1970, (month ?? 1) - 1, (day ?? 1) + days))
    .toISOString()
    .slice(0, 10);
}

export function extractDate(text: string, now = new Date()): string | undefined {
  const today = todayInCst(now);
  if (text.includes('前天')) return shiftDate(today, -2);
  if (text.includes('昨天')) return shiftDate(today, -1);
  if (text.includes('今天') || text.includes('今日') || text.includes('本日')) return today;
  const explicit = /(\d{4})[-/年](\d{1,2})[-/月](\d{1,2})日?/.exec(text);
  if (explicit) {
    const month = String(Number(explicit[2])).padStart(2, '0');
    const day = String(Number(explicit[3])).padStart(2, '0');
    return `${explicit[1]}-${month}-${day}`;
  }
  const short = /(?:^|[^\d])(\d{1,2})月(\d{1,2})日?/.exec(text);
  if (short) {
    const year = today.slice(0, 4);
    return `${year}-${String(Number(short[1])).padStart(2, '0')}-${String(Number(short[2])).padStart(2, '0')}`;
  }
  return undefined;
}

export function extractLine(text: string): string | undefined {
  const match = /([A-Za-z0-9一二三四五六七八九十]+)\s*(?:号)?线/.exec(text);
  if (match?.[1]) return `${match[1]}线`;
  const named = /(?:产线|线体)\s*[:：]?\s*([^\s，,。；;]+)/.exec(text);
  const value = named?.[1];
  // 避免把“各产线合格率并画柱状图”之类问数短语误当成产线名称过滤条件。
  if (!value || /合格率|不良率|合格|不良|产量|统计|图表|柱状图|条形图|折线图|饼图|趋势图/.test(value)) {
    return undefined;
  }
  return value;
}

export function extractWorkOrderKeyword(text: string): string | undefined {
  const marked = /(?:工单|单号|编号)\s*[:：#]?\s*([A-Za-z0-9][A-Za-z0-9_-]{1,31})/.exec(text);
  if (marked?.[1]) return marked[1];
  const candidates = text.match(/[A-Za-z0-9][A-Za-z0-9_-]{3,31}/g) ?? [];
  return candidates.find((item) => /\d/.test(item) && !/^\d{4}-\d{2}-\d{2}$/.test(item));
}

export function extractExpenseAmount(text: string): number | undefined {
  const mark =
    /(?:金额|合计|共|花费|花了|费用|报销)\s*(?:为|是|:|：)?\s*(\d[\d,]*(?:\.\d+)?)\s*(?:元|块)?/.exec(
      text,
    );
  if (mark?.[1]) return parseNumberText(mark[1]);
  const currency = /(\d[\d,]*(?:\.\d+)?)\s*(?:元|块钱|块)/.exec(text);
  return parseNumberText(currency?.[1]);
}

export function extractLeaveDays(text: string): number | undefined {
  const marked = /(?:请假|休假|休)\s*(\d+(?:\.\d+)?)\s*(?:天|日)/.exec(text);
  if (marked?.[1]) return Number(marked[1]);
  const cn = /(?:请假|休假|休)\s*([零一二两三四五六七八九十]+)\s*(?:天|日)/.exec(text);
  return parseNumberText(cn?.[1]);
}

function fieldByCode(schema: FormSchema, codes: string[]): FieldDefinition | undefined {
  return schema.fields.find((field) => codes.includes(field.code));
}

function setIfPresent(
  data: Record<string, unknown>,
  field: FieldDefinition | undefined,
  value: unknown,
) {
  if (field && value !== undefined && value !== null && value !== '') data[field.code] = value;
}

function optionValue(field: FieldDefinition | undefined, keywords: string[]): string | undefined {
  const options =
    (field?.config?.options as Array<{ value?: unknown; label?: unknown }> | undefined) ?? [];
  for (const option of options) {
    const value = typeof option.value === 'string' ? option.value : undefined;
    const label = typeof option.label === 'string' ? option.label : '';
    if (value && keywords.some((keyword) => label.includes(keyword) || value.includes(keyword))) {
      return value;
    }
  }
  return undefined;
}

function firstOption(field: FieldDefinition | undefined): string | undefined {
  const options = (field?.config?.options as Array<{ value?: unknown }> | undefined) ?? [];
  const first = options[0]?.value;
  return typeof first === 'string' ? first : undefined;
}

function textAfter(text: string, words: string[]): string | undefined {
  for (const word of words) {
    const index = text.indexOf(word);
    if (index >= 0) {
      const value = text
        .slice(index + word.length)
        .replace(/^[是为:：\s]+/, '')
        .trim();
      if (value) return value;
    }
  }
  return undefined;
}

function defaultShift(text: string): string {
  if (/夜班|晚班/.test(text)) return 'night';
  return 'day';
}

function leaveType(field: FieldDefinition | undefined, text: string): string | undefined {
  const keywords = ['年假', '病假', '事假', '调休', '婚假', '产假', '丧假', '其他'].filter((item) =>
    text.includes(item),
  );
  return optionValue(field, keywords.length > 0 ? keywords : ['年假', '病假', '事假', '其他']);
}

function defectReasons(field: FieldDefinition | undefined, text: string): string[] {
  if (!field) return [];
  const options =
    (field.config?.options as Array<{ value?: unknown; label?: unknown }> | undefined) ?? [];
  const mapping: Array<{ words: string[]; target: string }> = [
    { words: ['材料', '来料', '原料'], target: 'material' },
    { words: ['工艺', '划伤', '尺寸', '加工'], target: 'process' },
    { words: ['设备', '停机', '故障'], target: 'equipment' },
    { words: ['人', '操作', '员工'], target: 'human' },
    { words: ['其他', '其它'], target: 'other' },
  ];
  const values: string[] = [];
  for (const item of mapping) {
    if (!item.words.some((word) => text.includes(word))) continue;
    const option = options.find((candidate) => candidate.value === item.target);
    if (option && typeof option.value === 'string') values.push(option.value);
  }
  if (values.length === 0) {
    const fallback = options.find((candidate) => typeof candidate.value === 'string')?.value;
    if (typeof fallback === 'string') values.push(fallback);
  }
  return [...new Set(values)];
}

function addHours(date: string, hour: number, minute = 0): string {
  return `${date}T${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00+08:00`;
}

export function buildAction(input: BuildActionInput): BuiltAction {
  const now = input.now ?? new Date();
  const text = input.text.trim();
  const schema = input.schema;
  const data: Record<string, unknown> = {};
  const subtables: Record<string, Array<Record<string, unknown>>> = {};
  const date = extractDate(text, now) ?? todayInCst(now);
  const line = extractLine(text);
  const workOrder = input.workOrder ?? null;

  const titleField = fieldByCode(schema, ['title']);
  const title = `${input.objectName}${line ? ` · ${line}` : ''} · ${date}`;
  setIfPresent(data, titleField, title);

  for (const code of ['report_date', 'apply_date', 'expense_date', 'leave_date', 'date']) {
    setIfPresent(data, fieldByCode(schema, [code]), date);
  }

  const shift = fieldByCode(schema, ['shift']);
  if (shift) data[shift.code] = defaultShift(text);
  const lineField = fieldByCode(schema, ['line', 'line_name', 'production_line']);
  if (lineField && line) data[lineField.code] = line;

  const goodQtyField = fieldByCode(schema, ['good_qty', 'output_qty', 'qualified_qty', 'qty']);
  const defectQtyField = fieldByCode(schema, ['defect_qty', 'bad_qty', 'unqualified_qty']);
  if (input.objectCode === 'mfg_production_report') {
    setIfPresent(
      data,
      goodQtyField,
      numberAfter(text, ['合格', '良品', '产量', '报工', '完成']) ??
        (text.match(/(\d[\d,]*)\s*(?:件|个|台|套)/)?.[1]
          ? parseNumberText(text.match(/(\d[\d,]*)\s*(?:件|个|台|套)/)?.[1])
          : undefined),
    );
    setIfPresent(data, defectQtyField, numberAfter(text, ['不良', '次品', '缺陷']));
    const reasons = defectReasons(fieldByCode(schema, ['defect_reasons', 'defect_reason']), text);
    if (reasons.length > 0) {
      const field = fieldByCode(schema, ['defect_reasons', 'defect_reason']);
      if (field) data[field.code] = reasons;
    }
  }

  const applicant = fieldByCode(schema, [
    'applicant',
    'leave_user',
    'reporter',
    'operator',
    'created_by',
  ]);
  setIfPresent(data, applicant, input.userId);
  const dept = fieldByCode(schema, ['dept', 'department', 'org_unit']);
  setIfPresent(data, dept, input.orgId);

  const reasonField = fieldByCode(schema, [
    'reason',
    'remark',
    'purpose',
    'leave_reason',
    'description',
  ]);
  const reason = textAfter(text, ['因为', '原因', '事由', '用途', '备注', '说明']) ?? text;
  setIfPresent(data, reasonField, reason.slice(0, 500));

  const bizStatus = fieldByCode(schema, ['biz_status', 'status']);
  if (bizStatus) {
    const value = optionValue(bizStatus, ['草稿', 'draft']) ?? firstOption(bizStatus);
    setIfPresent(data, bizStatus, value);
  }

  if (workOrder) {
    const workOrderField = fieldByCode(schema, ['work_order_id', 'work_order']);
    setIfPresent(data, workOrderField, workOrder.id);
    const productField = fieldByCode(schema, ['product_id', 'product']);
    setIfPresent(data, productField, workOrder.data.product_id);
    if (lineField && !data[lineField.code]) setIfPresent(data, lineField, workOrder.data.line);
  }

  if (input.objectCode === 'office_expense') {
    const expenseType = fieldByCode(schema, ['expense_type', 'type']);
    const keywords = /出差|差旅|机票|火车|住宿/.test(text)
      ? ['差旅', '交通', 'travel']
      : /招待|餐费|客户/.test(text)
        ? ['招待', 'reception']
        : /办公|耗材/.test(text)
          ? ['办公', 'office']
          : ['其他', 'other'];
    const typeValue = optionValue(expenseType, keywords);
    if (expenseType) data[expenseType.code] = typeValue ?? firstOption(expenseType);
    const amount = extractExpenseAmount(text);
    const lineTable = schema.subtables?.find((table) => table.code === 'expense_lines');
    if (lineTable && amount !== undefined) {
      subtables.expense_lines = [
        {
          line_date: date,
          account: typeValue ?? (amount > 500 ? 'travel' : 'other'),
          amount,
          line_remark: text.slice(0, 300),
        },
      ];
    }
  }

  if (input.objectCode === 'office_leave') {
    const leaveUser = fieldByCode(schema, ['leave_user']);
    setIfPresent(data, leaveUser, input.userId);
    const leaveTypeField = fieldByCode(schema, ['leave_type']);
    if (leaveTypeField)
      data[leaveTypeField.code] = leaveType(leaveTypeField, text) ?? firstOption(leaveTypeField);
    const days = extractLeaveDays(text) ?? 1;
    const startField = fieldByCode(schema, ['start_at', 'start_time']);
    const endField = fieldByCode(schema, ['end_at', 'end_time']);
    setIfPresent(data, startField, addHours(date, 9));
    // 对齐 09:00 保证 ADD(DATE_DIFF_DAYS(end_at, start_at), 1) 与请假天数精确一致
    setIfPresent(data, endField, addHours(shiftDate(date, Math.max(0, Math.round(days) - 1)), 9));
  }

  if (input.objectCode === 'office_purchase_req') {
    const purposeField = fieldByCode(schema, ['purpose']);
    setIfPresent(
      data,
      purposeField,
      (textAfter(text, ['采购', '用于', '用途']) ?? text).slice(0, 500),
    );
    const table = schema.subtables?.find((subtable) => subtable.code === 'material_lines');
    if (table) {
      const qtyMatch =
        /(?:采购|买|购买)\s*([^\d，,。]{1,30}?)\s*(\d+)\s*(?:个|件|台|套|箱|批)?/.exec(text);
      const qty = parseNumberText(qtyMatch?.[2]) ?? 1;
      const itemName = qtyMatch?.[1]?.trim() || '待补充物品';
      subtables.material_lines = [{ item_name: itemName, qty }];
    }
  }

  const missingFields: string[] = [];
  for (const field of schema.fields) {
    if (!field.required || data[field.code] !== undefined) continue;
    if (field.defaultValue !== undefined) continue;
    if (['formula', 'rollup', 'lookup'].includes(field.type)) continue;
    missingFields.push(field.name);
  }
  for (const table of schema.subtables ?? []) {
    const rows = subtables[table.code];
    if (!rows || rows.length === 0) {
      if ((table.minRows ?? 0) > 0) missingFields.push(table.name);
      continue;
    }
    for (const field of table.fields) {
      if (!field.required) continue;
      if (rows.some((row) => row[field.code] === undefined || row[field.code] === '')) {
        missingFields.push(`${table.name}.${field.name}`);
      }
    }
  }

  const summary: Array<{ label: string; value: string }> = [];
  for (const field of schema.fields) {
    const value = data[field.code];
    if (value === undefined || value === null || value === '') continue;
    if (['user', 'org', 'relation'].includes(field.type)) continue;
    const display = Array.isArray(value) ? value.join('、') : String(value);
    summary.push({ label: field.name, value: display });
    if (summary.length >= 12) break;
  }
  if (workOrder) summary.unshift({ label: '关联工单', value: workOrder.title });

  return { data, subtables, missingFields: [...new Set(missingFields)], summary };
}
