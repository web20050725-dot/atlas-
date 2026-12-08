-- WP-21：对话办事草稿（15 分钟有效，确认后真实落库）。
CREATE TABLE agent_action_drafts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES tenants(id),
  user_id uuid NOT NULL REFERENCES users(id),
  conversation_id uuid NOT NULL REFERENCES agent_conversations(id) ON DELETE CASCADE,
  intent text NOT NULL CHECK (intent IN ('create_record')),
  object_code text NOT NULL,
  payload_json jsonb NOT NULL,
  card_json jsonb NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'processing', 'confirmed', 'failed', 'expired')),
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ix_agent_action_drafts_user
  ON agent_action_drafts (tenant_id, user_id, status, expires_at DESC);
CREATE INDEX ix_agent_action_drafts_conversation
  ON agent_action_drafts (conversation_id, created_at DESC);
