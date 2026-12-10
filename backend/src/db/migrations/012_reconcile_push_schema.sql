-- Reconcile legacy local push table column names with 008_native_push_and_scheduled_notifications.sql
DO $$
BEGIN
  BEGIN
    ALTER TABLE device_push_tokens RENAME COLUMN token TO fcm_token;
  EXCEPTION
    WHEN undefined_column OR duplicate_column THEN NULL;
  END;

  BEGIN
    ALTER TABLE device_push_tokens RENAME COLUMN last_registered_at TO last_seen_at;
  EXCEPTION
    WHEN undefined_column OR duplicate_column THEN NULL;
  END;

  BEGIN
    ALTER TABLE push_delivery_logs ALTER COLUMN provider DROP NOT NULL;
    ALTER TABLE push_delivery_logs ALTER COLUMN provider SET DEFAULT 'FCM';
  EXCEPTION
    WHEN undefined_column THEN NULL;
  END;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS idx_push_delivery_logs_notif_status_no_device_unique
  ON push_delivery_logs(notification_id, status)
  WHERE notification_id IS NOT NULL AND device_token_id IS NULL;
