-- WP-44 / 智能体实战训练修复：
-- 1. 放宽 agent_action_drafts.intent 约束，支持审批/驳回二次确认草稿（approve / reject）；
-- 2. 放宽 agent_action_drafts.status 约束，支持用户主动取消草稿（cancelled）。

ALTER TABLE agent_action_drafts
  DROP CONSTRAINT IF EXISTS agent_action_drafts_intent_check;

ALTER TABLE agent_action_drafts
  ADD CONSTRAINT agent_action_drafts_intent_check
  CHECK (intent IN ('create_record', 'approve', 'reject'));

ALTER TABLE agent_action_drafts
  DROP CONSTRAINT IF EXISTS agent_action_drafts_status_check;

ALTER TABLE agent_action_drafts
  ADD CONSTRAINT agent_action_drafts_status_check
  CHECK (status IN ('pending', 'processing', 'confirmed', 'failed', 'expired', 'cancelled'));
