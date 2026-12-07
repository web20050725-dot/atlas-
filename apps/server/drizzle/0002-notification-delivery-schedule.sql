-- WP-12：通知投递增加延迟调度与尝试次数，支持免打扰时段延迟发送与路由审计。
ALTER TABLE notification_deliveries
  ADD COLUMN next_attempt_at timestamptz,
  ADD COLUMN attempt_count int NOT NULL DEFAULT 0;

CREATE INDEX ix_notification_deliveries_pending
  ON notification_deliveries (next_attempt_at)
  WHERE status = 'pending';
