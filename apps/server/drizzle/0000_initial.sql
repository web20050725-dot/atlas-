-- Atlas 初始数据库结构（docs/04-数据模型.md）
-- 生成日期：2026-12-07
-- 说明：由迁移器在事务中执行；生产环境使用 PostgreSQL 16 + pgvector。

CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS ltree;
CREATE EXTENSION IF NOT EXISTS pg_trgm;
-- pgvector 为生产必需扩展；测试环境可预置同名 domain 以验证 DDL。
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type WHERE typname = 'vector') THEN
    CREATE EXTENSION IF NOT EXISTS vector;
  END IF;
END $$;

CREATE TABLE tenants (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name            text NOT NULL,
  code            text NOT NULL UNIQUE,
  timezone        text NOT NULL DEFAULT 'Asia/Shanghai',
  config_version  int NOT NULL DEFAULT 1,        -- 当前已发布全局配置版本号
  status          text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended')),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE system_settings (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants(id),
  category        text NOT NULL,                 -- model / channel / sms / mail / backup / security / license
  key             text NOT NULL,
  value_json      jsonb,                         -- 非敏感配置
  value_encrypted text,                          -- 敏感配置（密钥等，AES-256-GCM）
  updated_by      uuid,
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, category, key)
);

CREATE TABLE licenses (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants(id),
  license_key     text NOT NULL,
  payload         jsonb NOT NULL,                -- 授权企业名、人数上限、启用模块、到期日、机器指纹
  signature       text NOT NULL,                 -- Ed25519 签名
  installed_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE users (
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id            uuid NOT NULL REFERENCES tenants(id),
  username             text NOT NULL,
  name                 text NOT NULL,
  phone                text,
  email                text,
  avatar_file_id       uuid,
  employee_no          text,
  password_hash        text NOT NULL,            -- argon2id（服务账号存不可登录占位值）
  must_change_password boolean NOT NULL DEFAULT true,
  is_super_admin       boolean NOT NULL DEFAULT false,
  is_service_account   boolean NOT NULL DEFAULT false, -- 开放接口服务账号：不计入授权人头，禁止网页/密码登录
  status               text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled', 'deleted')),
  last_login_at        timestamptz,
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, username)
);
CREATE UNIQUE INDEX ux_users_phone_active ON users (tenant_id, phone) WHERE phone IS NOT NULL AND status <> 'deleted';

CREATE TABLE user_sessions (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants(id),
  user_id         uuid NOT NULL REFERENCES users(id),
  token_hash      text NOT NULL UNIQUE,          -- SHA-256
  client_type     text NOT NULL,                 -- web / h5 / mp_weixin / mp_dingtalk / mp_feishu / wecom
  device_info     text,
  ip              text,
  expires_at      timestamptz NOT NULL,
  last_active_at  timestamptz NOT NULL DEFAULT now(),
  revoked_at      timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ix_sessions_user ON user_sessions (user_id, revoked_at);

CREATE TABLE user_identities (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants(id),
  user_id         uuid NOT NULL REFERENCES users(id),
  channel_type    text NOT NULL,                 -- wechat_clawbot（OpenClaw 微信）/ mp_weixin / wecom / dingtalk / feishu
  external_id     text NOT NULL,                 -- openid / unionid / userid / OpenClaw sender id
  account_id      text NOT NULL DEFAULT '',      -- OpenClaw account id 或应用 appId
  display_name    text,
  credentials_enc text,                          -- 仅 OpenClaw 微信等需存账户引用/凭据的通道，AES-256-GCM 加密
  extra           jsonb NOT NULL DEFAULT '{}'::jsonb,
  status          text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked')),
  bound_at        timestamptz NOT NULL DEFAULT now(),
  revoked_at      timestamptz
);
CREATE UNIQUE INDEX ux_identities_ext_active
  ON user_identities (tenant_id, channel_type, account_id, external_id) WHERE status = 'active';
CREATE UNIQUE INDEX ux_identities_user_channel_active
  ON user_identities (tenant_id, user_id, channel_type) WHERE status = 'active' AND channel_type = 'wechat_clawbot';

CREATE TABLE invite_tokens (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants(id),
  token           text NOT NULL UNIQUE,
  org_unit_id     uuid,
  position_id     uuid,
  role_ids        uuid[] NOT NULL DEFAULT '{}',
  max_uses        int,
  used_count      int NOT NULL DEFAULT 0,
  expires_at      timestamptz NOT NULL,
  created_by      uuid NOT NULL REFERENCES users(id),
  created_at      timestamptz NOT NULL DEFAULT now()
);

-- 开放接口 API Key：每个 Key 绑定一个服务账号，复用平台完整权限与审计体系
CREATE TABLE open_api_keys (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants(id),
  key_id          text NOT NULL UNIQUE,          -- 公开展现的 X-Api-Key 前缀标识，如 ak_live_xxx
  name            text NOT NULL,
  secret_enc      text NOT NULL,                 -- HMAC 签名密钥（AES-256-GCM 加密）
  service_user_id uuid NOT NULL REFERENCES users(id), -- 绑定 is_service_account = true 的主体
  allowed_scopes  text[] NOT NULL DEFAULT '{}',  -- 接口域白名单，如 records:read / records:write / changesets:propose / org:sync
  ip_whitelist    text[] NOT NULL DEFAULT '{}',  -- 可选 IP/CIDR 白名单
  rate_limit_rpm  int NOT NULL DEFAULT 300,
  status          text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked')),
  last_used_at    timestamptz,
  expires_at      timestamptz,
  created_by      uuid NOT NULL REFERENCES users(id),
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ix_open_api_keys_tenant ON open_api_keys (tenant_id, status);

CREATE TABLE org_unit_types (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants(id),
  code            text NOT NULL,                 -- group / company / dept / factory / workshop / line / team / station / warehouse
  name            text NOT NULL,
  icon            text,
  allowed_parents text[] NOT NULL DEFAULT '{}',  -- 空数组表示不限制上级类型
  sort            int NOT NULL DEFAULT 0,
  is_builtin      boolean NOT NULL DEFAULT false,
  UNIQUE (tenant_id, code)
);

CREATE TABLE org_units (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants(id),
  parent_id       uuid REFERENCES org_units(id),
  type_code       text NOT NULL,
  name            text NOT NULL,
  code            text NOT NULL,
  leader_id       uuid REFERENCES users(id),
  path            ltree NOT NULL,                -- 物化路径：以去短横线的 uuid 段拼接，如 u_xxx.u_yyy
  depth           int NOT NULL DEFAULT 0,
  sort            int NOT NULL DEFAULT 0,
  extra           jsonb NOT NULL DEFAULT '{}'::jsonb,
  status          text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, code)
);
CREATE INDEX ix_org_units_path ON org_units USING gist (path);
CREATE INDEX ix_org_units_parent ON org_units (tenant_id, parent_id);

CREATE TABLE job_grades (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants(id),
  code            text NOT NULL,                 -- M1 / M2 / M3 / P1 ...
  name            text NOT NULL,
  level           int NOT NULL,                  -- 数值越大职级越高，用于「审批至某职级」
  UNIQUE (tenant_id, code)
);

CREATE TABLE positions (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants(id),
  code            text NOT NULL,
  name            text NOT NULL,
  grade_code      text,
  description     text,
  status          text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  UNIQUE (tenant_id, code)
);

CREATE TABLE employments (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants(id),
  user_id         uuid NOT NULL REFERENCES users(id),
  org_unit_id     uuid NOT NULL REFERENCES org_units(id),
  position_id     uuid REFERENCES positions(id),
  grade_code      text,
  manager_id      uuid REFERENCES users(id),     -- 为空时默认取所在组织的 leader_id
  is_primary      boolean NOT NULL DEFAULT false,
  start_at        date NOT NULL DEFAULT CURRENT_DATE,
  end_at          date,                          -- 为空表示当前在职
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ix_employments_user_active ON employments (tenant_id, user_id) WHERE end_at IS NULL;
CREATE INDEX ix_employments_org_active ON employments (tenant_id, org_unit_id) WHERE end_at IS NULL;
CREATE UNIQUE INDEX ux_employments_primary ON employments (tenant_id, user_id) WHERE is_primary = true AND end_at IS NULL;

CREATE TABLE roles (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants(id),
  code            text NOT NULL,
  name            text NOT NULL,
  description     text,
  is_builtin      boolean NOT NULL DEFAULT false,
  is_config_admin boolean NOT NULL DEFAULT false, -- 是否具备配置管理权（含对话配置）
  status          text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, code)
);

CREATE TABLE role_permissions (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants(id),
  role_id         uuid NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  perm_code       text NOT NULL,                 -- 如 org:unit:write / obj:purchase_request:create
  UNIQUE (role_id, perm_code)
);

CREATE TABLE role_data_scopes (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants(id),
  role_id         uuid NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  object_code     text NOT NULL,                 -- 业务对象编码，'*' 表示默认兜底
  scope_type      text NOT NULL CHECK (scope_type IN ('self', 'dept', 'dept_sub', 'orgs', 'all', 'custom')),
  org_unit_ids    uuid[] NOT NULL DEFAULT '{}',  -- scope_type = 'orgs' 时有效
  condition_ast   jsonb,                         -- scope_type = 'custom' 时有效
  UNIQUE (role_id, object_code)
);

CREATE TABLE role_field_perms (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants(id),
  role_id         uuid NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  object_code     text NOT NULL,
  field_code      text NOT NULL,
  access          text NOT NULL CHECK (access IN ('hidden', 'read', 'write')),
  UNIQUE (role_id, object_code, field_code)
);

-- 角色授予：支持直接授给个人、按岗位授予、按组织授予
CREATE TABLE role_assignments (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants(id),
  role_id         uuid NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
  subject_type    text NOT NULL CHECK (subject_type IN ('user', 'position', 'org_unit')),
  subject_id      uuid NOT NULL,
  include_sub_org boolean NOT NULL DEFAULT false, -- subject_type = 'org_unit' 时是否含下级
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, role_id, subject_type, subject_id)
);
CREATE INDEX ix_role_assign_subject ON role_assignments (tenant_id, subject_type, subject_id);

CREATE TABLE object_defs (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants(id),
  code            text NOT NULL,
  name            text NOT NULL,
  group_name      text NOT NULL DEFAULT '默认分组',
  icon            text,
  description     text,
  is_plugin       boolean NOT NULL DEFAULT false, -- 是否由代码插件接管写入逻辑
  plugin_code     text,
  schema_json     jsonb NOT NULL,                 -- 字段、子表、布局、联动、状态机、编号规则
  flow_code       text,                           -- 默认绑定的流程编码，可为空
  version         int NOT NULL DEFAULT 1,
  status          text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, code)
);

CREATE TABLE object_views (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants(id),
  object_code     text NOT NULL,
  code            text NOT NULL,
  name            text NOT NULL,
  is_public       boolean NOT NULL DEFAULT true,
  owner_user_id   uuid REFERENCES users(id),      -- 个人视图归属人
  config_json     jsonb NOT NULL,                 -- columns / filterAst / sorts / groupBy
  sort            int NOT NULL DEFAULT 0,
  UNIQUE (tenant_id, object_code, code)
);

CREATE TABLE serial_counters (
  tenant_id       uuid NOT NULL REFERENCES tenants(id),
  object_code     text NOT NULL,
  bucket_key      text NOT NULL,                  -- 如 '20261207' / '202612' / 'ALL'
  current_value   bigint NOT NULL DEFAULT 0,
  PRIMARY KEY (tenant_id, object_code, bucket_key)
);

CREATE TABLE records (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants(id),
  object_code     text NOT NULL,
  serial_no       text,
  title           text,                           -- 按对象主标题字段自动生成，便于搜索和展示
  data            jsonb NOT NULL DEFAULT '{}'::jsonb,
  status          text NOT NULL DEFAULT 'draft',  -- 业务状态
  flow_status     text NOT NULL DEFAULT 'none' CHECK (flow_status IN ('none', 'running', 'approved', 'rejected', 'cancelled')),
  flow_instance_id uuid,
  owner_user_id   uuid NOT NULL REFERENCES users(id),
  owner_org_id    uuid REFERENCES org_units(id),
  schema_version  int NOT NULL DEFAULT 1,
  version         int NOT NULL DEFAULT 1,         -- 记录乐观锁
  created_by      uuid NOT NULL REFERENCES users(id),
  updated_by      uuid NOT NULL REFERENCES users(id),
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  deleted_at      timestamptz
);
CREATE INDEX ix_records_list ON records (tenant_id, object_code, created_at DESC) WHERE deleted_at IS NULL;
CREATE INDEX ix_records_owner_user ON records (tenant_id, object_code, owner_user_id) WHERE deleted_at IS NULL;
CREATE INDEX ix_records_owner_org ON records (tenant_id, object_code, owner_org_id) WHERE deleted_at IS NULL;
CREATE INDEX ix_records_data_gin ON records USING gin (data jsonb_path_ops);
CREATE UNIQUE INDEX ux_records_serial ON records (tenant_id, object_code, serial_no) WHERE serial_no IS NOT NULL AND deleted_at IS NULL;

CREATE TABLE record_lines (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants(id),
  record_id       uuid NOT NULL REFERENCES records(id) ON DELETE CASCADE,
  subtable_code   text NOT NULL,
  seq             int NOT NULL,
  data            jsonb NOT NULL DEFAULT '{}'::jsonb
);
CREATE INDEX ix_record_lines_rec ON record_lines (record_id, subtable_code, seq);

CREATE TABLE record_comments (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants(id),
  record_id       uuid NOT NULL REFERENCES records(id) ON DELETE CASCADE,
  user_id         uuid NOT NULL REFERENCES users(id),
  content         text NOT NULL,
  mention_ids     uuid[] NOT NULL DEFAULT '{}',
  attachments     jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE record_histories (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants(id),
  record_id       uuid NOT NULL REFERENCES records(id) ON DELETE CASCADE,
  actor_id        uuid NOT NULL,
  action          text NOT NULL,                  -- create / update / status_change / delete
  diff_json       jsonb NOT NULL,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ix_record_histories_rec ON record_histories (record_id, created_at DESC);

CREATE TABLE flow_defs (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants(id),
  code            text NOT NULL,
  name            text NOT NULL,
  object_code     text NOT NULL,
  version         int NOT NULL DEFAULT 1,
  definition_json jsonb NOT NULL,                 -- 树形节点定义，见文档 08
  status          text NOT NULL DEFAULT 'published' CHECK (status IN ('draft', 'published', 'archived')),
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, code, version)
);
CREATE INDEX ix_flow_defs_latest ON flow_defs (tenant_id, code, version DESC);

CREATE TABLE flow_instances (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL REFERENCES tenants(id),
  flow_code        text NOT NULL,
  flow_version     int NOT NULL,                  -- 锁定发起时的流程版本
  record_id        uuid NOT NULL REFERENCES records(id),
  object_code      text NOT NULL,
  status           text NOT NULL CHECK (status IN ('running', 'approved', 'rejected', 'cancelled')),
  current_node_ids text[] NOT NULL DEFAULT '{}',
  branch_state     jsonb NOT NULL DEFAULT '{}'::jsonb, -- 并行分支汇合状态
  started_by       uuid NOT NULL REFERENCES users(id),
  started_org_id   uuid REFERENCES org_units(id),
  started_at       timestamptz NOT NULL DEFAULT now(),
  ended_at         timestamptz
);
CREATE INDEX ix_flow_inst_record ON flow_instances (record_id);
CREATE INDEX ix_flow_inst_status ON flow_instances (tenant_id, status, started_at DESC);

CREATE TABLE flow_tasks (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants(id),
  instance_id     uuid NOT NULL REFERENCES flow_instances(id) ON DELETE CASCADE,
  record_id       uuid NOT NULL REFERENCES records(id),
  node_id         text NOT NULL,
  node_name       text NOT NULL,
  assignee_id     uuid NOT NULL REFERENCES users(id),
  task_type       text NOT NULL CHECK (task_type IN ('approve', 'handle', 'cc')),
  seq             int NOT NULL DEFAULT 0,         -- 依次审批序号
  status          text NOT NULL CHECK (status IN ('waiting', 'pending', 'done', 'transferred', 'skipped', 'cancelled')),
  action          text,                           -- approve / reject / transfer / return / timeout_approve
  comment         text,
  due_at          timestamptz,
  reminded_at     timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now(),
  done_at         timestamptz
);
CREATE INDEX ix_flow_tasks_todo ON flow_tasks (tenant_id, assignee_id, status, created_at DESC);
CREATE INDEX ix_flow_tasks_inst ON flow_tasks (instance_id, node_id);
CREATE INDEX ix_flow_tasks_due ON flow_tasks (due_at) WHERE status = 'pending' AND due_at IS NOT NULL;

CREATE TABLE flow_logs (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants(id),
  instance_id     uuid NOT NULL REFERENCES flow_instances(id) ON DELETE CASCADE,
  node_id         text,
  task_id         uuid,
  actor_id        uuid,
  action          text NOT NULL,
  comment         text,
  payload         jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ix_flow_logs_inst ON flow_logs (instance_id, created_at);

CREATE TABLE flow_delegations (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants(id),
  from_user_id    uuid NOT NULL REFERENCES users(id),
  to_user_id      uuid NOT NULL REFERENCES users(id),
  flow_codes      text[] NOT NULL DEFAULT '{}',   -- 空数组表示全部流程
  start_at        timestamptz NOT NULL,
  end_at          timestamptz NOT NULL,
  enabled         boolean NOT NULL DEFAULT true
);

CREATE TABLE config_changesets (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants(id),
  title           text NOT NULL,
  reason          text,
  ops_json        jsonb NOT NULL,                 -- 原子操作数组，见文档 09
  inverse_ops     jsonb,                          -- 发布时生成的反向操作，用于撤回
  base_version    int NOT NULL,                   -- 基于的全局配置版本
  target_version  int,                            -- 发布成功后的全局配置版本
  source          text NOT NULL CHECK (source IN ('agent', 'ui', 'template', 'api', 'rollback')),
  status          text NOT NULL CHECK (status IN ('draft', 'validated', 'applied', 'rejected', 'rolled_back')),
  is_high_risk    boolean NOT NULL DEFAULT false,
  validation_json jsonb,
  impact_json     jsonb,
  conversation_id uuid,
  created_by      uuid NOT NULL REFERENCES users(id),
  created_at      timestamptz NOT NULL DEFAULT now(),
  applied_by      uuid REFERENCES users(id),
  applied_at      timestamptz
);
CREATE INDEX ix_changesets_tenant ON config_changesets (tenant_id, created_at DESC);

CREATE TABLE config_versions (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants(id),
  version         int NOT NULL,
  changeset_id    uuid NOT NULL REFERENCES config_changesets(id),
  summary         text NOT NULL,
  snapshot_s3_key text,                           -- 周期性完整快照对象键，加快回滚与导出
  created_by      uuid NOT NULL REFERENCES users(id),
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, version)
);

CREATE TABLE automations (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants(id),
  code            text NOT NULL,
  name            text NOT NULL,
  trigger_type    text NOT NULL,                  -- record.created / record.updated / flow.approved / schedule / webhook
  trigger_config  jsonb NOT NULL,
  condition_ast   jsonb,
  actions_json    jsonb NOT NULL,
  enabled         boolean NOT NULL DEFAULT true,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, code)
);

CREATE TABLE automation_runs (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants(id),
  automation_id   uuid NOT NULL REFERENCES automations(id),
  idempotency_key text NOT NULL,
  event_id        uuid,
  status          text NOT NULL CHECK (status IN ('running', 'succeeded', 'failed', 'skipped')),
  input_json      jsonb,
  output_json     jsonb,
  error_message   text,
  started_at      timestamptz NOT NULL DEFAULT now(),
  finished_at     timestamptz,
  UNIQUE (tenant_id, automation_id, idempotency_key)
);

-- 事务发件箱
CREATE TABLE domain_events (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants(id),
  event_type      text NOT NULL,
  aggregate_type  text NOT NULL,
  aggregate_id    uuid NOT NULL,
  payload         jsonb NOT NULL,
  depth           int NOT NULL DEFAULT 0,         -- 防止自动化递归死循环
  dispatched_at   timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ix_domain_events_pending ON domain_events (created_at) WHERE dispatched_at IS NULL;

CREATE TABLE notifications (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants(id),
  user_id         uuid NOT NULL REFERENCES users(id),
  category        text NOT NULL,                  -- todo / flow / record / guide / system
  title           text NOT NULL,
  card_json       jsonb NOT NULL,                 -- 统一卡片模型，见文档 11
  is_read         boolean NOT NULL DEFAULT false,
  read_at         timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ix_notifications_user ON notifications (tenant_id, user_id, is_read, created_at DESC);

CREATE TABLE notification_deliveries (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  notification_id uuid NOT NULL REFERENCES notifications(id) ON DELETE CASCADE,
  channel_type    text NOT NULL,
  status          text NOT NULL CHECK (status IN ('pending', 'sent', 'failed', 'skipped')),
  error_message   text,
  sent_at         timestamptz
);

CREATE TABLE notification_preferences (
  user_id          uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
  tenant_id        uuid NOT NULL REFERENCES tenants(id),
  channel_priority text[] NOT NULL DEFAULT '{wechat_clawbot,wecom,dingtalk,feishu,mp_weixin}',
  dnd_enabled      boolean NOT NULL DEFAULT true,
  dnd_start        text NOT NULL DEFAULT '22:00',
  dnd_end          text NOT NULL DEFAULT '07:30',
  guide_push       boolean NOT NULL DEFAULT true,
  updated_at       timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE tenant_profiles (
  tenant_id       uuid PRIMARY KEY REFERENCES tenants(id),
  profile_json    jsonb NOT NULL DEFAULT '{}'::jsonb,
  updated_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE guide_tasks (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants(id),
  code            text NOT NULL,
  module          text NOT NULL,                  -- org / iam / expense / purchase / production / report
  title           text NOT NULL,
  kind            text NOT NULL CHECK (kind IN ('setup', 'optimize')),
  priority        int NOT NULL DEFAULT 50,
  est_minutes     int NOT NULL DEFAULT 2,
  depends_on      text[] NOT NULL DEFAULT '{}',
  payload_json    jsonb NOT NULL DEFAULT '{}'::jsonb,
  evidence_json   jsonb,                          -- 优化建议的数据依据
  status          text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'in_progress', 'done', 'skipped')),
  created_at      timestamptz NOT NULL DEFAULT now(),
  done_at         timestamptz,
  UNIQUE (tenant_id, code)
);

CREATE TABLE agent_conversations (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants(id),
  user_id         uuid NOT NULL REFERENCES users(id),
  mode            text NOT NULL CHECK (mode IN ('qa', 'action', 'config')),
  channel         text NOT NULL,                  -- web / mobile / wechat_clawbot / wecom / dingtalk / feishu
  summary         text,                           -- 滚动压缩摘要
  focus_json      jsonb,                          -- 当前聚焦对象或待确认草稿
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE agent_messages (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id uuid NOT NULL REFERENCES agent_conversations(id) ON DELETE CASCADE,
  role            text NOT NULL CHECK (role IN ('user', 'assistant', 'tool')),
  content         text,
  card_json       jsonb,
  tool_calls      jsonb,
  token_usage     jsonb,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ix_agent_msgs_conv ON agent_messages (conversation_id, created_at);

CREATE TABLE kb_documents (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants(id),
  title           text NOT NULL,
  file_id         uuid NOT NULL,
  category        text NOT NULL DEFAULT 'public', -- 对应权限码 kb:read:<category>
  dept_org_id     uuid REFERENCES org_units(id),
  checksum        text NOT NULL,
  chunk_count     int NOT NULL DEFAULT 0,
  parse_status    text NOT NULL DEFAULT 'pending' CHECK (parse_status IN ('pending', 'ready', 'failed')),
  parse_error     text,
  status          text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  uploaded_by     uuid NOT NULL REFERENCES users(id),
  created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE kb_chunks (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants(id),
  doc_id          uuid NOT NULL REFERENCES kb_documents(id) ON DELETE CASCADE,
  seq             int NOT NULL,
  section_title   text NOT NULL DEFAULT '',
  content         text NOT NULL,
  tsv             tsvector,                       -- 全文检索向量
  embedding_dim   int,                            -- 当前写入向量的维度（1–2000 走 vector HNSW；2001–4000 走 halfvec 表达式 HNSW）
  embedding       vector                          -- 不锁死维度，兼容 768 / 1024 / 1536 / 3072 等主流嵌入模型
);
CREATE INDEX ix_kb_chunks_doc ON kb_chunks (doc_id, seq);
CREATE INDEX ix_kb_chunks_tsv ON kb_chunks USING gin (tsv);
-- 向量索引：客户在系统设置确认嵌入模型维度 D 后，由后台动态创建表达式 HNSW 索引：
--   · 当 D <= 2000（如 1024）：
--     CREATE INDEX CONCURRENTLY ix_kb_chunks_emb_d1024 ON kb_chunks
--       USING hnsw ((embedding::vector(1024)) vector_cosine_ops) WHERE embedding_dim = 1024;
--   · 当 2001 <= D <= 4000（如 3072，无需新增列，直接表达式强转 halfvec）：
--     CREATE INDEX CONCURRENTLY ix_kb_chunks_emb_h3072 ON kb_chunks
--       USING hnsw ((embedding::halfvec(3072)) halfvec_cosine_ops) WHERE embedding_dim = 3072;

CREATE TABLE kb_missed_queries (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id   uuid NOT NULL REFERENCES tenants(id),
  user_id     uuid NOT NULL REFERENCES users(id),
  question    text NOT NULL,
  channel     text NOT NULL,
  resolved    boolean NOT NULL DEFAULT false,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ix_kb_missed_tenant ON kb_missed_queries (tenant_id, resolved, created_at DESC);

CREATE TABLE ai_usage_logs (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id         uuid NOT NULL REFERENCES tenants(id),
  user_id           uuid,
  mode              text NOT NULL,                -- qa / action / config / embedding
  model             text NOT NULL,
  prompt_tokens     int NOT NULL DEFAULT 0,
  completion_tokens int NOT NULL DEFAULT 0,
  latency_ms        int NOT NULL DEFAULT 0,
  success           boolean NOT NULL DEFAULT true,
  created_at        timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ix_ai_usage_tenant ON ai_usage_logs (tenant_id, created_at DESC);

CREATE TABLE dashboards (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants(id),
  code            text NOT NULL,
  name            text NOT NULL,
  is_screen       boolean NOT NULL DEFAULT false, -- 是否车间大屏模式
  role_ids        uuid[] NOT NULL DEFAULT '{}',   -- 可见角色，空表示全员
  layout_json     jsonb NOT NULL,                 -- 图表组件及数据源定义
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, code)
);

CREATE TABLE installed_templates (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants(id),
  template_code   text NOT NULL,
  version         text NOT NULL,
  manifest_json   jsonb NOT NULL,
  installed_by    uuid NOT NULL REFERENCES users(id),
  installed_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, template_code)
);

CREATE TABLE files (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants(id),
  bucket          text NOT NULL,
  object_key      text NOT NULL,
  filename        text NOT NULL,
  mime_type       text NOT NULL,
  size_bytes      bigint NOT NULL,
  sha256          text NOT NULL,
  uploaded_by     uuid NOT NULL REFERENCES users(id),
  created_at      timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE audit_logs (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants(id),
  ts              timestamptz NOT NULL DEFAULT now(),
  user_id         uuid,
  channel         text,
  action          text NOT NULL,                  -- auth.login / config.apply / record.delete / ai.qa ...
  target_type     text,
  target_id       text,
  detail_json     jsonb NOT NULL DEFAULT '{}'::jsonb,
  result          text NOT NULL CHECK (result IN ('ok', 'denied', 'failed')),
  ip              text,
  trace_id        text
);
CREATE INDEX ix_audit_tenant_ts ON audit_logs (tenant_id, ts DESC);
CREATE INDEX ix_audit_user_ts ON audit_logs (tenant_id, user_id, ts DESC);
