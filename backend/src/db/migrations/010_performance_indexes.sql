-- Idempotent performance indexes for high-frequency corridor, booking, and notification queries.
-- Rollback:
--   DROP INDEX IF EXISTS idx_bookings_user_state;
--   DROP INDEX IF EXISTS idx_notifications_user_unread_created;
--   DROP INDEX IF EXISTS idx_train_runs_schedule_date_mode;

CREATE INDEX IF NOT EXISTS idx_bookings_user_state
  ON bookings(user_id, journey_state, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_notifications_user_unread_created
  ON notifications(user_id, is_read, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_train_runs_schedule_date_mode
  ON train_runs(schedule_id, run_date, run_mode);
