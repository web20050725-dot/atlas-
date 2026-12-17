-- WP-29：AI 运行时进阶（Agent 全链路追踪、对外访客 AI 客服配置与访问日志）。

CREATE TABLE agent_runs (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants(id),
  user_id         uuid REFERENCES users(id),
  conversation_id uuid,
  message_id      uuid,
  mode            text NOT NULL,
  channel         text NOT NULL DEFAULT 'web',
  status          text NOT NULL DEFAULT 'running'
                  CHECK (status IN ('running', 'succeeded', 'failed', 'degraded')),
  input_summary   text,
  steps_json      jsonb NOT NULL DEFAULT '[]'::jsonb,
  model           text,
  failover_used   boolean NOT NULL DEFAULT false,
  tool_call_count int NOT NULL DEFAULT 0,
  prompt_tokens   int NOT NULL DEFAULT 0,
  completion_tokens int NOT NULL DEFAULT 0,
  latency_ms      int NOT NULL DEFAULT 0,
  error_code      text,
  error_message   text,
  trace_id        text,
  created_at      timestamptz NOT NULL DEFAULT now(),
  finished_at     timestamptz
);
CREATE INDEX ix_agent_runs_tenant_created ON agent_runs (tenant_id, created_at DESC);
CREATE INDEX ix_agent_runs_tenant_mode_status ON agent_runs (tenant_id, mode, status);

CREATE TABLE guest_support_configs (
  tenant_id        uuid PRIMARY KEY REFERENCES tenants(id),
  share_key        text NOT NULL,
  enabled          boolean NOT NULL DEFAULT false,
  title            text NOT NULL DEFAULT '在线客服',
  welcome          text NOT NULL DEFAULT '您好，我是 Atlas 在线客服，请问有什么可以帮您？',
  rate_limit_rpm   int NOT NULL DEFAULT 20,
  blocked_words    text[] NOT NULL DEFAULT '{}',
  updated_by       uuid REFERENCES users(id),
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX guest_support_configs_share_key_unique ON guest_support_configs (share_key);

CREATE TABLE guest_support_logs (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants(id),
  share_key       text NOT NULL,
  visitor_id      text,
  ip              text,
  question        text NOT NULL,
  answer          text,
  citations_json  jsonb NOT NULL DEFAULT '[]'::jsonb,
  blocked         boolean NOT NULL DEFAULT false,
  block_reason    text,
  hit_count       int NOT NULL DEFAULT 0,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ix_guest_support_logs_tenant_created ON guest_support_logs (tenant_id, created_at DESC);
CREATE INDEX ix_guest_support_logs_key_created ON guest_support_logs (share_key, created_at DESC);

-- 应用角色授权：运行追踪与客服配置可读写，访客日志与 MCP 调用日志一致只允许追加。
DO $$
DECLARE
  app_role text := current_setting('atlas.app_role', true);
BEGIN
  IF app_role IS NULL OR app_role = '' THEN
    app_role := 'atlas_app';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = app_role) THEN
    EXECUTE format(
      'GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE agent_runs, guest_support_configs TO %I',
      app_role
    );
    EXECUTE format('REVOKE UPDATE, DELETE ON TABLE guest_support_logs FROM %I', app_role);
    EXECUTE format('GRANT SELECT, INSERT ON TABLE guest_support_logs TO %I', app_role);
  END IF;
END $$;