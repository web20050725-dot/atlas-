-- WP-14：变更集增加内部元数据，用于模板安装/升级/卸载在发布事务内原子写入 installed_templates。
ALTER TABLE config_changesets
  ADD COLUMN metadata_json jsonb NOT NULL DEFAULT '{}'::jsonb;
