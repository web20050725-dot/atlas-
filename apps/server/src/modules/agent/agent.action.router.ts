export type ActionIntent = 'create_record' | 'approve' | 'reject' | 'progress' | 'query' | 'help';

export interface ActionRoute {
  intent: ActionIntent;
  /** 优先匹配的业务对象编码，由 ActionService 结合已安装对象二次确认。 */
  preferredObjectCodes: string[];
  /** 从原句提取的检索词，供对象记录查询使用。 */
  keywords: string[];
}

const REPORT_WORDS = ['报工', '报产量', '产量上报', '上报产量', '合格', '不良'];
const CREATE_WORDS = [
  '报销',
  '请假',
  '采购申请',
  '采购单',
  '出差申请',
  '加班申请',
  '用印申请',
  '开票申请',
  '发起',
  '申请',
];
const LEAVE_COLLOQUIAL = /请[\u4e00-\u9fa5\d半一二两三四五六七八九十个]{1,4}假/;
const PROGRESS_WORDS = [
  '到哪了',
  '到哪儿了',
  '到那了',
  '到哪',
  '进度',
  '审批到',
  '办到哪',
  '状态如何',
  '走到哪',
  '批了没',
  '批准了吗',
  '还没批',
  '看了没',
  '查一下',
  '查查',
  '看看',
];
const STRONG_PROGRESS_WORDS = [
  '到哪了',
  '到哪儿了',
  '到那了',
  '到哪',
  '进度',
  '审批到',
  '办到哪',
  '状态如何',
  '走到哪',
  '批了没',
  '批准了吗',
  '还没批',
  '看了没',
];
const QUERY_WORDS = ['多少', '统计', '汇总', '合计', '产量', '数量', '本月', '今天'];

/**
 * 仅允许独立短句或显式审批指令触发审批/驳回（UX-001 / UX-T01）：
 * - 去掉口语词「可以」「行」，防止「行 我明天请假」误触发；
 * - 禁止句中偶然命中（如「老板同意我请假了」「同意书模板在哪」「批准了吗我的请假」）；
 * - 禁止疑问句触发审批。
 */
function isExplicitApprove(text: string): boolean {
  if (text.length > 40 || /[？?]\s*$/.test(text)) return false;
  const match = /^(同意|通过|批准)(?:[\s，,。！!：:]+(.*))?$/.exec(text);
  if (!match) return false;
  const tail = (match[2] ?? '').trim();
  if (!tail) return true;
  if (/(?:帮我|制度|标准|规定|模板|吗$)/.test(tail)) return false;
  return true;
}

function isExplicitReject(text: string): boolean {
  if (text.length > 60 || /[？?]\s*$/.test(text)) return false;
  const match = /^(驳回|拒绝|不同意)(?:[\s，,。！!：:]+(.*))?$/.exec(text);
  if (!match) return false;
  const tail = (match[2] ?? '').trim();
  if (!tail) return true;
  if (/(?:制度|标准|规定|模板|吗$)/.test(tail)) return false;
  return true;
}

function tokens(text: string): string[] {
  return text
    .split(/[\s，。！？、；：,.;:!?]+/)
    .map((item) => item.trim())
    .filter((item) => item.length >= 2)
    .slice(0, 8);
}

/**
 * 轻量确定性意图路由（WP-38 止血收紧版，WP-40 将按 ADR-009 升级为全量大模型工具调用）：
 * 仅在显式独立指令时识别为审批/驳回，避免自然语言误触发高风险审批。
 */
export function routeAction(text: string): ActionRoute {
  const normalized = text.trim();
  const keywords = tokens(normalized);

  if (isExplicitReject(normalized)) {
    return { intent: 'reject', preferredObjectCodes: [], keywords };
  }
  if (isExplicitApprove(normalized)) {
    return { intent: 'approve', preferredObjectCodes: [], keywords };
  }
  if (STRONG_PROGRESS_WORDS.some((word) => normalized.includes(word))) {
    return {
      intent: 'progress',
      preferredObjectCodes: LEAVE_COLLOQUIAL.test(normalized) ? ['office_leave'] : [],
      keywords,
    };
  }
  const asksForNumbers = ['多少', '统计', '汇总', '合计', '查一下', '查查', '看看'].some((word) =>
    normalized.includes(word),
  );
  const isReporting = ['报工', '报产量', '上报产量', '产量上报'].some((word) =>
    normalized.includes(word),
  );
  if (asksForNumbers && !isReporting) {
    return { intent: 'query', preferredObjectCodes: [], keywords };
  }
  if (REPORT_WORDS.some((word) => normalized.includes(word))) {
    return {
      intent: 'create_record',
      preferredObjectCodes: ['mfg_production_report'],
      keywords,
    };
  }
  if (PROGRESS_WORDS.some((word) => normalized.includes(word))) {
    return { intent: 'progress', preferredObjectCodes: [], keywords };
  }
  if (LEAVE_COLLOQUIAL.test(normalized)) {
    return {
      intent: 'create_record',
      preferredObjectCodes: ['office_leave'],
      keywords,
    };
  }
  if (CREATE_WORDS.some((word) => normalized.includes(word))) {
    return { intent: 'create_record', preferredObjectCodes: [], keywords };
  }
  if (QUERY_WORDS.some((word) => normalized.includes(word))) {
    return { intent: 'query', preferredObjectCodes: [], keywords };
  }
  return { intent: 'help', preferredObjectCodes: [], keywords };
}

export const OBJECT_ALIASES: Record<string, string[]> = {
  mfg_production_report: ['报工', '产量上报', '报产量', '上报产量'],
  mfg_work_order: ['工单', '生产工单'],
  office_expense: ['报销', '费用报销', '差旅报销'],
  office_leave: ['请假', '休假', '年假', '病假', '事假', '调休'],
  office_purchase_req: ['采购申请', '采购单', '采购'],
  office_travel: ['出差申请', '出差'],
  office_overtime: ['加班申请', '加班'],
  office_ticket: ['差旅票', '机票', '车票'],
  office_seal: ['用印申请', '用印', '盖章'],
  office_timesheet: ['工时', '考勤'],
  mfg_quality_issue: ['质量异常', '不良单'],
  mfg_downtime: ['停机记录', '停机'],
  mfg_inspection: ['设备点检', '点检'],
};

export function aliasForObject(objectCode: string): string[] {
  return OBJECT_ALIASES[objectCode] ?? [];
}
