-- WP-36：HR 考勤排班、假期余额与绩效考核业务包。
-- hr_leave_ledger 为只追加假期余额账本：应用运行时角色仅授予 SELECT/INSERT，
-- 并由触发器拒绝 UPDATE/DELETE，余额变动通过插入流水记录。
CREATE TABLE hr_leave_ledger (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  balance_id uuid NOT NULL,
  employee_id uuid NOT NULL REFERENCES users(id),
  leave_type_id uuid NOT NULL,
  request_id uuid,
  entry_type text NOT NULL CHECK (entry_type IN ('grant', 'adjust', 'deduct', 'refund')),
  change_days numeric(10, 2) NOT NULL CHECK (change_days <> 0),
  balance_after numeric(10, 2) NOT NULL CHECK (balance_after >= 0),
  reason text,
  actor_id uuid REFERENCES users(id),
  detail_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX ix_hr_leave_ledger_balance ON hr_leave_ledger (tenant_id, balance_id, created_at DESC);
CREATE INDEX ix_hr_leave_ledger_employee ON hr_leave_ledger (tenant_id, employee_id, created_at DESC);
-- 同一审批单同一类型流水只能写入一次，保证审批通过回调幂等。
CREATE UNIQUE INDEX ux_hr_leave_ledger_request
  ON hr_leave_ledger (tenant_id, request_id, entry_type)
  WHERE request_id IS NOT NULL;

CREATE OR REPLACE FUNCTION hr_leave_ledger_append_only() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'hr_leave_ledger 为只追加账本，禁止 UPDATE/DELETE';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER trg_hr_leave_ledger_append_only
  BEFORE UPDATE OR DELETE ON hr_leave_ledger
  FOR EACH ROW EXECUTE FUNCTION hr_leave_ledger_append_only();

DO $$
DECLARE
  app_role text := current_setting('atlas.app_role', true);
BEGIN
  IF app_role IS NULL OR app_role = '' THEN
    app_role := 'atlas_app';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = app_role) THEN
    EXECUTE format('REVOKE UPDATE, DELETE ON TABLE hr_leave_ledger FROM %I', app_role);
    EXECUTE format('GRANT SELECT, INSERT ON TABLE hr_leave_ledger TO %I', app_role);
  END IF;
END $$;