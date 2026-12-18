import { z } from 'zod';

const optionalText = (max = 200) => z.string().trim().max(max).optional();

export const crmDuplicateCheckSchema = z
  .object({
    phone: optionalText(40),
    name: optionalText(200),
    taxNo: optionalText(64),
    excludeId: z.string().uuid().optional(),
  })
  .strict()
  .refine(
    (value) => Boolean(value.phone || value.name || value.taxNo),
    '至少填写手机号、名称或税号之一',
  );

export const crmLeadConvertSchema = z
  .object({
    customerName: optionalText(200),
    contactName: optionalText(100),
    phone: optionalText(40),
    taxNo: optionalText(64),
    createOpportunity: z.boolean().optional(),
    opportunityName: optionalText(200),
    opportunityAmount: z.union([z.number(), z.string().trim().min(1)]).optional(),
  })
  .strict();

export const crmReleaseSchema = z
  .object({
    reason: optionalText(500),
  })
  .strict();

export type CrmDuplicateCheckInput = z.infer<typeof crmDuplicateCheckSchema>;
export type CrmLeadConvertInput = z.infer<typeof crmLeadConvertSchema>;
export type CrmReleaseInput = z.infer<typeof crmReleaseSchema>;