-- WP-24：插件生命周期与库存台账。
CREATE TABLE tenant_plugins (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants(id),
  code            text NOT NULL,
  name            text NOT NULL,
  version         text NOT NULL,
  settings_json   jsonb NOT NULL DEFAULT '{}'::jsonb,
  enabled_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, code)
);

CREATE TABLE inv_balances (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants(id),
  warehouse_id    uuid NOT NULL,
  material_id     uuid NOT NULL,
  qty             numeric(18,4) NOT NULL DEFAULT 0,
  locked_qty      numeric(18,4) NOT NULL DEFAULT 0,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, warehouse_id, material_id)
);
CREATE INDEX ix_inv_balances_tenant_warehouse
  ON inv_balances (tenant_id, warehouse_id, updated_at DESC);

CREATE TABLE inv_ledger (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id           uuid NOT NULL REFERENCES tenants(id),
  warehouse_id        uuid NOT NULL,
  material_id         uuid NOT NULL,
  direction           text NOT NULL CHECK (direction IN ('in', 'out', 'adjust')),
  qty                 numeric(18,4) NOT NULL,
  balance_after       numeric(18,4) NOT NULL,
  source_object_code  text,
  source_record_id    uuid,
  operator_user_id    uuid,
  note                text,
  created_at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ix_inv_ledger_tenant_created
  ON inv_ledger (tenant_id, created_at DESC);
CREATE INDEX ix_inv_ledger_balance
  ON inv_ledger (tenant_id, warehouse_id, material_id, created_at DESC);

-- 库存流水与审计日志一样只追加：应用角色不能修改或删除历史。
DO $$
DECLARE
  app_role text := current_setting('atlas.app_role', true);
BEGIN
  IF app_role IS NULL OR app_role = '' THEN
    app_role := 'atlas_app';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = app_role) THEN
    EXECUTE format('REVOKE UPDATE, DELETE ON TABLE inv_ledger FROM %I', app_role);
    EXECUTE format('GRANT SELECT, INSERT ON TABLE inv_ledger TO %I', app_role);
  END IF;
END $$;
