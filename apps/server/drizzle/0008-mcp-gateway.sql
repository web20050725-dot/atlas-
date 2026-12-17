-- WP-28：双向 MCP 协议网关（MCP API Key、外部 MCP 服务注册、写草稿与调用追踪）。

CREATE TABLE mcp_api_keys (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants(id),
  name            text NOT NULL,
  key_id          text NOT NULL UNIQUE,            -- 公开标识，如 mk_live_xxx；完整令牌仅在创建时返回一次
  secret_hash     text NOT NULL,                   -- 密钥明文 SHA-256，不落库明文
  user_id         uuid NOT NULL REFERENCES users(id), -- 绑定的真实用户，继承其数据范围与字段权限
  allowed_tools   text[] NOT NULL DEFAULT '{}',    -- 工具白名单，空数组表示该用户可用全部工具
  rate_limit_rpm  int NOT NULL DEFAULT 120,
  status          text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked')),
  last_used_at    timestamptz,
  expires_at      timestamptz,
  created_by      uuid NOT NULL REFERENCES users(id),
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ix_mcp_api_keys_tenant ON mcp_api_keys (tenant_id, status);

CREATE TABLE mcp_servers (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id           uuid NOT NULL REFERENCES tenants(id),
  code                text NOT NULL,
  name                text NOT NULL,
  url                 text NOT NULL,
  transport           text NOT NULL DEFAULT 'streamable_http'
                      CHECK (transport IN ('streamable_http')),
  auth_type           text NOT NULL DEFAULT 'none'
                      CHECK (auth_type IN ('none', 'bearer', 'header')),
  auth_token_enc      text,
  auth_header_name    text,
  enabled             boolean NOT NULL DEFAULT true,
  timeout_ms          int NOT NULL DEFAULT 15000,
  tool_prefix         text,
  tools_json          jsonb NOT NULL DEFAULT '[]'::jsonb,
  last_discovered_at  timestamptz,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, code)
);

CREATE TABLE mcp_record_drafts (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants(id),
  user_id         uuid NOT NULL REFERENCES users(id),
  api_key_id      uuid,
  object_code     text NOT NULL,
  payload_json    jsonb NOT NULL DEFAULT '{}'::jsonb,
  status          text NOT NULL DEFAULT 'pending'
                  CHECK (status IN ('pending', 'processing', 'confirmed', 'failed', 'expired')),
  expires_at      timestamptz NOT NULL,
  used_at         timestamptz,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ix_mcp_record_drafts_tenant_user
  ON mcp_record_drafts (tenant_id, user_id, created_at DESC);

CREATE TABLE mcp_call_logs (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants(id),
  direction       text NOT NULL CHECK (direction IN ('inbound', 'outbound')),
  tool_name       text NOT NULL,
  server_code     text,
  user_id         uuid,
  api_key_id      uuid,
  ok              boolean NOT NULL DEFAULT true,
  duration_ms     int NOT NULL DEFAULT 0,
  error_code      text,
  trace_id        text,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ix_mcp_call_logs_tenant_created
  ON mcp_call_logs (tenant_id, created_at DESC);

-- 应用角色授权：调用日志与审计一致只追加（SELECT/INSERT），其余元数据表可读写。
DO $$
DECLARE
  app_role text := current_setting('atlas.app_role', true);
BEGIN
  IF app_role IS NULL OR app_role = '' THEN
    app_role := 'atlas_app';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = app_role) THEN
    EXECUTE format(
      'GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE mcp_api_keys, mcp_servers, mcp_record_drafts TO %I',
      app_role
    );
    EXECUTE format('REVOKE UPDATE, DELETE ON TABLE mcp_call_logs FROM %I', app_role);
    EXECUTE format('GRANT SELECT, INSERT ON TABLE mcp_call_logs TO %I', app_role);
  END IF;
END $$;