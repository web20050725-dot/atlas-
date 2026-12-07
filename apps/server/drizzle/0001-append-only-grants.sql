-- 只追加表：应用账号只允许查询与写入，不允许修改/删除历史审计与审批日志。
-- 生产环境通过 DB_APP_ROLE 配置；角色不存在时由部署脚本创建。
DO $$
DECLARE
  app_role text := current_setting('atlas.app_role', true);
BEGIN
  IF app_role IS NULL OR app_role = '' THEN
    app_role := 'atlas_app';
  END IF;

  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = app_role) THEN
    EXECUTE format('REVOKE UPDATE, DELETE ON TABLE audit_logs, flow_logs FROM %I', app_role);
    EXECUTE format('GRANT SELECT, INSERT ON TABLE audit_logs, flow_logs TO %I', app_role);
  END IF;
END $$;
