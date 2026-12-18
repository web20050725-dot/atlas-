-- WP-33：通知群机器人配置（走变更集）与投递/重试日志表。
CREATE TABLE notify_robots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  code text NOT NULL,
  name text NOT NULL,
  channel_type text NOT NULL CHECK (channel_type IN ('wecom', 'dingtalk', 'webhook')),
  webhook_url_enc text NOT NULL,
  secret_enc text,
  categories_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  enabled boolean NOT NULL DEFAULT true,
  description text,
  created_by uuid REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX ux_notify_robots_tenant_code ON notify_robots (tenant_id, code);

CREATE TABLE notify_robot_deliveries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  robot_id uuid NOT NULL REFERENCES notify_robots(id) ON DELETE CASCADE,
  notification_id uuid REFERENCES notifications(id) ON DELETE SET NULL,
  category text NOT NULL,
  title text NOT NULL,
  card_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'sent', 'failed', 'skipped')),
  attempt_count integer NOT NULL DEFAULT 0,
  max_attempts integer NOT NULL DEFAULT 3,
  next_attempt_at timestamptz,
  sent_at timestamptz,
  error_message text,
  attempts_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ix_notify_robot_deliveries_pending
  ON notify_robot_deliveries (next_attempt_at)
  WHERE status = 'pending';
CREATE INDEX ix_notify_robot_deliveries_tenant_created
  ON notify_robot_deliveries (tenant_id, created_at DESC);

DO $$
DECLARE
  app_role text := current_setting('atlas.app_role', true);
BEGIN
  IF app_role IS NULL OR app_role = '' THEN
    app_role := 'atlas_app';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = app_role) THEN
    EXECUTE format(
      'GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE notify_robots, notify_robot_deliveries TO %I',
      app_role
    );
  END IF;
END $$;