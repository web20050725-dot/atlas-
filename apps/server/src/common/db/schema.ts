/**
 * Drizzle 静态表定义聚合出口。
 *
 * 约束、检查、部分索引、GIN/GiST/表达式索引统一由
 * `drizzle/0000_initial.sql` 维护；本文件负责类型与查询结构。
 */
export * from './schema/system';
export * from './schema/auth';
export * from './schema/org';
export * from './schema/iam';
export * from './schema/meta';
export * from './schema/flow';
export * from './schema/config';
export * from './schema/automation';
export * from './schema/agent';
export * from './schema/agent-runtime';
export * from './schema/report';
export * from './schema/channel';
export * from './schema/inventory';
export * from './schema/mcp';
export * from './schema/notify-robot';
export * from './schema/collab';
export * from './schema/crm';
export * from './schema/hr';
