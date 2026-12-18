import type { ReportTemplateCode } from './collab.schemas';

export interface ReportTemplateField {
  code: string;
  label: string;
  type: 'text' | 'textarea';
  required: boolean;
  placeholder?: string;
}

export interface ReportTemplateDefinition {
  code: ReportTemplateCode;
  name: string;
  description: string;
  fields: ReportTemplateField[];
}

export const REPORT_TEMPLATES: ReportTemplateDefinition[] = [
  {
    code: 'daily',
    name: '工作日报',
    description: '每日下班前记录今日完成、明日计划与待协调事项',
    fields: [
      { code: 'todayDone', label: '今日完成', type: 'textarea', required: true, placeholder: '列出今日完成的关键事项' },
      { code: 'tomorrowPlan', label: '明日计划', type: 'textarea', required: true, placeholder: '列出明日优先事项' },
      { code: 'blockers', label: '问题与需协调事项', type: 'textarea', required: false },
    ],
  },
  {
    code: 'weekly',
    name: '工作周报',
    description: '每周总结目标达成、关键成果与下周计划',
    fields: [
      { code: 'weekSummary', label: '本周总结', type: 'textarea', required: true },
      { code: 'keyResults', label: '关键成果', type: 'textarea', required: true },
      { code: 'nextWeekPlan', label: '下周计划', type: 'textarea', required: true },
    ],
  },
  {
    code: 'monthly',
    name: '工作月报',
    description: '月度目标回顾、数据复盘与下月重点',
    fields: [
      { code: 'monthSummary', label: '月度完成情况', type: 'textarea', required: true },
      { code: 'metrics', label: '关键数据', type: 'textarea', required: false },
      { code: 'nextMonthPlan', label: '下月计划', type: 'textarea', required: true },
    ],
  },
  {
    code: 'shift',
    name: '班次交接汇报',
    description: '班次生产情况、异常处理与交接注意事项',
    fields: [
      { code: 'shiftName', label: '班次', type: 'text', required: true, placeholder: '白班 / 夜班' },
      { code: 'production', label: '当班生产情况', type: 'textarea', required: true },
      { code: 'exceptions', label: '异常与交接事项', type: 'textarea', required: true },
    ],
  },
];

export function findReportTemplate(code: string): ReportTemplateDefinition | null {
  return REPORT_TEMPLATES.find((item) => item.code === code) ?? null;
}

export function localDateTimeParts(now: Date, timeZone: string): {
  date: string;
  hour: number;
  minute: number;
  year: number;
  month: number;
  day: number;
} {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  });
  const values: Record<string, string> = {};
  for (const part of formatter.formatToParts(now)) {
    if (part.type !== 'literal') values[part.type] = part.value;
  }
  const year = Number(values.year);
  const month = Number(values.month);
  const day = Number(values.day);
  return {
    date: `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`,
    hour: Number(values.hour),
    minute: Number(values.minute),
    year,
    month,
    day,
  };
}

/** 默认时区统一回退到 Asia/Shanghai；租户未配置时区时使用。 */
export function fallbackTimeZone(): string {
  return 'Asia/Shanghai';
}