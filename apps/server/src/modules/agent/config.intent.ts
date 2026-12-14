export type Industry = 'manufacturing' | 'trading' | 'service' | 'general';
export type GuidePriority = 'expense_purchase' | 'production' | 'workorder' | 'kb';

export interface OnboardingAnswers {
  industry?: Industry;
  scale?: string;
  departments?: string[];
  priorities?: GuidePriority[];
}

export interface OnboardingState {
  status: 'not_started' | 'in_progress' | 'completed';
  step: number;
  answers: OnboardingAnswers;
  changesetId?: string;
  orgChangesetId?: string;
  completedAt?: string;
}

export type FieldAction = 'hide' | 'required' | 'rename';

export interface FieldChangeIntent {
  action: FieldAction;
  fieldName?: string;
  newName?: string;
}

const INDUSTRY_KEYWORDS: Array<{ industry: Industry; pattern: RegExp }> = [
  { industry: 'manufacturing', pattern: /生产|制造|工厂|加工|车间|产线/ },
  { industry: 'trading', pattern: /贸易|销售|批发|零售|商贸/ },
  { industry: 'service', pattern: /服务|项目|咨询|设计|工程服务/ },
  { industry: 'general', pattern: /综合|多元|集团|其他/ },
];

const PRIORITY_BY_NUMBER: Record<string, GuidePriority> = {
  '1': 'expense_purchase',
  '2': 'production',
  '3': 'workorder',
  '4': 'kb',
};

export function parseIndustry(text: string): Industry | null {
  const value = text.trim();
  if (value === '1') return 'manufacturing';
  if (value === '2') return 'trading';
  if (value === '3') return 'service';
  if (value === '4') return 'general';
  for (const item of INDUSTRY_KEYWORDS) {
    if (item.pattern.test(value)) return item.industry;
  }
  return null;
}

export function parseScale(text: string): string | null {
  const match = /(\d{1,6})\s*(?:人|名员工|员工)/.exec(text);
  return match?.[1] ? `${match[1]}人` : null;
}

export function parseDepartments(text: string): string[] {
  const cleaned = text
    .replace(/\d{1,6}\s*(?:人|名员工|员工)/g, '')
    .replace(/^(?:我们|公司|工厂|厂里)(?:大约|大概|共有|有)?/u, '');
  const parts = cleaned.split(/[，,、;；/\n]+|和|及/);
  const result: string[] = [];
  for (const part of parts) {
    const name = part
      .trim()
      .replace(/^[\s:：-]+/u, '')
      // 「再加一个仓储部」「新增两个车间」这类前缀不是部门名的一部分
      .replace(/^(?:再|还)?(?:加|增加|新增|添加|补充|加上|建|建立|新建|设)(?:一个|两个|三个|个|了)?/u, '')
      .replace(/(?:为主|左右|等)$/u, '')
      .trim();
    if (name.length < 2 || name.length > 20) continue;
    if (!/(?:部|车间|科|组|中心|线|工厂)$/u.test(name)) continue;
    if (result.includes(name)) continue;
    result.push(name);
    if (result.length >= 8) break;
  }
  return result;
}

export function parsePriorities(text: string): GuidePriority[] {
  const value = text.trim();
  const numeric = value.split(/[，,、\s]+/u).filter((item) => /^[1-4]$/.test(item));
  if (numeric.length > 0) {
    return [...new Set(numeric.map((item) => PRIORITY_BY_NUMBER[item]).filter(isPriority))];
  }
  const result: GuidePriority[] = [];
  if (/报销|采购|费用/.test(value)) result.push('expense_purchase');
  if (/报工|生产|产量/.test(value)) result.push('production');
  if (/工单|工时|派工/.test(value)) result.push('workorder');
  if (/制度|知识库|问答|SOP/i.test(value)) result.push('kb');
  return [...new Set(result)];
}

function isPriority(value: GuidePriority | undefined): value is GuidePriority {
  return value !== undefined;
}

export function parsePurchaseThreshold(text: string): number | null {
  if (!/采购|采购申请/.test(text)) return null;
  if (!/总经理|老板|gm/i.test(text)) return null;
  const match = /(\d+(?:\.\d+)?)\s*(万)?\s*(?:元|块)?\s*(?:以下|以内|不到|低于)/.exec(text);
  if (match?.[1]) {
    const value = Number(match[1]) * (match[2] ? 10_000 : 1);
    return Number.isFinite(value) && value > 0 ? value : null;
  }
  const fallback = /(\d+(?:\.\d+)?)/.exec(text);
  if (!fallback?.[1]) return null;
  const value = Number(fallback[1]);
  return Number.isFinite(value) && value > 0 ? value : null;
}

export function parseFieldChange(text: string): FieldChangeIntent | null {
  const isHide = /隐藏|不显示|去掉|删掉|移除/.test(text);
  const isRequired = /必填|必须填写|设为必填/.test(text);
  const rename = /改名|名称改成|改成/.test(text);
  if (!isHide && !isRequired && !rename) return null;
  const action: FieldAction = isHide ? 'hide' : isRequired ? 'required' : 'rename';
  const fieldName = extractFieldName(text);
  const newName = rename
    ? /(?:改成|改为|名称改成)[“"']?([^”"'，。；;]{1,20})[”"']?/u.exec(text)?.[1]?.trim()
    : undefined;
  return {
    action,
    ...(fieldName ? { fieldName } : {}),
    ...(newName ? { newName } : {}),
  };
}

function extractFieldName(text: string): string | undefined {
  const quoted = /[“"']([^”"']{1,20})[”"']/u.exec(text);
  if (quoted?.[1]) return cleanFieldName(quoted[1]);
  const before = /([\u4e00-\u9fa5A-Za-z0-9_]{1,20})字段/u.exec(text);
  if (before?.[1]) return cleanFieldName(before[1]);
  const after =
    /(?:把|将)\s*([\u4e00-\u9fa5A-Za-z0-9_]{1,20})\s*(?:隐藏|不显示|去掉|设为必填|改成)/u.exec(
      text,
    );
  return after?.[1] ? cleanFieldName(after[1]) : undefined;
}

function cleanFieldName(value: string): string {
  return value
    .trim()
    .replace(/^(?:把|将|对|给)/u, '')
    .trim();
}

export function guessObjectCode(text: string, focus?: Record<string, unknown>): string | null {
  if (focus?.type === 'object' && typeof focus.code === 'string') return focus.code;
  const aliases: Array<{ pattern: RegExp; code: string }> = [
    { pattern: /采购申请|采购单|采购/, code: 'office_purchase_req' },
    { pattern: /报销|费用/, code: 'office_expense' },
    { pattern: /请假|休假/, code: 'office_leave' },
    { pattern: /报工|产量/, code: 'mfg_production_report' },
    { pattern: /工单/, code: 'mfg_work_order' },
    { pattern: /用印|盖章/, code: 'office_seal' },
    { pattern: /开票|发票申请/, code: 'office_ticket' },
    { pattern: /出差|差旅/, code: 'office_travel' },
    { pattern: /加班/, code: 'office_overtime' },
  ];
  return aliases.find((item) => item.pattern.test(text))?.code ?? null;
}

export function wantsGuideMap(text: string): boolean {
  return /完善度|还缺什么|下一步做什么|引导任务|进度地图|待办引导/.test(text);
}

export function wantsRollback(text: string): boolean {
  return /改回|回滚|恢复刚才|退回上一版/.test(text);
}

export function wantsTemplateList(text: string): boolean {
  return /模板|行业包|预置方案/.test(text);
}
