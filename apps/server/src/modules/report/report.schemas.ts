import { z } from 'zod';

const codeSchema = z
  .string()
  .trim()
  .regex(/^[A-Za-z][A-Za-z0-9_.-]{0,63}$/, '编码格式不合法');
const fieldCodeSchema = z
  .string()
  .trim()
  .regex(/^[A-Za-z][A-Za-z0-9_]{0,63}$/, '字段编码格式不合法');
const aliasSchema = z
  .string()
  .trim()
  .regex(/^[A-Za-z][A-Za-z0-9_]{0,63}$/, '列别名格式不合法');

export const REPORT_TIME_BUCKETS = ['day', 'week', 'month', 'quarter', 'year'] as const;
export type ReportTimeBucket = (typeof REPORT_TIME_BUCKETS)[number];

export const REPORT_METRIC_OPS = ['count', 'count_distinct', 'sum', 'avg', 'min', 'max'] as const;
export type ReportMetricOp = (typeof REPORT_METRIC_OPS)[number];

const dateBoundSchema = z
  .string()
  .trim()
  .min(10)
  .max(40)
  .refine((value) => {
    if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
      const parsed = new Date(`${value}T00:00:00Z`);
      return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
    }
    return !Number.isNaN(Date.parse(value));
  }, '日期格式必须为 YYYY-MM-DD 或 ISO 8601 时间');

export const reportDimensionSchema = z.object({
  field: fieldCodeSchema,
  bucket: z.enum(REPORT_TIME_BUCKETS).optional(),
  alias: aliasSchema.optional(),
});

export const reportMetricSchema = z
  .object({
    op: z.enum(REPORT_METRIC_OPS),
    field: fieldCodeSchema.optional(),
    alias: aliasSchema.optional(),
  })
  .superRefine((metric, ctx) => {
    if (metric.op !== 'count' && !metric.field) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ['field'],
        message: `${metric.op} 聚合必须指定字段`,
      });
    }
  });

export const reportDateRangeSchema = z
  .object({
    field: fieldCodeSchema.optional(),
    from: dateBoundSchema.optional(),
    to: dateBoundSchema.optional(),
  })
  .superRefine((range, ctx) => {
    if (range.from && range.to) {
      const fromDateOnly = /^\d{4}-\d{2}-\d{2}$/.test(range.from);
      const toDateOnly = /^\d{4}-\d{2}-\d{2}$/.test(range.to);
      if (fromDateOnly === toDateOnly && range.from > range.to) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ['to'],
          message: 'dateRange.to 不能早于 dateRange.from',
        });
      }
    }
  });

export const reportQuerySchema = z.object({
  objectCode: codeSchema,
  dimensions: z.array(reportDimensionSchema).max(3).default([]),
  metrics: z.array(reportMetricSchema).min(1).max(6),
  filterAst: z.unknown().optional(),
  dateRange: reportDateRangeSchema.optional(),
  limit: z.coerce.number().int().min(1).max(2000).default(500),
});

export type ReportQueryInput = z.infer<typeof reportQuerySchema>;
export type ReportDimensionInput = z.infer<typeof reportDimensionSchema>;
export type ReportMetricInput = z.infer<typeof reportMetricSchema>;
export type ReportDateRangeInput = z.infer<typeof reportDateRangeSchema>;
