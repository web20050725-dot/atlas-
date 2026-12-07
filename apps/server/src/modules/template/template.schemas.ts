import { z } from 'zod';

const paramValueSchema = z.union([
  z.string(),
  z.number(),
  z.boolean(),
  z.array(z.string().max(200)).max(100),
]);

export const templateParamsSchema = z.record(paramValueSchema).default({});

export const templateInstallSchema = z.object({
  params: templateParamsSchema,
});

export const templateUpgradeSchema = z.object({
  params: z.record(paramValueSchema).optional(),
});

export const templateUninstallSchema = z.object({}).default({});

export type TemplateInstallInput = z.infer<typeof templateInstallSchema>;
export type TemplateUpgradeInput = z.infer<typeof templateUpgradeSchema>;
export type TemplateUninstallInput = z.infer<typeof templateUninstallSchema>;
