-- WP-34：协同办公基础套件（公告、汇报、日程、轻量项目看板、文档库与安全预览）。
CREATE TABLE collab_announcements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  title text NOT NULL,
  content text NOT NULL,
  pinned boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'published' CHECK (status IN ('published', 'archived')),
  target_all boolean NOT NULL DEFAULT false,
  target_org_ids uuid[] NOT NULL DEFAULT '{}'::uuid[],
  published_by uuid NOT NULL REFERENCES users(id),
  published_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ix_collab_announcements_tenant_published ON collab_announcements (tenant_id, published_at DESC);

CREATE TABLE collab_announcement_recipients (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  announcement_id uuid NOT NULL REFERENCES collab_announcements(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX ux_collab_announcement_recipients ON collab_announcement_recipients (announcement_id, user_id);

CREATE TABLE collab_announcement_reads (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  announcement_id uuid NOT NULL REFERENCES collab_announcements(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id),
  read_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX ux_collab_announcement_reads ON collab_announcement_reads (announcement_id, user_id);

CREATE TABLE collab_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  template_code text NOT NULL CHECK (template_code IN ('daily', 'weekly', 'monthly', 'shift')),
  title text NOT NULL,
  content text NOT NULL,
  data_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  report_date date NOT NULL,
  author_id uuid NOT NULL REFERENCES users(id),
  org_unit_id uuid REFERENCES org_units(id),
  status text NOT NULL DEFAULT 'submitted' CHECK (status IN ('submitted', 'reviewed')),
  submitted_at timestamptz NOT NULL DEFAULT now(),
  reviewer_id uuid REFERENCES users(id),
  reviewed_at timestamptz,
  review_comment text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX ux_collab_reports_author_template_date ON collab_reports (tenant_id, author_id, template_code, report_date);
CREATE INDEX ix_collab_reports_tenant_date ON collab_reports (tenant_id, report_date DESC);

CREATE TABLE collab_report_comments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  report_id uuid NOT NULL REFERENCES collab_reports(id) ON DELETE CASCADE,
  author_id uuid NOT NULL REFERENCES users(id),
  content text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ix_collab_report_comments_report ON collab_report_comments (report_id, created_at);

CREATE TABLE collab_leave_days (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  user_id uuid NOT NULL REFERENCES users(id),
  leave_date date NOT NULL,
  reason text,
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX ux_collab_leave_days ON collab_leave_days (tenant_id, user_id, leave_date);

CREATE TABLE collab_report_reminders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  user_id uuid NOT NULL REFERENCES users(id),
  report_date date NOT NULL,
  template_code text NOT NULL,
  sent_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX ux_collab_report_reminders ON collab_report_reminders (tenant_id, user_id, report_date, template_code);

CREATE TABLE collab_schedules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  title text NOT NULL,
  description text NOT NULL DEFAULT '',
  location text,
  start_at timestamptz NOT NULL,
  end_at timestamptz NOT NULL,
  all_day boolean NOT NULL DEFAULT false,
  organizer_id uuid NOT NULL REFERENCES users(id),
  recurrence_rule text,
  reminder_minutes integer CHECK (reminder_minutes IS NULL OR (reminder_minutes >= 0 AND reminder_minutes <= 10080)),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ix_collab_schedules_tenant_start ON collab_schedules (tenant_id, start_at);

CREATE TABLE collab_schedule_participants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  schedule_id uuid NOT NULL REFERENCES collab_schedules(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX ux_collab_schedule_participants ON collab_schedule_participants (schedule_id, user_id);

CREATE TABLE collab_schedule_completions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  schedule_id uuid NOT NULL REFERENCES collab_schedules(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id),
  occurrence_start_at timestamptz NOT NULL,
  completed_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX ux_collab_schedule_completions ON collab_schedule_completions (schedule_id, user_id, occurrence_start_at);

CREATE TABLE collab_schedule_reminders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  schedule_id uuid NOT NULL REFERENCES collab_schedules(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES users(id),
  occurrence_start_at timestamptz NOT NULL,
  sent_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX ux_collab_schedule_reminders ON collab_schedule_reminders (schedule_id, user_id, occurrence_start_at);

CREATE TABLE collab_projects (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  code text NOT NULL,
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  owner_id uuid NOT NULL REFERENCES users(id),
  start_date date,
  end_date date,
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX ux_collab_projects_tenant_code ON collab_projects (tenant_id, code);

CREATE TABLE collab_project_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  project_id uuid NOT NULL REFERENCES collab_projects(id) ON DELETE CASCADE,
  name text NOT NULL,
  start_date date,
  end_date date,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'done')),
  sort integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ix_collab_project_versions_project ON collab_project_versions (project_id, sort);

CREATE TABLE collab_tasks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  project_id uuid NOT NULL REFERENCES collab_projects(id) ON DELETE CASCADE,
  version_id uuid REFERENCES collab_project_versions(id) ON DELETE SET NULL,
  title text NOT NULL,
  description text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'todo' CHECK (status IN ('todo', 'in_progress', 'review', 'done')),
  priority text NOT NULL DEFAULT 'medium' CHECK (priority IN ('low', 'medium', 'high', 'urgent')),
  assignee_id uuid REFERENCES users(id),
  creator_id uuid NOT NULL REFERENCES users(id),
  due_date date,
  sort integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ix_collab_tasks_project_status ON collab_tasks (project_id, status, sort);

CREATE TABLE collab_task_comments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  task_id uuid NOT NULL REFERENCES collab_tasks(id) ON DELETE CASCADE,
  author_id uuid NOT NULL REFERENCES users(id),
  content text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ix_collab_task_comments_task ON collab_task_comments (task_id, created_at);

CREATE TABLE collab_project_activities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  project_id uuid NOT NULL REFERENCES collab_projects(id) ON DELETE CASCADE,
  task_id uuid REFERENCES collab_tasks(id) ON DELETE SET NULL,
  actor_id uuid NOT NULL REFERENCES users(id),
  action text NOT NULL,
  detail_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ix_collab_project_activities_project ON collab_project_activities (project_id, created_at DESC);

CREATE TABLE collab_doc_spaces (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  name text NOT NULL,
  description text NOT NULL DEFAULT '',
  owner_id uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE collab_doc_folders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  space_id uuid NOT NULL REFERENCES collab_doc_spaces(id) ON DELETE CASCADE,
  parent_id uuid REFERENCES collab_doc_folders(id) ON DELETE CASCADE,
  name text NOT NULL,
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ix_collab_doc_folders_space ON collab_doc_folders (space_id, parent_id);

CREATE TABLE collab_doc_permissions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  folder_id uuid NOT NULL REFERENCES collab_doc_folders(id) ON DELETE CASCADE,
  subject_type text NOT NULL CHECK (subject_type IN ('user', 'org_unit', 'all')),
  subject_id uuid,
  access text NOT NULL DEFAULT 'read' CHECK (access IN ('read', 'write')),
  include_sub_org boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (subject_type = 'all' OR subject_id IS NOT NULL)
);
CREATE INDEX ix_collab_doc_permissions_folder ON collab_doc_permissions (folder_id);

CREATE TABLE collab_doc_documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  space_id uuid NOT NULL REFERENCES collab_doc_spaces(id) ON DELETE CASCADE,
  folder_id uuid NOT NULL REFERENCES collab_doc_folders(id) ON DELETE CASCADE,
  title text NOT NULL,
  file_id uuid NOT NULL REFERENCES files(id),
  filename text NOT NULL,
  mime_type text NOT NULL,
  size_bytes bigint NOT NULL,
  version integer NOT NULL DEFAULT 1,
  uploaded_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ix_collab_doc_documents_folder ON collab_doc_documents (folder_id, updated_at DESC);

CREATE TABLE collab_doc_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  document_id uuid NOT NULL REFERENCES collab_doc_documents(id) ON DELETE CASCADE,
  version integer NOT NULL,
  file_id uuid NOT NULL REFERENCES files(id),
  filename text NOT NULL,
  mime_type text NOT NULL,
  size_bytes bigint NOT NULL,
  sha256 text NOT NULL,
  change_note text,
  uploaded_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX ux_collab_doc_versions ON collab_doc_versions (document_id, version);

CREATE TABLE collab_doc_shares (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  document_id uuid NOT NULL REFERENCES collab_doc_documents(id) ON DELETE CASCADE,
  token_hash text NOT NULL,
  expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  created_by uuid NOT NULL REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX ux_collab_doc_shares_token_hash ON collab_doc_shares (token_hash);
CREATE INDEX ix_collab_doc_shares_document ON collab_doc_shares (document_id, created_at DESC);

DO $$
DECLARE
  app_role text := current_setting('atlas.app_role', true);
BEGIN
  IF app_role IS NULL OR app_role = '' THEN
    app_role := 'atlas_app';
  END IF;
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = app_role) THEN
    EXECUTE format(
      'GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE collab_announcements, collab_announcement_recipients, collab_announcement_reads, collab_reports, collab_report_comments, collab_leave_days, collab_report_reminders, collab_schedules, collab_schedule_participants, collab_schedule_completions, collab_schedule_reminders, collab_projects, collab_project_versions, collab_tasks, collab_task_comments, collab_project_activities, collab_doc_spaces, collab_doc_folders, collab_doc_permissions, collab_doc_documents, collab_doc_versions, collab_doc_shares TO %I',
      app_role
    );
  END IF;
END $$;