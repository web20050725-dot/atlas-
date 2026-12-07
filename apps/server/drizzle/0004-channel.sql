-- WP-15：OpenClaw 微信通道（扫码账户、员工绑定、消息幂等、快捷动作与 H5 短链）。
CREATE TABLE channel_accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  channel_type text NOT NULL,
  account_id text NOT NULL,
  display_name text,
  status text NOT NULL DEFAULT 'active',
  credential_ref_enc text,
  linked_at timestamptz,
  last_seen_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX ux_channel_accounts_tenant_channel_account
  ON channel_accounts (tenant_id, channel_type, account_id);

CREATE TABLE channel_login_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  channel_type text NOT NULL,
  status text NOT NULL DEFAULT 'pending',
  token_hash text NOT NULL,
  qr_enc text,
  gateway_session_key text,
  created_by uuid NOT NULL REFERENCES users(id),
  expires_at timestamptz NOT NULL,
  completed_at timestamptz,
  error_message text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX ux_channel_login_sessions_token ON channel_login_sessions (token_hash);
CREATE INDEX ix_channel_login_sessions_tenant_status
  ON channel_login_sessions (tenant_id, status);

CREATE TABLE channel_bind_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  channel_type text NOT NULL,
  account_id text NOT NULL,
  external_id text NOT NULL,
  display_name text,
  token_hash text NOT NULL,
  status text NOT NULL DEFAULT 'pending',
  attempts integer NOT NULL DEFAULT 0,
  expires_at timestamptz NOT NULL,
  verified_user_id uuid REFERENCES users(id),
  completed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX ux_channel_bind_sessions_token ON channel_bind_sessions (token_hash);
CREATE UNIQUE INDEX ux_channel_bind_sessions_active_external
  ON channel_bind_sessions (tenant_id, channel_type, account_id, external_id)
  WHERE status = 'pending';

CREATE TABLE channel_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  channel_type text NOT NULL,
  account_id text NOT NULL,
  external_message_id text NOT NULL,
  direction text NOT NULL,
  user_id uuid REFERENCES users(id),
  payload_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'received',
  error_message text,
  processed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX ux_channel_messages_external
  ON channel_messages (tenant_id, channel_type, account_id, external_message_id, direction);
CREATE INDEX ix_channel_messages_tenant_user ON channel_messages (tenant_id, user_id);

CREATE TABLE channel_pending_actions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  channel_type text NOT NULL,
  account_id text NOT NULL,
  external_id text NOT NULL,
  user_id uuid NOT NULL REFERENCES users(id),
  reply_code text NOT NULL,
  action_type text NOT NULL,
  target_type text NOT NULL,
  target_id text NOT NULL,
  message_id text,
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ix_channel_pending_actions_lookup
  ON channel_pending_actions (tenant_id, channel_type, account_id, external_id, consumed_at, created_at);

CREATE TABLE channel_deep_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  user_id uuid NOT NULL REFERENCES users(id),
  token_hash text NOT NULL,
  target_type text NOT NULL,
  target_id text NOT NULL,
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX ux_channel_deep_links_token ON channel_deep_links (token_hash);
