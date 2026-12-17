-- WP-32：库存插件进阶（SKU/质量维度、调拨/形态转换、幂等流水、安全库存上下限与预警）。
ALTER TABLE inv_balances ADD COLUMN IF NOT EXISTS sku_id uuid;
ALTER TABLE inv_balances ADD COLUMN IF NOT EXISTS quality text NOT NULL DEFAULT 'good';
ALTER TABLE inv_balances DROP CONSTRAINT IF EXISTS inv_balances_tenant_id_warehouse_id_material_id_key;
ALTER TABLE inv_balances DROP CONSTRAINT IF EXISTS inv_balances_quality_check;
ALTER TABLE inv_balances
  ADD CONSTRAINT inv_balances_quality_check CHECK (quality IN ('good', 'defect'));
CREATE UNIQUE INDEX IF NOT EXISTS inv_balances_scope_unique
  ON inv_balances (
    tenant_id,
    warehouse_id,
    material_id,
    COALESCE(sku_id, '00000000-0000-0000-0000-000000000000'::uuid),
    quality
  );

ALTER TABLE inv_ledger ADD COLUMN IF NOT EXISTS sku_id uuid;
ALTER TABLE inv_ledger ADD COLUMN IF NOT EXISTS quality text NOT NULL DEFAULT 'good';
ALTER TABLE inv_ledger ADD COLUMN IF NOT EXISTS idempotency_key text;
ALTER TABLE inv_ledger DROP CONSTRAINT IF EXISTS inv_ledger_direction_check;
ALTER TABLE inv_ledger
  ADD CONSTRAINT inv_ledger_direction_check
  CHECK (direction IN ('in', 'out', 'adjust', 'transfer_out', 'transfer_in', 'convert_out', 'convert_in'));
ALTER TABLE inv_ledger DROP CONSTRAINT IF EXISTS inv_ledger_quality_check;
ALTER TABLE inv_ledger
  ADD CONSTRAINT inv_ledger_quality_check CHECK (quality IN ('good', 'defect'));
CREATE UNIQUE INDEX IF NOT EXISTS inv_ledger_tenant_idempotency_unique
  ON inv_ledger (tenant_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS ix_inv_ledger_scope
  ON inv_ledger (tenant_id, warehouse_id, material_id, sku_id, quality, created_at DESC);

CREATE TABLE IF NOT EXISTS inv_stock_limits (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL REFERENCES tenants(id),
  warehouse_id     uuid,
  material_id      uuid NOT NULL,
  sku_id           uuid,
  quality          text NOT NULL DEFAULT 'good' CHECK (quality IN ('good', 'defect')),
  min_qty          numeric(18,4),
  max_qty          numeric(18,4),
  enabled          boolean NOT NULL DEFAULT true,
  last_alert_type  text CHECK (last_alert_type IN ('low', 'high')),
  last_alert_at    timestamptz,
  created_by       uuid,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT inv_stock_limits_qty_check CHECK (
    (min_qty IS NULL OR min_qty >= 0)
    AND (max_qty IS NULL OR max_qty >= 0)
    AND (min_qty IS NULL OR max_qty IS NULL OR min_qty <= max_qty)
  )
);
CREATE UNIQUE INDEX IF NOT EXISTS inv_stock_limits_scope_unique
  ON inv_stock_limits (
    tenant_id,
    material_id,
    COALESCE(warehouse_id, '00000000-0000-0000-0000-000000000000'::uuid),
    COALESCE(sku_id, '00000000-0000-0000-0000-000000000000'::uuid),
    quality
  );
CREATE INDEX IF NOT EXISTS ix_inv_stock_limits_scope
  ON inv_stock_limits (tenant_id, material_id, quality);

DO $$
DECLARE
  app_role text := current_setting('atlas.app_role', true);
BEGIN
  IF app_role IS NULL OR app_role = '' THEN
    app_role := 'atlas_app';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = app_role) THEN
    EXECUTE format(
      'GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE inv_stock_limits TO %I',
      app_role
    );
    EXECUTE format('GRANT SELECT, INSERT ON TABLE inv_ledger TO %I', app_role);
  END IF;
END $$;