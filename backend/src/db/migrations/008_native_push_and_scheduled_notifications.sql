-- Native Android FCM Device Tokens, Persistent Scheduled Notifications & Idempotent Push Delivery Logs

CREATE TABLE IF NOT EXISTS device_push_tokens (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  fcm_token TEXT NOT NULL UNIQUE,
  platform VARCHAR(20) NOT NULL DEFAULT 'android' CHECK (platform IN ('android', 'ios', 'web')),
  device_model VARCHAR(120),
  os_version VARCHAR(40),
  app_version VARCHAR(40),
  notifications_permission_granted BOOLEAN NOT NULL DEFAULT TRUE,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  invalidated_at TIMESTAMPTZ,
  invalidation_reason VARCHAR(120),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_device_push_tokens_user_active
  ON device_push_tokens(user_id, is_active)
  WHERE is_active = TRUE;

CREATE TABLE IF NOT EXISTS scheduled_notifications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  booking_id UUID NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
  train_id INT REFERENCES trains(id) ON DELETE CASCADE,
  train_run_id INT REFERENCES train_runs(id) ON DELETE CASCADE,
  event_type VARCHAR(60) NOT NULL,
  scheduled_for TIMESTAMPTZ NOT NULL,
  status VARCHAR(24) NOT NULL DEFAULT 'PENDING'
    CHECK (status IN ('PENDING', 'DISPATCHED', 'CANCELLED', 'FAILED')),
  dedupe_key VARCHAR(200) NOT NULL UNIQUE,
  title VARCHAR(180) NOT NULL,
  body TEXT NOT NULL,
  priority VARCHAR(20) NOT NULL DEFAULT 'HIGH'
    CHECK (priority IN ('LOW', 'NORMAL', 'HIGH', 'CRITICAL')),
  template_key VARCHAR(80),
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  action_type VARCHAR(40),
  action_label_key VARCHAR(80),
  action_params JSONB,
  attempts INT NOT NULL DEFAULT 0,
  last_error TEXT,
  dispatched_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_scheduled_notifications_due
  ON scheduled_notifications(status, scheduled_for)
  WHERE status = 'PENDING';

CREATE INDEX IF NOT EXISTS idx_scheduled_notifications_booking
  ON scheduled_notifications(booking_id);

CREATE TABLE IF NOT EXISTS push_delivery_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  notification_id UUID REFERENCES notifications(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  device_token_id UUID REFERENCES device_push_tokens(id) ON DELETE SET NULL,
  token_suffix VARCHAR(16),
  channel_id VARCHAR(40) NOT NULL,
  status VARCHAR(40) NOT NULL
    CHECK (status IN ('SENT', 'FAILED', 'SKIPPED_UNCONFIGURED', 'SKIPPED_NO_TOKENS', 'INVALID_TOKEN', 'SKIPPED_DUPLICATE')),
  provider_message_id VARCHAR(180),
  error_code VARCHAR(80),
  error_message TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_push_delivery_logs_notif_device_unique
  ON push_delivery_logs(notification_id, device_token_id)
  WHERE notification_id IS NOT NULL AND device_token_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_push_delivery_logs_user_created
  ON push_delivery_logs(user_id, created_at DESC);
