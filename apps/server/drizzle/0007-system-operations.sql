-- WP-25：备份归档索引与在线升级任务状态。
-- 备份文件、升级包和主机凭据均存放在 Atlas 数据目录之外，不进入业务表。

CREATE TABLE backup_records (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants(id),
  filename        text NOT NULL,
  size_bytes      bigint NOT NULL,
  sha256          text NOT NULL,
  status          text NOT NULL DEFAULT 'completed'
                  CHECK (status IN ('running', 'completed', 'failed')),
  error_message   text,
  created_by      uuid,
  created_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ix_backup_records_tenant_created
  ON backup_records (tenant_id, created_at DESC);

CREATE TABLE upgrade_jobs (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id       uuid NOT NULL REFERENCES tenants(id),
  upload_id       text NOT NULL,
  package_path    text NOT NULL,
  version         text,
  status          text NOT NULL DEFAULT 'queued'
                  CHECK (status IN ('queued', 'running', 'succeeded', 'failed', 'rolled_back')),
  stage           text NOT NULL DEFAULT 'queued',
  message         text,
  created_by      uuid,
  created_at      timestamptz NOT NULL DEFAULT now(),
  updated_at      timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ix_upgrade_jobs_tenant_created
  ON upgrade_jobs (tenant_id, created_at DESC);

-- 运维元数据表允许应用账号读写（备份保留清理需要删除归档记录）。
DO $$
DECLARE
  app_role text := current_setting('atlas.app_role', true);
BEGIN
  IF app_role IS NULL OR app_role = '' THEN
    app_role := 'atlas_app';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = app_role) THEN
    EXECUTE format(
      'GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE backup_records, upgrade_jobs TO %I',
      app_role
    );
  END IF;
END $$;
