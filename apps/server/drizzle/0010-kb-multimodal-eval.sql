-- WP-30：多模态知识库（OCR 回填、图片分片元数据）与 RAG 自动化评测。

ALTER TABLE kb_documents
  ADD COLUMN IF NOT EXISTS ocr_status text NOT NULL DEFAULT 'none',
  ADD COLUMN IF NOT EXISTS metadata_json jsonb NOT NULL DEFAULT '{}'::jsonb;

ALTER TABLE kb_chunks
  ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'text',
  ADD COLUMN IF NOT EXISTS metadata_json jsonb NOT NULL DEFAULT '{}'::jsonb;

CREATE INDEX IF NOT EXISTS ix_kb_chunks_doc_kind ON kb_chunks (doc_id, kind);

CREATE TABLE IF NOT EXISTS kb_eval_cases (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id          uuid NOT NULL REFERENCES tenants(id),
  question           text NOT NULL,
  expected_doc_ids   text[] NOT NULL DEFAULT '{}',
  expected_keywords  text[] NOT NULL DEFAULT '{}',
  top_k              int NOT NULL DEFAULT 6,
  created_by         uuid NOT NULL REFERENCES users(id),
  created_at         timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_kb_eval_cases_tenant_created ON kb_eval_cases (tenant_id, created_at DESC);

CREATE TABLE IF NOT EXISTS kb_eval_runs (
  id                       uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id                uuid NOT NULL REFERENCES tenants(id),
  status                   text NOT NULL DEFAULT 'succeeded',
  total_cases              int NOT NULL DEFAULT 0,
  hit_count                int NOT NULL DEFAULT 0,
  recall_at_k              text NOT NULL DEFAULT '0',
  citation_compliance_rate text NOT NULL DEFAULT '0',
  avg_latency_ms           int NOT NULL DEFAULT 0,
  report_json              jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_by               uuid REFERENCES users(id),
  created_at               timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ix_kb_eval_runs_tenant_created ON kb_eval_runs (tenant_id, created_at DESC);

DO $$
DECLARE
  app_role text := current_setting('atlas.app_role', true);
BEGIN
  IF app_role IS NULL OR app_role = '' THEN
    app_role := 'atlas_app';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = app_role) THEN
    EXECUTE format(
      'GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE kb_eval_cases, kb_eval_runs TO %I',
      app_role
    );
  END IF;
END $$;