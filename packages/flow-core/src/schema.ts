import { z } from 'zod';
import type { ConditionNode } from '@atlas/expr';

export const FLOW_NODE_TYPES = [
  'start',
  'approve',
  'handle',
  'cc',
  'condition_gateway',
  'parallel_gateway',
  'auto_action',
  'end',
] as const;

export type FlowNodeType = (typeof FLOW_NODE_TYPES)[number];

export const CONDITION_NODE_TYPES: readonly FlowNodeType[] = ['condition_gateway'];
export const APPROVAL_NODE_TYPES: readonly FlowNodeType[] = ['approve', 'handle'];

export interface FlowStartAllowedStarters {
  mode: 'all' | 'departments' | 'roles';
  orgUnitCodes?: string[];
  roleCodes?: string[];
}

export type AssigneeStrategy =
  | { type: 'users'; userIds: string[] }
  | { type: 'role'; roleCodes: string[] }
  | { type: 'position'; positionId: string; scope: 'all' | 'starter_org' | 'starter_factory' }
  | { type: 'direct_manager'; level: number }
  | { type: 'manager_until_grade'; targetGradeCode: string }
  | { type: 'org_leader'; orgTypeCode: string }
  | { type: 'form_user_field'; fieldCode: string }
  | { type: 'form_org_leader'; fieldCode: string }
  | { type: 'starter_self' }
  | { type: 'starter_choose'; multiple?: boolean; candidateScope?: string };

export type EmptyApproverStrategy = 'skip' | 'fallback_admin' | 'fallback_user' | 'block';
export type MultiApproverMode = 'or' | 'and' | 'sequential';

export interface FlowTimeout {
  hours: number;
  action: 'remind' | 'auto_approve' | 'transfer';
  transferToUserId?: string;
  repeatRemindHours?: number;
}

export interface FlowBranch {
  id: string;
  name: string;
  priority: number;
  conditionAst?: ConditionNode;
  isDefault?: boolean;
  next: FlowNode;
}

interface BaseFlowNode {
  id: string;
  name: string;
  type: FlowNodeType;
}

export interface FlowStartNode extends BaseFlowNode {
  type: 'start';
  allowedStarters?: FlowStartAllowedStarters;
  next?: FlowNode;
}

export interface FlowApproveNode extends BaseFlowNode {
  type: 'approve';
  assigneeStrategy: AssigneeStrategy;
  multiMode?: MultiApproverMode;
  emptyStrategy?: EmptyApproverStrategy;
  fallbackUserId?: string;
  timeout?: FlowTimeout;
  next?: FlowNode;
}

export interface FlowHandleNode extends BaseFlowNode {
  type: 'handle';
  assigneeStrategy: AssigneeStrategy;
  requiredFields?: string[];
  emptyStrategy?: EmptyApproverStrategy;
  fallbackUserId?: string;
  timeout?: FlowTimeout;
  next?: FlowNode;
}

export interface FlowCcNode extends BaseFlowNode {
  type: 'cc';
  assigneeStrategy: AssigneeStrategy;
  next?: FlowNode;
}

export interface FlowConditionGatewayNode extends BaseFlowNode {
  type: 'condition_gateway';
  branches: FlowBranch[];
  next?: FlowNode;
}

export interface FlowParallelGatewayNode extends BaseFlowNode {
  type: 'parallel_gateway';
  branches: FlowBranch[];
  next?: FlowNode;
}

export interface FlowAutoActionNode extends BaseFlowNode {
  type: 'auto_action';
  action: Record<string, unknown>;
  next?: FlowNode;
}

export interface FlowEndNode extends BaseFlowNode {
  type: 'end';
}

export type FlowNode =
  | FlowStartNode
  | FlowApproveNode
  | FlowHandleNode
  | FlowCcNode
  | FlowConditionGatewayNode
  | FlowParallelGatewayNode
  | FlowAutoActionNode
  | FlowEndNode;

export interface FlowSettings {
  allowWithdraw?: boolean;
  withdrawRule?: 'before_first_approve' | 'anytime_running';
  autoApproveIfSameAsStarter?: boolean;
  dedupeConsecutiveApprover?: boolean;
  notifyStarterOnApprove?: boolean;
}

export interface FlowDefinition {
  root: FlowNode;
  settings?: FlowSettings;
}

const codeSchema = z
  .string()
  .trim()
  .regex(/^[A-Za-z][A-Za-z0-9_.-]{0,63}$/, '编码格式不合法');
const uuidSchema = z.string().uuid();
const idSchema = z.string().trim().min(1).max(128);
const conditionSchema = z.custom<ConditionNode>(
  (value) =>
    typeof value === 'object' &&
    value !== null &&
    ((typeof (value as { field?: unknown }).field === 'string' &&
      typeof (value as { op?: unknown }).op === 'string') ||
      (value as { logic?: unknown }).logic === 'and' ||
      (value as { logic?: unknown }).logic === 'or'),
  '条件必须是条件 AST 对象',
);

const assigneeStrategySchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('users'), userIds: z.array(uuidSchema).min(1) }),
  z.object({ type: z.literal('role'), roleCodes: z.array(codeSchema).min(1) }),
  z.object({
    type: z.literal('position'),
    positionId: uuidSchema,
    scope: z.enum(['all', 'starter_org', 'starter_factory']).default('all'),
  }),
  z.object({ type: z.literal('direct_manager'), level: z.number().int().min(1).max(10) }),
  z.object({ type: z.literal('manager_until_grade'), targetGradeCode: codeSchema }),
  z.object({ type: z.literal('org_leader'), orgTypeCode: codeSchema }),
  z.object({ type: z.literal('form_user_field'), fieldCode: z.string().min(1).max(64) }),
  z.object({ type: z.literal('form_org_leader'), fieldCode: z.string().min(1).max(64) }),
  z.object({ type: z.literal('starter_self') }),
  z.object({
    type: z.literal('starter_choose'),
    multiple: z.boolean().optional(),
    candidateScope: z.string().max(100).optional(),
  }),
]);

const timeoutSchema = z.object({
  hours: z
    .number()
    .int()
    .min(1)
    .max(24 * 365),
  action: z.enum(['remind', 'auto_approve', 'transfer']),
  transferToUserId: uuidSchema.optional(),
  repeatRemindHours: z
    .number()
    .int()
    .min(1)
    .max(24 * 30)
    .optional(),
});

const branchSchema = z.object({
  id: idSchema,
  name: z.string().trim().min(1).max(100),
  priority: z.number().int().min(1).max(1000),
  conditionAst: conditionSchema.optional(),
  isDefault: z.boolean().optional(),
  next: z.lazy(() => flowNodeSchema),
});

export const flowNodeSchema: z.ZodType<FlowNode> = z.lazy(() =>
  z.discriminatedUnion('type', [
    z.object({
      id: idSchema,
      type: z.literal('start'),
      name: z.string().min(1).max(100),
      allowedStarters: z
        .object({
          mode: z.enum(['all', 'departments', 'roles']),
          orgUnitCodes: z.array(codeSchema).optional(),
          roleCodes: z.array(codeSchema).optional(),
        })
        .optional(),
      next: flowNodeSchema.optional(),
    }),
    z.object({
      id: idSchema,
      type: z.literal('approve'),
      name: z.string().min(1).max(100),
      assigneeStrategy: assigneeStrategySchema,
      multiMode: z.enum(['or', 'and', 'sequential']).optional(),
      emptyStrategy: z.enum(['skip', 'fallback_admin', 'fallback_user', 'block']).optional(),
      fallbackUserId: uuidSchema.optional(),
      timeout: timeoutSchema.optional(),
      next: flowNodeSchema.optional(),
    }),
    z.object({
      id: idSchema,
      type: z.literal('handle'),
      name: z.string().min(1).max(100),
      assigneeStrategy: assigneeStrategySchema,
      requiredFields: z.array(z.string().min(1).max(64)).optional(),
      emptyStrategy: z.enum(['skip', 'fallback_admin', 'fallback_user', 'block']).optional(),
      fallbackUserId: uuidSchema.optional(),
      timeout: timeoutSchema.optional(),
      next: flowNodeSchema.optional(),
    }),
    z.object({
      id: idSchema,
      type: z.literal('cc'),
      name: z.string().min(1).max(100),
      assigneeStrategy: assigneeStrategySchema,
      next: flowNodeSchema.optional(),
    }),
    z.object({
      id: idSchema,
      type: z.literal('condition_gateway'),
      name: z.string().min(1).max(100),
      branches: z.array(branchSchema).min(1),
      next: flowNodeSchema.optional(),
    }),
    z.object({
      id: idSchema,
      type: z.literal('parallel_gateway'),
      name: z.string().min(1).max(100),
      branches: z.array(branchSchema).min(1),
      next: flowNodeSchema.optional(),
    }),
    z.object({
      id: idSchema,
      type: z.literal('auto_action'),
      name: z.string().min(1).max(100),
      action: z.record(z.unknown()),
      next: flowNodeSchema.optional(),
    }),
    z.object({
      id: idSchema,
      type: z.literal('end'),
      name: z.string().min(1).max(100),
    }),
  ]),
) as unknown as z.ZodType<FlowNode>;

export const flowDefinitionSchema = z.object({
  root: flowNodeSchema,
  settings: z
    .object({
      allowWithdraw: z.boolean().optional(),
      withdrawRule: z.enum(['before_first_approve', 'anytime_running']).optional(),
      autoApproveIfSameAsStarter: z.boolean().optional(),
      dedupeConsecutiveApprover: z.boolean().optional(),
      notifyStarterOnApprove: z.boolean().optional(),
    })
    .optional(),
});

export interface FlowValidationContext {
  fieldCodes?: Iterable<string>;
  computedFieldCodes?: Iterable<string>;
  roleCodes?: Iterable<string>;
  positionIds?: Iterable<string>;
  gradeCodes?: Iterable<string>;
  orgTypeCodes?: Iterable<string>;
}

export interface FlowValidationIssue {
  code:
    | 'FLOW_INVALID_STRUCTURE'
    | 'FLOW_DUPLICATE_NODE'
    | 'FLOW_NO_START'
    | 'FLOW_NO_END'
    | 'FLOW_INVALID_BRANCH'
    | 'FLOW_UNKNOWN_FIELD'
    | 'FLOW_UNKNOWN_ROLE'
    | 'FLOW_UNKNOWN_POSITION'
    | 'FLOW_UNKNOWN_GRADE'
    | 'FLOW_UNKNOWN_ORG_TYPE'
    | 'FLOW_REQUIRED_FIELD_INVALID'
    | 'FLOW_UNREACHABLE_NODE'
    | 'FLOW_DEPTH_LIMIT';
  message: string;
  path?: string;
}

export interface FlowValidationResult {
  valid: boolean;
  issues: FlowValidationIssue[];
}
