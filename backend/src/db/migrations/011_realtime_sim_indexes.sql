-- Idempotent composite & partial performance indexes for realtime outbox, simulation loop, and run stops.
-- Rollback:
--   DROP INDEX IF EXISTS idx_domain_outbox_pending_due;
--   DROP INDEX IF EXISTS idx_train_runs_active_mode_date;
--   DROP INDEX IF EXISTS idx_train_run_stops_run_station;
--   DROP INDEX IF EXISTS idx_simulation_events_created_desc;
--   DROP INDEX IF EXISTS idx_simulation_events_run_created_desc;

CREATE INDEX IF NOT EXISTS idx_domain_outbox_pending_due
  ON domain_outbox_events(status, next_attempt_at, id)
  WHERE status IN ('PENDING', 'FAILED');

CREATE INDEX IF NOT EXISTS idx_train_runs_active_mode_date
  ON train_runs(run_mode, is_running, phase, run_date);

CREATE INDEX IF NOT EXISTS idx_train_run_stops_run_station
  ON train_run_stops(train_run_id, station_id);

CREATE INDEX IF NOT EXISTS idx_simulation_events_created_desc
  ON simulation_events(created_at DESC);

CREATE INDEX IF NOT EXISTS idx_simulation_events_run_created_desc
  ON simulation_events(train_run_id, created_at DESC);
