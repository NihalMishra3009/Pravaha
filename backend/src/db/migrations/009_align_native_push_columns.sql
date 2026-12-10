-- Additive alignment for existing device_push_tokens, scheduled_notifications, and push_delivery_logs tables

ALTER TABLE device_push_tokens
  ADD COLUMN IF NOT EXISTS device_model VARCHAR(120),
  ADD COLUMN IF NOT EXISTS os_version VARCHAR(40),
  ADD COLUMN IF NOT EXISTS notifications_permission_granted BOOLEAN NOT NULL DEFAULT TRUE,
  ADD COLUMN IF NOT EXISTS invalidated_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS invalidation_reason VARCHAR(120);

ALTER TABLE push_delivery_logs
  ADD COLUMN IF NOT EXISTS token_suffix VARCHAR(16),
  ADD COLUMN IF NOT EXISTS channel_id VARCHAR(40) NOT NULL DEFAULT 'journey_alerts';

CREATE UNIQUE INDEX IF NOT EXISTS idx_scheduled_notifications_user_dedupe_unique
  ON scheduled_notifications(user_id, dedupe_key);
