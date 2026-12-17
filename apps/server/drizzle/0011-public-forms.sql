-- WP-31：受控公开表单、直属下级数据范围与字段掩码约束扩展。

ALTER TABLE role_data_scopes DROP CONSTRAINT IF EXISTS role_data_scopes_scope_type_check;
ALTER TABLE role_data_scopes
  ADD CONSTRAINT role_data_scopes_scope_type_check
  CHECK (scope_type IN ('self', 'dept', 'dept_sub', 'orgs', 'all', 'custom', 'direct_subordinate'));

ALTER TABLE role_field_perms DROP CONSTRAINT IF EXISTS role_field_perms_access_check;
ALTER TABLE role_field_perms
  ADD CONSTRAINT role_field_perms_access_check
  CHECK (access IN ('hidden', 'masked', 'read', 'write'));

CREATE TABLE IF NOT EXISTS public_forms (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id        uuid NOT NULL REFERENCES tenants(id),
  code             text NOT NULL,
  name             text NOT NULL,
  object_code      text NOT NULL,
  share_key        text NOT NULL,
  enabled          boolean NOT NULL DEFAULT true,
  fields_json      jsonb NOT NULL DEFAULT '[]'::jsonb,
  config_json      jsonb NOT NULL DEFAULT '{}'::jsonb,
  password_hash    text,
  expires_at       timestamptz,
  max_submissions  int,
  submitted_count  int NOT NULL DEFAULT 0,
  created_by       uuid NOT NULL REFERENCES users(id),
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS public_forms_tenant_code_unique ON public_forms (tenant_id, code);
CREATE UNIQUE INDEX IF NOT EXISTS public_forms_share_key_unique ON public_forms (share_key);
CREATE INDEX IF NOT EXISTS ix_public_forms_tenant_object ON public_forms (tenant_id, object_code);

DO $$
DECLARE
  app_role text := current_setting('atlas.app_role', true);
BEGIN
  IF app_role IS NULL OR app_role = '' THEN
    app_role := 'atlas_app';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = app_role) THEN
    EXECUTE format(
      'GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public_forms TO %I',
      app_role
    );
  END IF;
END $$;