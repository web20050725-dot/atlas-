-- WP-35：轻量化 CRM 业务包（plugin_crm 公海流转、线索转化与跟进提醒台账）。
CREATE TABLE crm_pool_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  record_id uuid NOT NULL,
  action text NOT NULL CHECK (action IN ('claim', 'release', 'recycle', 'convert')),
  from_user_id uuid REFERENCES users(id),
  to_user_id uuid REFERENCES users(id),
  actor_id uuid REFERENCES users(id),
  reason text,
  detail_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ix_crm_pool_logs_tenant_created ON crm_pool_logs (tenant_id, created_at DESC);
CREATE INDEX ix_crm_pool_logs_record ON crm_pool_logs (tenant_id, record_id, created_at DESC);

CREATE TABLE crm_lead_conversions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  lead_id uuid NOT NULL,
  customer_id uuid NOT NULL,
  contact_id uuid,
  opportunity_id uuid,
  converted_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX ux_crm_lead_conversions_lead ON crm_lead_conversions (tenant_id, lead_id);

CREATE TABLE crm_followup_reminders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  followup_id uuid NOT NULL,
  user_id uuid NOT NULL REFERENCES users(id),
  remind_at timestamptz NOT NULL,
  sent_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX ux_crm_followup_reminders_followup ON crm_followup_reminders (tenant_id, followup_id);
CREATE INDEX ix_crm_followup_reminders_due ON crm_followup_reminders (tenant_id, remind_at);

DO $$
DECLARE
  app_role text := current_setting('atlas.app_role', true);
BEGIN
  IF app_role IS NULL OR app_role = '' THEN
    app_role := 'atlas_app';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = app_role) THEN
    EXECUTE format(
      'GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE crm_pool_logs, crm_lead_conversions, crm_followup_reminders TO %I',
      app_role
    );
  END IF;
END $$;