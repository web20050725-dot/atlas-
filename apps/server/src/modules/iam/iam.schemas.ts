import { z } from 'zod';

export const subjectTypeSchema = z.enum(['user', 'position', 'org_unit']);

export const assignmentInputSchema = z.object({
  subjectType: subjectTypeSchema,
  subjectId: z.string().uuid(),
  includeSubOrg: z.boolean().optional(),
});

export const grantAssignmentsSchema = z.union([
  z.object({ assignments: z.array(assignmentInputSchema).min(1).max(200) }),
  assignmentInputSchema,
]);

export const explainSchema = z.object({
  userId: z.string().uuid(),
  objectCode: z.string().trim().min(1).max(64),
  recordId: z.string().uuid().optional(),
  action: z.enum(['read', 'create', 'update', 'delete', 'export', 'manage']).default('read'),
});

export type GrantAssignmentsInput = z.infer<typeof grantAssignmentsSchema>;
export type ExplainInput = z.infer<typeof explainSchema>;
