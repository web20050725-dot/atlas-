import {
  boolean,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import {
  createdAtColumn,
  emptyJsonObject,
  emptyTextArray,
  idColumn,
  tsvector,
  updatedAtColumn,
  vector,
} from './shared';
import { tenants } from './system';
import { users } from './auth';
import { orgUnits } from './org';

export const tenantProfiles = pgTable('tenant_profiles', {
  tenantId: uuid('tenant_id')
    .primaryKey()
    .references(() => tenants.id),
  profileJson: jsonb('profile_json')
    .$type<Record<string, unknown>>()
    .notNull()
    .default(emptyJsonObject),
  updatedAt: updatedAtColumn(),
});

export const guideTasks = pgTable(
  'guide_tasks',
  {
    id: idColumn(),
    tenantId: uuid('tenant_id')
      .notNull()
      .references(() => tenants.id),
    code: text('code').notNull(),
    module: text('module').notNull(),
    title: text('title').notNull(),
    kind: text('kind').notNull(),
    priority: integer('priority').notNull().default(50),
    estMinutes: integer('est_minutes').notNull().default(2),
    dependsOn: text('depends_on').array().notNull().default(emptyTextArray),
    payloadJson: jsonb('payload_json')
      .$type<Record<string, unknown>>()
      .notNull()
      .default(emptyJsonObject),
    evidenceJson: jsonb('evidence_json').$type<unknown>(),
    status: text('status').notNull().default('pending'),
    createdAt: createdAtColumn(),
    doneAt: timestamp('done_at', { withTimezone: true }),
  },
  (table) => ({
    tenantCodeUnique: uniqueIndex('guide_tasks_tenant_code_unique').on(table.tenantId, table.code),
  }),
);

export const agentConversations = pgTable('agent_conversations', {
  id: idColumn(),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  userId: uuid('user_id')
    .notNull()
    .references(() => users.id),
  mode: text('mode').notNull(),
  channel: text('channel').notNull(),
  summary: text('summary'),
  focusJson: jsonb('focus_json').$type<unknown>(),
  createdAt: createdAtColumn(),
  updatedAt: updatedAtColumn(),
});

export const agentMessages = pgTable('agent_messages', {
  id: idColumn(),
  conversationId: uuid('conversation_id')
    .notNull()
    .references(() => agentConversations.id, { onDelete: 'cascade' }),
  role: text('role').notNull(),
  content: text('content'),
  cardJson: jsonb('card_json').$type<unknown>(),
  toolCalls: jsonb('tool_calls').$type<unknown>(),
  tokenUsage: jsonb('token_usage').$type<unknown>(),
  createdAt: createdAtColumn(),
});

export const agentActionDrafts = pgTable('agent_action_drafts', {
  id: idColumn(),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  userId: uuid('user_id')
    .notNull()
    .references(() => users.id),
  conversationId: uuid('conversation_id')
    .notNull()
    .references(() => agentConversations.id, { onDelete: 'cascade' }),
  intent: text('intent').notNull(),
  objectCode: text('object_code').notNull(),
  payloadJson: jsonb('payload_json').$type<Record<string, unknown>>().notNull(),
  cardJson: jsonb('card_json').$type<Record<string, unknown>>().notNull(),
  status: text('status').notNull().default('pending'),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  usedAt: timestamp('used_at', { withTimezone: true }),
  createdAt: createdAtColumn(),
});

export const kbDocuments = pgTable('kb_documents', {
  id: idColumn(),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  title: text('title').notNull(),
  fileId: uuid('file_id').notNull(),
  category: text('category').notNull().default('public'),
  deptOrgId: uuid('dept_org_id').references(() => orgUnits.id),
  checksum: text('checksum').notNull(),
  chunkCount: integer('chunk_count').notNull().default(0),
  parseStatus: text('parse_status').notNull().default('pending'),
  parseError: text('parse_error'),
  ocrStatus: text('ocr_status').notNull().default('none'),
  metadataJson: jsonb('metadata_json')
    .$type<Record<string, unknown>>()
    .notNull()
    .default(emptyJsonObject),
  status: text('status').notNull().default('active'),
  uploadedBy: uuid('uploaded_by')
    .notNull()
    .references(() => users.id),
  createdAt: createdAtColumn(),
});

export const kbChunks = pgTable('kb_chunks', {
  id: idColumn(),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  docId: uuid('doc_id')
    .notNull()
    .references(() => kbDocuments.id, { onDelete: 'cascade' }),
  seq: integer('seq').notNull(),
  sectionTitle: text('section_title').notNull().default(''),
  content: text('content').notNull(),
  kind: text('kind').notNull().default('text'),
  metadataJson: jsonb('metadata_json')
    .$type<Record<string, unknown>>()
    .notNull()
    .default(emptyJsonObject),
  tsv: tsvector('tsv'),
  embeddingDim: integer('embedding_dim'),
  embedding: vector('embedding'),
});

export const kbMissedQueries = pgTable('kb_missed_queries', {
  id: idColumn(),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  userId: uuid('user_id')
    .notNull()
    .references(() => users.id),
  question: text('question').notNull(),
  channel: text('channel').notNull(),
  resolved: boolean('resolved').notNull().default(false),
  createdAt: createdAtColumn(),
});

export const kbEvalCases = pgTable('kb_eval_cases', {
  id: idColumn(),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  question: text('question').notNull(),
  expectedDocIds: text('expected_doc_ids').array().notNull().default(emptyTextArray),
  expectedKeywords: text('expected_keywords').array().notNull().default(emptyTextArray),
  topK: integer('top_k').notNull().default(6),
  createdBy: uuid('created_by')
    .notNull()
    .references(() => users.id),
  createdAt: createdAtColumn(),
});

export const kbEvalRuns = pgTable('kb_eval_runs', {
  id: idColumn(),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  status: text('status').notNull().default('succeeded'),
  totalCases: integer('total_cases').notNull().default(0),
  hitCount: integer('hit_count').notNull().default(0),
  recallAtK: text('recall_at_k').notNull().default('0'),
  citationComplianceRate: text('citation_compliance_rate').notNull().default('0'),
  avgLatencyMs: integer('avg_latency_ms').notNull().default(0),
  reportJson: jsonb('report_json').$type<unknown>().notNull().default(emptyJsonObject),
  createdBy: uuid('created_by').references(() => users.id),
  createdAt: createdAtColumn(),
});

export const aiUsageLogs = pgTable('ai_usage_logs', {
  id: idColumn(),
  tenantId: uuid('tenant_id')
    .notNull()
    .references(() => tenants.id),
  userId: uuid('user_id'),
  mode: text('mode').notNull(),
  model: text('model').notNull(),
  promptTokens: integer('prompt_tokens').notNull().default(0),
  completionTokens: integer('completion_tokens').notNull().default(0),
  latencyMs: integer('latency_ms').notNull().default(0),
  success: boolean('success').notNull().default(true),
  createdAt: createdAtColumn(),
});
