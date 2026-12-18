import { z } from 'zod';

const uuid = z.string().uuid();
const dateText = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, '日期格式必须为 YYYY-MM-DD');
const monthText = z.string().regex(/^\d{4}-\d{2}$/, '月份格式必须为 YYYY-MM');
const optionalText = (max = 500) => z.string().trim().max(max).optional();

export const hrPunchSchema = z
  .object({
    groupId: uuid.optional(),
    workDate: dateText.optional(),
    punchType: z.enum(['clock_in', 'clock_out']),
    punchAt: z.string().datetime({ offset: true }).optional(),
    latitude: z.number().min(-90).max(90).optional(),
    longitude: z.number().min(-180).max(180).optional(),
    wifiSsid: optionalText(128),
    remark: optionalText(500),
  })
  .strict();

export const hrScheduleBatchSchema = z
  .object({
    employeeId: uuid,
    attendanceGroupId: uuid,
    shiftId: uuid,
    startDate: dateText,
    endDate: dateText,
    weekdays: z.array(z.number().int().min(1).max(7)).min(1).max(7).optional(),
    cycleCode: optionalText(64),
    cycleType: z.enum(['weekly', 'monthly', 'custom']).optional(),
  })
  .strict()
  .refine((value) => value.startDate <= value.endDate, '开始日期不能晚于结束日期');

export const hrLeaveGrantSchema = z
  .object({
    employeeId: uuid,
    leaveTypeId: uuid,
    year: z.number().int().min(2000).max(2100).optional(),
    days: z.number().positive().max(365),
    reason: optionalText(500),
  })
  .strict();

export const hrLeaveBalanceQuerySchema = z
  .object({
    employeeId: uuid.optional(),
    year: z.coerce.number().int().min(2000).max(2100).optional(),
  })
  .strict();

export const hrLedgerQuerySchema = z
  .object({
    balanceId: uuid.optional(),
    employeeId: uuid.optional(),
    limit: z.coerce.number().int().min(1).max(200).default(100),
  })
  .strict();

export const hrMonthlyQuerySchema = z
  .object({
    month: monthText.optional(),
    employeeId: uuid.optional(),
  })
  .strict();

export const hrSelfReviewSchema = z
  .object({
    selfScore: z.number().min(0).max(100),
    selfComment: optionalText(1000),
  })
  .strict();

export const hrManagerReviewSchema = z
  .object({
    managerScore: z.number().min(0).max(100),
    managerComment: optionalText(1000),
  })
  .strict();

export const hrAppealSchema = z
  .object({
    reason: z.string().trim().min(1).max(1000),
  })
  .strict();

export const hrResolveAppealSchema = z
  .object({
    resolution: z.string().trim().min(1).max(1000),
    finalScore: z.number().min(0).max(100).optional(),
  })
  .strict();

export const hrDistributionQuerySchema = z
  .object({
    planId: uuid.optional(),
    deptId: uuid.optional(),
  })
  .strict();

export type HrPunchInput = z.infer<typeof hrPunchSchema>;
export type HrScheduleBatchInput = z.infer<typeof hrScheduleBatchSchema>;
export type HrLeaveGrantInput = z.infer<typeof hrLeaveGrantSchema>;
export type HrLeaveBalanceQueryInput = z.infer<typeof hrLeaveBalanceQuerySchema>;
export type HrLedgerQueryInput = z.infer<typeof hrLedgerQuerySchema>;
export type HrMonthlyQueryInput = z.infer<typeof hrMonthlyQuerySchema>;
export type HrSelfReviewInput = z.infer<typeof hrSelfReviewSchema>;
export type HrManagerReviewInput = z.infer<typeof hrManagerReviewSchema>;
export type HrAppealInput = z.infer<typeof hrAppealSchema>;
export type HrResolveAppealInput = z.infer<typeof hrResolveAppealSchema>;
export type HrDistributionQueryInput = z.infer<typeof hrDistributionQuerySchema>;