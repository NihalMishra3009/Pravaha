import {
  BoardingStatus,
  Direction,
  RailwayRunSnapshot,
  RunMode,
  SimulationClockDto,
  SimulationStateSnapshot,
  StopBoardingWindow,
  StopStatus,
  TrainPhase,
  TrainRunStopSnapshot,
} from '@pravaha/contracts';
import { PoolClient } from 'pg';
import { env } from '../../config/env';
import { pool, query, withTransactionRetry } from '../../db/pool';
import { enqueueOutboxEvent } from '../../realtime/outbox';
import {
  emitClockUpdate,
  emitScheduleTelemetry,
  nextRealtimeSeq,
} from '../../realtime/socketServer';
import { computeRunGeoPosition } from './geoKinematics';
import {
  ensureTrainRunInTx,
  formatDateOnly,
  getEnvironmentActiveDate,
  TrainRunRecord,
  TrainRunStopRecord,
} from './trainRunStore';

export interface RunScopeOptions {
  runDate?: string;
  runMode?: RunMode;
  trainRunId?: number;
  stopSequence?: number;
  stationCode?: string;
}

interface JoinedRunRow extends TrainRunRecord {
  train_number: string;
  train_name: string;
  duration_minutes: number;
  direction?: Direction;
  origin_code?: string;
  destination_code?: string;
  total_distance_km?: number | string;
  clock_is_running?: boolean | null;
  clock_version?: string | number | null;
}

interface ClockRow {
  environment: RunMode;
  active_run_date: string | Date;
  sim_minutes_since_midnight: string;
  speed_multiplier: number;
  is_running: boolean;
  last_wall_tick_at: Date;
  version: string;
  updated_at: Date;
}

function toClockDto(row: ClockRow): SimulationClockDto {
  return {
    environment: row.environment,
    activeRunDate: formatDateOnly(row.active_run_date),
    simMinutesSinceMidnight: Number(row.sim_minutes_since_midnight),
    speedMultiplier: row.speed_multiplier,
    isRunning: row.is_running,
    version: parseInt(row.version, 10),
    updatedAt: row.updated_at.toISOString(),
  };
}

function toStopSnapshot(row: TrainRunStopRecord): TrainRunStopSnapshot {
  return {
    id: row.id,
    stopSequence: row.stop_sequence,
    stationId: row.station_id,
    stationCode: row.station_code,
    stationName: row.station_name,
    scheduledArrivalMin: row.scheduled_arrival_min,
    scheduledDepartureMin: row.scheduled_departure_min,
    estimatedArrivalMin: row.estimated_arrival_min,
    estimatedDepartureMin: row.estimated_departure_min,
    actualArrivalMin: row.actual_arrival_min !== null ? Number(row.actual_arrival_min) : null,
    actualDepartureMin: row.actual_departure_min !== null ? Number(row.actual_departure_min) : null,
    assignedPlatform: row.assigned_platform,
    assignedGate: row.assigned_gate,
    boardingWindowStatus: row.boarding_window_status,
    stopStatus: row.stop_status,
    distanceKm: Number(row.distance_km),
  };
}

function toRunSnapshot(row: JoinedRunRow, stops?: TrainRunStopSnapshot[]): RailwayRunSnapshot {
  const progressRatio = Number(row.progress_ratio);
  const currentKm = Number(row.current_km);
  const geo = computeRunGeoPosition({
    stops,
    originCode: row.origin_code,
    destinationCode: row.destination_code,
    direction: row.direction,
    totalDistanceKm:
      row.total_distance_km !== undefined ? Number(row.total_distance_km) : undefined,
    progressRatio,
    currentKm,
    phase: row.phase,
  });

  return {
    trainRunId: parseInt(String(row.id), 10),
    scheduleId: row.schedule_id,
    trainId: row.train_id,
    trainNumber: row.train_number,
    trainName: row.train_name,
    runDate: formatDateOnly(row.run_date),
    runMode: row.run_mode,
    originCode: geo.originCode,
    destinationCode: geo.destinationCode,
    direction: geo.direction,
    totalDistanceKm: geo.totalDistanceKm,
    isRunning: row.is_running,
    speedMultiplier: row.speed_multiplier,
    elapsedSimMinutes: Number(row.elapsed_sim_minutes),
    progressRatio,
    currentKm,
    currentSpeedKmh: row.is_running ? row.current_speed_kmh : 0,
    currentStationCode: row.current_station_code,
    nextStationCode: row.next_station_code,
    currentLatitude: geo.currentLatitude,
    currentLongitude: geo.currentLongitude,
    headingDeg: geo.headingDeg,
    etaNextStationMin: Number(row.eta_next_station_min),
    etaDestinationMin: Number(row.eta_destination_min),
    delayMinutes: row.delay_minutes,
    activePlatform: row.active_platform,
    boardingStatus: row.boarding_status as BoardingStatus,
    phase: row.phase,
    ...(row.clock_is_running !== undefined && row.clock_is_running !== null
      ? { clockIsRunning: Boolean(row.clock_is_running) }
      : {}),
    ...(row.clock_version !== undefined && row.clock_version !== null
      ? { clockVersion: parseInt(String(row.clock_version), 10) }
      : {}),
    eventSeq: nextRealtimeSeq(),
    telemetrySource: row.telemetry_source ?? 'VIRTUAL_ENGINE',
    isSimulated: (row.telemetry_source ?? 'VIRTUAL_ENGINE') === 'VIRTUAL_ENGINE',
    ...(stops ? { stops } : {}),
    updatedAt: row.updated_at.toISOString(),
  };
}

/**
 * Virtual Railway Engine v2:
 * - Owns `simulation_clock`, `train_runs`, `train_run_stops`, and `simulation_events` ONLY.
 * - Never directly mutates `bookings`, `tickets`, or `notifications`; emits transactional outbox events.
 * - Evaluates all intermediate station arrival/dwell/departure milestones across arbitrary step deltas.
 */
export class TrainSimulatorEngine {
  private timer: NodeJS.Timeout | null = null;
  private isTicking = false;

  startLoop(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.tickAllRunning();
    }, env.simulatorTickMs);
  }

  stopLoop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  // ---------- Clock Management ----------

  async getClock(environment: RunMode = 'SANDBOX'): Promise<SimulationClockDto> {
    const res = await query<ClockRow>('SELECT * FROM simulation_clock WHERE environment = $1', [environment]);
    if (res.rowCount === 0) {
      const created = await query<ClockRow>(
        `INSERT INTO simulation_clock (environment, active_run_date, sim_minutes_since_midnight, speed_multiplier, is_running)
         VALUES ($1, CURRENT_DATE, 360, 120, FALSE)
         ON CONFLICT (environment) DO UPDATE SET updated_at = NOW()
         RETURNING *`,
        [environment]
      );
      return toClockDto(created.rows[0]);
    }
    return toClockDto(res.rows[0]);
  }

  async startClock(params: {
    environment?: RunMode;
    activeRunDate?: string;
    speedMultiplier?: number;
    simMinutesSinceMidnight?: number;
  }): Promise<SimulationClockDto> {
    const envMode: RunMode = params.environment ?? 'SANDBOX';
    const dto = await withTransactionRetry(async (client) => {
      const cur = await client.query<ClockRow>(
        'SELECT * FROM simulation_clock WHERE environment = $1 FOR UPDATE',
        [envMode]
      );
      const existing = cur.rows[0];
      const nextDate = params.activeRunDate ?? (existing ? formatDateOnly(existing.active_run_date) : new Date().toISOString().slice(0, 10));
      const nextMin =
        params.simMinutesSinceMidnight !== undefined
          ? params.simMinutesSinceMidnight
          : existing
            ? Number(existing.sim_minutes_since_midnight)
            : 360;
      const nextSpeed = params.speedMultiplier ?? existing?.speed_multiplier ?? 120;

      const updated = await client.query<ClockRow>(
        `INSERT INTO simulation_clock (environment, active_run_date, sim_minutes_since_midnight, speed_multiplier, is_running, last_wall_tick_at, version)
         VALUES ($1, $2::date, $3, $4, TRUE, NOW(), 1)
         ON CONFLICT (environment) DO UPDATE
         SET active_run_date = EXCLUDED.active_run_date,
             sim_minutes_since_midnight = EXCLUDED.sim_minutes_since_midnight,
             speed_multiplier = EXCLUDED.speed_multiplier,
             is_running = TRUE,
             last_wall_tick_at = NOW(),
             version = simulation_clock.version + 1,
             updated_at = NOW()
         RETURNING *`,
        [envMode, nextDate, nextMin, nextSpeed]
      );

      // Keep active environment run speeds & timestamps synchronized so resuming never jumps
      await client.query(
        `UPDATE train_runs
         SET speed_multiplier = $3,
             updated_at = NOW()
         WHERE run_mode = $1 AND run_date = $2::date`,
        [envMode, nextDate, nextSpeed]
      );

      return toClockDto(updated.rows[0]);
    });

    emitClockUpdate(dto);
    await this.syncRunsWithClock(envMode, dto.activeRunDate, dto.simMinutesSinceMidnight, dto);
    return dto;
  }

  async pauseClock(environment: RunMode = 'SANDBOX'): Promise<SimulationClockDto> {
    const result = await withTransactionRetry(async (client) => {
      const cur = await client.query<ClockRow>(
        'SELECT * FROM simulation_clock WHERE environment = $1 FOR UPDATE',
        [environment]
      );
      if (cur.rowCount === 0) {
        const created = await client.query<ClockRow>(
          `INSERT INTO simulation_clock (environment, active_run_date, sim_minutes_since_midnight, speed_multiplier, is_running, last_wall_tick_at, version)
           VALUES ($1, CURRENT_DATE, 360, 120, FALSE, NOW(), 1)
           RETURNING *`,
          [environment]
        );
        return { clock: toClockDto(created.rows[0]), pausedRunIds: [] as number[] };
      }

      const row = cur.rows[0];
      let nextMinutes = Number(row.sim_minutes_since_midnight);
      if (row.is_running) {
        const dtSec = Math.min(
          2.5,
          Math.max(0, (Date.now() - new Date(row.last_wall_tick_at).getTime()) / 1000)
        );
        nextMinutes = Math.min(1439.999, nextMinutes + (dtSec / 60) * row.speed_multiplier);
      }

      const updated = await client.query<ClockRow>(
        `UPDATE simulation_clock
         SET is_running = FALSE,
             sim_minutes_since_midnight = $2,
             last_wall_tick_at = NOW(),
             version = version + 1,
             updated_at = NOW()
         WHERE environment = $1
         RETURNING *`,
        [environment, nextMinutes]
      );

      const pausedRuns = await client.query<{ id: number }>(
        `UPDATE train_runs
         SET is_running = FALSE, current_speed_kmh = 0, updated_at = NOW()
         WHERE run_mode = $1 AND (is_running = TRUE OR current_speed_kmh > 0)
         RETURNING id`,
        [environment]
      );

      return {
        clock: toClockDto(updated.rows[0]),
        pausedRunIds: pausedRuns.rows.map((r) => parseInt(String(r.id), 10)),
      };
    });

    emitClockUpdate(result.clock);
    for (const runId of result.pausedRunIds) {
      const snap = await this.getRunSnapshot(runId);
      if (snap) {
        emitScheduleTelemetry(snap.scheduleId, { simulation: snap }, snap.trainRunId);
      }
    }
    return result.clock;
  }

  async setClockSpeed(environment: RunMode = 'SANDBOX', speedMultiplier: number): Promise<SimulationClockDto> {
    const result = await withTransactionRetry(async (client) => {
      let cur = await client.query<ClockRow>(
        'SELECT * FROM simulation_clock WHERE environment = $1 FOR UPDATE',
        [environment]
      );
      if (cur.rowCount === 0) {
        cur = await client.query<ClockRow>(
          `INSERT INTO simulation_clock (environment, active_run_date, sim_minutes_since_midnight, speed_multiplier, is_running)
           VALUES ($1, CURRENT_DATE, 360, $2, FALSE)
           RETURNING *`,
          [environment, speedMultiplier]
        );
      }
      const row = cur.rows[0];
      let settledMinutes = Number(row.sim_minutes_since_midnight);
      // Settle only the tiny elapsed slice at the previous speed before switching multipliers
      if (row.is_running) {
        const dtSec = Math.min(
          2.5,
          Math.max(0, (Date.now() - new Date(row.last_wall_tick_at).getTime()) / 1000)
        );
        settledMinutes = Math.min(1439.999, settledMinutes + (dtSec / 60) * row.speed_multiplier);
      }

      const updated = await client.query<ClockRow>(
        `UPDATE simulation_clock
         SET speed_multiplier = $2,
             sim_minutes_since_midnight = $3,
             last_wall_tick_at = NOW(),
             version = version + 1,
             updated_at = NOW()
         WHERE environment = $1
         RETURNING *`,
        [environment, speedMultiplier, settledMinutes]
      );

      const clockDto = toClockDto(updated.rows[0]);
      const syncedRuns = await client.query<{ id: number }>(
        `UPDATE train_runs
         SET speed_multiplier = $3, updated_at = NOW()
         WHERE run_mode = $1 AND run_date = $2::date
         RETURNING id`,
        [environment, clockDto.activeRunDate, speedMultiplier]
      );

      return {
        clock: clockDto,
        runIds: syncedRuns.rows.map((r) => parseInt(String(r.id), 10)),
      };
    });

    emitClockUpdate(result.clock);
    if (result.clock.isRunning) {
      await this.syncRunsWithClock(
        environment,
        result.clock.activeRunDate,
        result.clock.simMinutesSinceMidnight,
        result.clock
      );
    }
    for (const runId of result.runIds) {
      const snap = await this.getRunSnapshot(runId);
      if (snap) {
        emitScheduleTelemetry(snap.scheduleId, { simulation: snap }, snap.trainRunId);
      }
    }
    return result.clock;
  }

  async resetClock(params: {
    environment?: RunMode;
    activeRunDate?: string;
    simMinutesSinceMidnight?: number;
  }): Promise<SimulationClockDto> {
    const envMode: RunMode = params.environment ?? 'SANDBOX';
    const nextMin = params.simMinutesSinceMidnight ?? 360;

    const resetResult = await withTransactionRetry(async (client) => {
      const cur = await client.query<ClockRow>(
        'SELECT * FROM simulation_clock WHERE environment = $1 FOR UPDATE',
        [envMode]
      );
      const nextDate =
        params.activeRunDate ??
        (cur.rows[0] ? formatDateOnly(cur.rows[0].active_run_date) : new Date().toISOString().slice(0, 10));

      const updated = await client.query<ClockRow>(
        `UPDATE simulation_clock
         SET is_running = FALSE,
             active_run_date = $2::date,
             sim_minutes_since_midnight = $3,
             last_wall_tick_at = NOW(),
             version = version + 1,
             updated_at = NOW()
         WHERE environment = $1
         RETURNING *`,
        [envMode, nextDate, nextMin]
      );

      const resetSnaps: RailwayRunSnapshot[] = [];
      if (envMode === 'SANDBOX') {
        const sandboxRuns = await client.query<{ id: number }>(
          `SELECT id FROM train_runs WHERE run_mode = 'SANDBOX' AND run_date = $1::date FOR UPDATE`,
          [nextDate]
        );
        for (const r of sandboxRuns.rows) {
          resetSnaps.push(await this.resetRunInTx(client, parseInt(String(r.id), 10)));
        }
      }

      return { clock: toClockDto(updated.rows[0]), resetSnaps };
    });

    emitClockUpdate(resetResult.clock);
    for (const snap of resetResult.resetSnaps) {
      emitScheduleTelemetry(snap.scheduleId, { simulation: snap }, snap.trainRunId);
    }
    return resetResult.clock;
  }

  async advanceClock(
    environment: RunMode = 'SANDBOX',
    deltaSimMinutes: number
  ): Promise<{ clock: SimulationClockDto; updatedRuns: RailwayRunSnapshot[] }> {
    const clock = await withTransactionRetry(async (client) => {
      const cur = await client.query<ClockRow>(
        'SELECT * FROM simulation_clock WHERE environment = $1 FOR UPDATE',
        [environment]
      );
      if (cur.rowCount === 0) {
        throw new Error(`Simulation clock not initialized for ${environment}`);
      }
      const prevMinutes = Number(cur.rows[0].sim_minutes_since_midnight);
      const nextMinutes = Math.min(1439.999, prevMinutes + Math.max(0, deltaSimMinutes));
      const updated = await client.query<ClockRow>(
        `UPDATE simulation_clock
         SET sim_minutes_since_midnight = $2,
             last_wall_tick_at = NOW(),
             version = version + 1,
             updated_at = NOW()
         WHERE environment = $1
         RETURNING *`,
        [environment, nextMinutes]
      );
      const dto = toClockDto(updated.rows[0]);
      if (Math.floor(prevMinutes / 3) !== Math.floor(nextMinutes / 3) || deltaSimMinutes >= 2) {
        await enqueueOutboxEvent(client, {
          aggregateType: 'SIM_CLOCK',
          aggregateId: environment,
          eventType: 'RAILWAY_SIM_TIME_ADVANCED',
          targetRooms: ['operations'],
          payload: {
            environment,
            activeRunDate: dto.activeRunDate,
            simMinutesSinceMidnight: dto.simMinutesSinceMidnight,
          },
        });
      }
      return dto;
    });

    emitClockUpdate(clock);
    const updatedRuns = await this.syncRunsWithClock(
      environment,
      clock.activeRunDate,
      clock.simMinutesSinceMidnight,
      clock
    );
    return { clock, updatedRuns };
  }

  private async syncRunsWithClock(
    environment: RunMode,
    activeRunDate: string,
    clockMinutesSinceMidnight: number,
    clockState?: SimulationClockDto
  ): Promise<RailwayRunSnapshot[]> {
    const schedRes = await query<{ id: number }>('SELECT id FROM schedules ORDER BY id ASC');
    const updatedRuns: RailwayRunSnapshot[] = [];

    for (const s of schedRes.rows) {
      let telemetryPayload: RailwayRunSnapshot | null = null;

      await withTransactionRetry(async (client) => {
        const run = await ensureTrainRunInTx(client, s.id, activeRunDate, environment, true);
        if (clockState && run.speed_multiplier !== clockState.speedMultiplier) {
          await client.query(`UPDATE train_runs SET speed_multiplier = $2 WHERE id = $1`, [
            run.id,
            clockState.speedMultiplier,
          ]);
        }
        if (run.phase === 'ARRIVED' || run.phase === 'CANCELLED') {
          return;
        }
        const stops = await this.getRunStopsTx(client, run.id);
        const firstStop = stops[0];
        const lastStop = stops[stops.length - 1];
        if (!firstStop || !lastStop) return;

        const originDepMin = firstStop.scheduled_departure_min;
        const effectiveSpan = Math.max(1, lastStop.estimated_arrival_min - originDepMin);
        const currentElapsed = Number(run.elapsed_sim_minutes);

        if (clockMinutesSinceMidnight < originDepMin - 20) {
          return;
        }

        if (clockMinutesSinceMidnight < originDepMin) {
          if (firstStop.boarding_window_status === 'NOT_OPEN') {
            const joinedRes = await client.query<JoinedRunRow>(
              `SELECT tr.*, t.train_number, t.train_name, s.duration_minutes
               FROM train_runs tr
               JOIN trains t ON t.id = tr.train_id
               JOIN schedules s ON s.id = tr.schedule_id
               WHERE tr.id = $1`,
              [run.id]
            );
            if (joinedRes.rows[0]) {
              await this.openStopBoardingInTx(client, joinedRes.rows[0], firstStop, `CLOCK:${environment}`);
              if (clockState?.isRunning) {
                await client.query(`UPDATE train_runs SET is_running = TRUE, updated_at = NOW() WHERE id = $1`, [
                  run.id,
                ]);
              }
              telemetryPayload = await this.fetchJoinedRunSnapshot(client, run.id);
            }
          }
          return;
        }

        const targetElapsed = Math.min(effectiveSpan, Math.max(0, clockMinutesSinceMidnight - originDepMin));
        if (targetElapsed > currentElapsed || (run.phase === 'SCHEDULED' && targetElapsed === 0)) {
          if (clockState?.isRunning && !run.is_running) {
            await client.query(`UPDATE train_runs SET is_running = TRUE, updated_at = NOW() WHERE id = $1`, [
              run.id,
            ]);
          }
          const delta = Math.max(0.1, targetElapsed - currentElapsed);
          const { snapshot } = await this.advanceRunInTx(client, run.id, delta, `CLOCK:${environment}`);
          telemetryPayload = snapshot;
        }
      });

      if (telemetryPayload) {
        updatedRuns.push(telemetryPayload);
        const snap = telemetryPayload as RailwayRunSnapshot;
        emitScheduleTelemetry(snap.scheduleId, { simulation: snap }, snap.trainRunId);
      }
    }

    return updatedRuns;
  }

  // ---------- Run & Stop Resolution ----------

  async ensureRunForScheduleDate(
    scheduleId: number,
    runDate: string,
    runMode: RunMode = 'LIVE',
    txClient?: PoolClient
  ): Promise<RailwayRunSnapshot> {
    if (txClient) {
      const run = await ensureTrainRunInTx(txClient, scheduleId, runDate, runMode, false);
      return (await this.fetchJoinedRunSnapshot(txClient, run.id))!;
    }
    const runId = await withTransactionRetry(async (client) => {
      const run = await ensureTrainRunInTx(client, scheduleId, runDate, runMode, false);
      return parseInt(String(run.id), 10);
    });
    return (await this.getRunSnapshot(runId))!;
  }

  async resolveTargetRunId(scheduleId: number, scope?: RunScopeOptions): Promise<number> {
    if (scope?.trainRunId) {
      const exists = await query<{ id: number }>('SELECT id FROM train_runs WHERE id = $1', [scope.trainRunId]);
      if (exists.rowCount === 0) {
        const err = new Error('Train run not found') as Error & { statusCode: number };
        err.statusCode = 404;
        throw err;
      }
      return parseInt(String(exists.rows[0].id), 10);
    }

    const mode: RunMode = scope?.runMode ?? 'LIVE';
    if (scope?.runDate) {
      const run = await this.ensureRunForScheduleDate(scheduleId, scope.runDate, mode);
      return run.trainRunId;
    }

    if (mode === 'SANDBOX') {
      const activeDate = await getEnvironmentActiveDate('SANDBOX');
      const run = await this.ensureRunForScheduleDate(scheduleId, activeDate, 'SANDBOX');
      return run.trainRunId;
    }

    // Legacy schedule-only calls without runDate pick active booked run if present, else most recently active LIVE run, else active clock date
    const activeBookingRun = await query<{ train_run_id: number }>(
      `SELECT b.train_run_id
       FROM bookings b
       JOIN train_runs tr ON tr.id = b.train_run_id
       WHERE b.schedule_id = $1
         AND tr.run_mode = 'LIVE'
         AND b.journey_state NOT IN ('COMPLETED', 'CANCELLED')
         AND b.train_run_id IS NOT NULL
       ORDER BY b.created_at DESC
       LIMIT 1`,
      [scheduleId]
    );
    if (activeBookingRun.rowCount && activeBookingRun.rowCount > 0) {
      return parseInt(String(activeBookingRun.rows[0].train_run_id), 10);
    }

    const recentLiveRun = await query<{ id: number }>(
      `SELECT id FROM train_runs
       WHERE schedule_id = $1 AND run_mode = 'LIVE'
       ORDER BY updated_at DESC
       LIMIT 1`,
      [scheduleId]
    );
    if (recentLiveRun.rowCount && recentLiveRun.rowCount > 0) {
      return parseInt(String(recentLiveRun.rows[0].id), 10);
    }

    const activeDate = await getEnvironmentActiveDate('LIVE');
    const created = await this.ensureRunForScheduleDate(scheduleId, activeDate, 'LIVE');
    return created.trainRunId;
  }

  async getRunSnapshot(trainRunId: number): Promise<RailwayRunSnapshot | null> {
    const res = await query<JoinedRunRow>(
      `SELECT tr.*, t.train_number, t.train_name, t.direction, s.duration_minutes,
              r.origin_station_code as origin_code, r.destination_station_code as destination_code,
              r.total_distance_km,
              sc.is_running as clock_is_running, sc.version as clock_version
       FROM train_runs tr
       JOIN trains t ON t.id = tr.train_id
       JOIN routes r ON r.id = t.route_id
       JOIN schedules s ON s.id = tr.schedule_id
       LEFT JOIN simulation_clock sc ON sc.environment = tr.run_mode
       WHERE tr.id = $1`,
      [trainRunId]
    );
    if (res.rowCount === 0) return null;
    const stops = await this.getRunStops(trainRunId);
    return toRunSnapshot(res.rows[0], stops.map(toStopSnapshot));
  }

  async getSnapshot(
    scheduleId: number,
    scope?: RunScopeOptions
  ): Promise<SimulationStateSnapshot | null> {
    try {
      const runId = await this.resolveTargetRunId(scheduleId, scope);
      return await this.getRunSnapshot(runId);
    } catch {
      return null;
    }
  }

  async listRunsForDate(runDate: string, runMode: RunMode = 'LIVE'): Promise<RailwayRunSnapshot[]> {
    const scheds = await query<{ id: number }>('SELECT id FROM schedules ORDER BY departure_time_ist ASC');
    const runs: RailwayRunSnapshot[] = [];
    for (const s of scheds.rows) {
      runs.push(await this.ensureRunForScheduleDate(s.id, runDate, runMode));
    }
    return runs;
  }

  private async fetchJoinedRunSnapshot(
    client: PoolClient,
    trainRunId: number
  ): Promise<RailwayRunSnapshot | null> {
    const res = await client.query<JoinedRunRow>(
      `SELECT tr.*, t.train_number, t.train_name, t.direction, s.duration_minutes,
              r.origin_station_code as origin_code, r.destination_station_code as destination_code,
              r.total_distance_km,
              sc.is_running as clock_is_running, sc.version as clock_version
       FROM train_runs tr
       JOIN trains t ON t.id = tr.train_id
       JOIN routes r ON r.id = t.route_id
       JOIN schedules s ON s.id = tr.schedule_id
       LEFT JOIN simulation_clock sc ON sc.environment = tr.run_mode
       WHERE tr.id = $1`,
      [trainRunId]
    );
    if (res.rowCount === 0) return null;
    const stops = await this.getRunStopsTx(client, trainRunId);
    return toRunSnapshot(res.rows[0], stops.map(toStopSnapshot));
  }

  private async getRunStops(trainRunId: number): Promise<TrainRunStopRecord[]> {
    const res = await query<TrainRunStopRecord>(
      `SELECT trs.*, st.code as station_code, st.name as station_name
       FROM train_run_stops trs
       JOIN stations st ON st.id = trs.station_id
       WHERE trs.train_run_id = $1
       ORDER BY trs.stop_sequence ASC`,
      [trainRunId]
    );
    return res.rows;
  }

  private async getRunStopsTx(client: PoolClient, trainRunId: number): Promise<TrainRunStopRecord[]> {
    const res = await client.query<TrainRunStopRecord>(
      `SELECT trs.*, st.code as station_code, st.name as station_name
       FROM train_run_stops trs
       JOIN stations st ON st.id = trs.station_id
       WHERE trs.train_run_id = $1
       ORDER BY trs.stop_sequence ASC
       FOR UPDATE OF trs`,
      [trainRunId]
    );
    return res.rows;
  }

  // ---------- Kinematics ----------

  private computeKinematics(stops: TrainRunStopRecord[], elapsedSimMinutes: number) {
    const first = stops[0];
    const last = stops[stops.length - 1];
    const baseDepMin = first?.scheduled_departure_min ?? 360;
    const totalKm = Number(last?.distance_km ?? 508.2);
    const effectiveSpan = Math.max(1, (last?.estimated_arrival_min ?? baseDepMin + 127) - baseDepMin);
    const clampedElapsed = Math.max(0, Math.min(elapsedSimMinutes, effectiveSpan));
    const progressRatio = Number((clampedElapsed / effectiveSpan).toFixed(4));

    const arrRel = (s: TrainRunStopRecord) => s.estimated_arrival_min - baseDepMin;
    const depRel = (s: TrainRunStopRecord) => s.estimated_departure_min - baseDepMin;

    if (clampedElapsed <= 0) {
      const nxt = stops[1] ?? first;
      return {
        effectiveSpan,
        progressRatio: 0,
        currentKm: 0,
        currentSpeedKmh: 0,
        currentStationCode: first?.station_code ?? null,
        nextStationCode: nxt?.station_code ?? null,
        etaNextStationMin: Number(Math.max(0, nxt ? arrRel(nxt) : 15).toFixed(1)),
        etaDestinationMin: Number(effectiveSpan.toFixed(1)),
      };
    }

    if (clampedElapsed >= effectiveSpan) {
      return {
        effectiveSpan,
        progressRatio: 1,
        currentKm: totalKm,
        currentSpeedKmh: 0,
        currentStationCode: last?.station_code ?? null,
        nextStationCode: last?.station_code ?? null,
        etaNextStationMin: 0,
        etaDestinationMin: 0,
      };
    }

    let currentStationCode = first.station_code;
    let nextStationCode = last.station_code;
    let currentKm = 0;
    let currentSpeedKmh = 300;
    let etaNextStationMin = 0;

    for (let i = 0; i < stops.length - 1; i++) {
      const cur = stops[i];
      const nxt = stops[i + 1];
      const curKm = Number(cur.distance_km);
      const nxtKm = Number(nxt.distance_km);
      const curArr = arrRel(cur);
      const curDep = depRel(cur);
      const nxtArr = arrRel(nxt);

      if (clampedElapsed >= curArr && clampedElapsed < curDep) {
        currentStationCode = cur.station_code;
        nextStationCode = nxt.station_code;
        currentKm = curKm;
        currentSpeedKmh = 0;
        etaNextStationMin = Number(Math.max(0, nxtArr - clampedElapsed).toFixed(1));
        break;
      }

      if (clampedElapsed >= curDep && clampedElapsed <= nxtArr) {
        const segTime = Math.max(0.5, nxtArr - curDep);
        const segFrac = (clampedElapsed - curDep) / segTime;
        currentKm = Number((curKm + (nxtKm - curKm) * segFrac).toFixed(2));
        currentStationCode = segFrac < 0.15 ? cur.station_code : `${cur.station_code}→${nxt.station_code}`;
        nextStationCode = nxt.station_code;
        const curve = Math.sin(Math.PI * Math.min(1, Math.max(0.08, segFrac)));
        currentSpeedKmh = Math.round(140 + 180 * curve);
        etaNextStationMin = Number(Math.max(0, nxtArr - clampedElapsed).toFixed(1));
        break;
      }
    }

    const etaDestinationMin = Number(Math.max(0, effectiveSpan - clampedElapsed).toFixed(1));
    return {
      effectiveSpan,
      progressRatio,
      currentKm,
      currentSpeedKmh,
      currentStationCode,
      nextStationCode,
      etaNextStationMin,
      etaDestinationMin,
    };
  }

  // ---------- Run Lifecycle Operations ----------

  async startSimulation(
    scheduleId: number,
    speedMultiplier?: number,
    scope?: RunScopeOptions
  ): Promise<SimulationStateSnapshot> {
    const targetRunId = await this.resolveTargetRunId(scheduleId, scope);
    let wasNotOpen = false;

    const updated = await withTransactionRetry(async (client) => {
      const cur = await client.query<JoinedRunRow>(
        `SELECT tr.*, t.train_number, t.train_name, s.duration_minutes
         FROM train_runs tr
         JOIN trains t ON t.id = tr.train_id
         JOIN schedules s ON s.id = tr.schedule_id
         WHERE tr.id = $1 FOR UPDATE OF tr`,
        [targetRunId]
      );
      if (cur.rowCount === 0) throw new Error(`Train run ${targetRunId} not found`);
      const run = cur.rows[0];
      const nextSpeed = speedMultiplier ?? run.speed_multiplier;
      wasNotOpen = run.boarding_status === 'NOT_STARTED';
      const boardingStatus: BoardingStatus = wasNotOpen ? 'OPEN' : (run.boarding_status as BoardingStatus);

      await client.query(
        `UPDATE train_runs
         SET is_running = TRUE,
             speed_multiplier = $2,
             boarding_status = $3,
             phase = CASE WHEN progress_ratio >= 1 THEN 'ARRIVED' WHEN progress_ratio > 0 THEN phase ELSE 'EN_ROUTE' END,
             updated_at = NOW()
         WHERE id = $1`,
        [targetRunId, nextSpeed, boardingStatus]
      );

      if (wasNotOpen) {
        const stops = await this.getRunStopsTx(client, targetRunId);
        if (stops[0]) {
          await this.openStopBoardingInTx(client, run, stops[0], 'SIMULATOR_START');
        }
      }

      const snap = (await this.fetchJoinedRunSnapshot(client, targetRunId))!;
      await enqueueOutboxEvent(client, {
        aggregateType: 'TRAIN_RUN',
        aggregateId: String(targetRunId),
        eventType: 'RAILWAY_RUN_STARTED',
        targetRooms: [`schedule:${snap.scheduleId}`, `run:${snap.trainRunId}`, 'operations'],
        payload: {
          trainRunId: snap.trainRunId,
          scheduleId: snap.scheduleId,
          runDate: snap.runDate,
          runMode: snap.runMode,
          telemetrySource: snap.telemetrySource,
          simulation: snap,
        },
      });
      return snap;
    });

    emitScheduleTelemetry(updated.scheduleId, { simulation: updated }, updated.trainRunId);
    return updated;
  }

  async cancelRun(
    scheduleId: number,
    reason = 'Operational service cancellation',
    triggeredBy = 'OPERATIONS',
    scope?: RunScopeOptions
  ): Promise<SimulationStateSnapshot> {
    const targetRunId = await this.resolveTargetRunId(scheduleId, scope);

    const updated = await withTransactionRetry(async (client) => {
      const cur = await client.query<JoinedRunRow>(
        `SELECT tr.*, t.train_number, t.train_name, s.duration_minutes
         FROM train_runs tr
         JOIN trains t ON t.id = tr.train_id
         JOIN schedules s ON s.id = tr.schedule_id
         WHERE tr.id = $1 FOR UPDATE OF tr`,
        [targetRunId]
      );
      if (cur.rowCount === 0) throw new Error(`Train run ${targetRunId} not found`);
      const run = cur.rows[0];

      await client.query(
        `UPDATE train_runs
         SET phase = 'CANCELLED',
             is_running = FALSE,
             current_speed_kmh = 0,
             boarding_status = 'COMPLETED',
             updated_at = NOW()
         WHERE id = $1`,
        [targetRunId]
      );

      await client.query(
        `UPDATE train_run_stops
         SET boarding_window_status = 'CLOSED',
             stop_status = CASE WHEN stop_status = 'DEPARTED' THEN 'DEPARTED' ELSE 'SKIPPED' END
         WHERE train_run_id = $1`,
        [targetRunId]
      );

      await client.query(
        `INSERT INTO simulation_events (schedule_id, train_run_id, train_id, event_type, payload, triggered_by)
         VALUES ($1, $2, $3, 'TRAIN_CANCELLED', $4, $5)`,
        [
          run.schedule_id,
          run.id,
          run.train_id,
          JSON.stringify({ trainRunId: parseInt(String(run.id), 10), reason }),
          triggeredBy,
        ]
      );

      const snap = (await this.fetchJoinedRunSnapshot(client, targetRunId))!;
      await enqueueOutboxEvent(client, {
        aggregateType: 'TRAIN_RUN',
        aggregateId: String(run.id),
        eventType: 'RAILWAY_RUN_CANCELLED',
        targetRooms: [`schedule:${run.schedule_id}`, `run:${run.id}`, 'operations'],
        payload: {
          trainRunId: snap.trainRunId,
          scheduleId: snap.scheduleId,
          trainId: run.train_id,
          trainNumber: run.train_number,
          trainName: run.train_name,
          runDate: snap.runDate,
          runMode: snap.runMode,
          telemetrySource: snap.telemetrySource,
          reason,
          simulation: snap,
        },
      });
      return snap;
    });

    emitScheduleTelemetry(updated.scheduleId, { simulation: updated }, updated.trainRunId);
    return updated;
  }

  async pauseSimulation(scheduleId: number, scope?: RunScopeOptions): Promise<SimulationStateSnapshot> {
    const targetRunId = await this.resolveTargetRunId(scheduleId, scope);
    const updated = await withTransactionRetry(async (client) => {
      await client.query(
        `UPDATE train_runs SET is_running = FALSE, current_speed_kmh = 0, updated_at = NOW() WHERE id = $1`,
        [targetRunId]
      );
      return (await this.fetchJoinedRunSnapshot(client, targetRunId))!;
    });
    emitScheduleTelemetry(updated.scheduleId, { simulation: updated }, updated.trainRunId);
    return updated;
  }

  async setSpeedMultiplier(
    scheduleId: number,
    speedMultiplier: number,
    scope?: RunScopeOptions
  ): Promise<SimulationStateSnapshot> {
    const targetRunId = await this.resolveTargetRunId(scheduleId, scope);
    const updated = await withTransactionRetry(async (client) => {
      await client.query(
        `UPDATE train_runs SET speed_multiplier = $2, updated_at = NOW() WHERE id = $1`,
        [targetRunId, speedMultiplier]
      );
      return (await this.fetchJoinedRunSnapshot(client, targetRunId))!;
    });
    emitScheduleTelemetry(updated.scheduleId, { simulation: updated }, updated.trainRunId);
    return updated;
  }

  private async resetRunInTx(client: PoolClient, targetRunId: number): Promise<RailwayRunSnapshot> {
    const cur = await client.query<JoinedRunRow>(
      `SELECT tr.*, t.train_number, t.train_name, s.duration_minutes
       FROM train_runs tr
       JOIN trains t ON t.id = tr.train_id
       JOIN schedules s ON s.id = tr.schedule_id
       WHERE tr.id = $1 FOR UPDATE OF tr`,
      [targetRunId]
    );
    if (cur.rowCount === 0) throw new Error(`Train run ${targetRunId} not found`);
    const run = cur.rows[0];
    const stops = await this.getRunStopsTx(client, targetRunId);
    const first = stops[0];
    const second = stops[1] ?? first;
    const baseDep = first?.scheduled_departure_min ?? 360;
    const totalDur = stops[stops.length - 1]
      ? stops[stops.length - 1].scheduled_arrival_min - baseDep
      : run.duration_minutes;

    await client.query(
      `UPDATE train_runs
       SET is_running = FALSE,
           sandbox_reset_count = sandbox_reset_count + 1,
           elapsed_sim_minutes = 0,
           progress_ratio = 0,
           current_km = 0,
           current_speed_kmh = 0,
           current_station_code = $2,
           next_station_code = $3,
           eta_next_station_min = $4,
           eta_destination_min = $5,
           delay_minutes = 0,
           active_platform = $6,
           boarding_status = 'NOT_STARTED',
           phase = 'SCHEDULED',
           updated_at = NOW()
       WHERE id = $1`,
      [
        targetRunId,
        first?.station_code ?? 'MUM',
        second?.station_code ?? 'THN',
        second ? second.scheduled_arrival_min - baseDep : 15,
        totalDur,
        first?.assigned_platform ?? 1,
      ]
    );

    await client.query(
      `UPDATE train_run_stops trs
       SET estimated_arrival_min = trs.scheduled_arrival_min,
           estimated_departure_min = trs.scheduled_departure_min,
           actual_arrival_min = NULL,
           actual_departure_min = NULL,
           assigned_platform = ts.default_platform,
           assigned_gate = ts.default_gate,
           boarding_window_status = 'NOT_OPEN',
           stop_status = 'PENDING'
       FROM train_stops ts
       WHERE trs.train_run_id = $1
         AND ts.schedule_id = $2
         AND ts.station_id = trs.station_id`,
      [targetRunId, run.schedule_id]
    );

    const originDefaultRes = await client.query<{ default_platform: number }>(
      `SELECT default_platform FROM train_stops WHERE schedule_id = $1 AND stop_sequence = 1`,
      [run.schedule_id]
    );
    if (originDefaultRes.rows[0]) {
      await client.query(`UPDATE train_runs SET active_platform = $2 WHERE id = $1`, [
        targetRunId,
        originDefaultRes.rows[0].default_platform,
      ]);
    }

    if (run.run_mode === 'SANDBOX') {
      await client.query('DELETE FROM simulation_events WHERE train_run_id = $1', [targetRunId]);
    }

    const snap = (await this.fetchJoinedRunSnapshot(client, targetRunId))!;
    await enqueueOutboxEvent(client, {
      aggregateType: 'TRAIN_RUN',
      aggregateId: String(targetRunId),
      eventType: 'RAILWAY_RUN_RESET',
      targetRooms: [`schedule:${snap.scheduleId}`, `run:${snap.trainRunId}`, 'operations'],
      payload: {
        trainRunId: snap.trainRunId,
        scheduleId: snap.scheduleId,
        runDate: snap.runDate,
        runMode: snap.runMode,
        telemetrySource: snap.telemetrySource,
        simulation: snap,
      },
    });
    return snap;
  }

  async resetSimulation(scheduleId: number, scope?: RunScopeOptions): Promise<SimulationStateSnapshot> {
    const targetRunId = await this.resolveTargetRunId(scheduleId, scope);
    const updated = await withTransactionRetry(async (client) => this.resetRunInTx(client, targetRunId));
    emitScheduleTelemetry(updated.scheduleId, { simulation: updated }, updated.trainRunId);
    return updated;
  }

  private async openStopBoardingInTx(
    client: PoolClient,
    run: JoinedRunRow,
    stop: TrainRunStopRecord,
    triggeredBy: string
  ): Promise<void> {
    await client.query(
      `UPDATE train_run_stops
       SET boarding_window_status = 'OPEN',
           stop_status = CASE WHEN stop_status = 'PENDING' THEN 'DWELLING' ELSE stop_status END
       WHERE id = $1`,
      [stop.id]
    );

    await client.query(
      `UPDATE train_runs
       SET boarding_status = 'OPEN',
           phase = CASE WHEN phase = 'SCHEDULED' THEN 'BOARDING' ELSE phase END,
           updated_at = NOW()
       WHERE id = $1`,
      [run.id]
    );

    await client.query(
      `INSERT INTO simulation_events (schedule_id, train_run_id, train_id, event_type, payload, triggered_by)
       VALUES ($1, $2, $3, 'BOARDING_STARTED', $4, $5)`,
      [
        run.schedule_id,
        run.id,
        run.train_id,
        JSON.stringify({
          trainRunId: parseInt(String(run.id), 10),
          stopSequence: stop.stop_sequence,
          stationCode: stop.station_code,
          platform: stop.assigned_platform,
        }),
        triggeredBy,
      ]
    );

    await enqueueOutboxEvent(client, {
      aggregateType: 'TRAIN_RUN',
      aggregateId: String(run.id),
      eventType: 'RAILWAY_BOARDING_WINDOW_CHANGED',
      targetRooms: [`schedule:${run.schedule_id}`, `run:${run.id}`, 'operations'],
      payload: {
        trainRunId: parseInt(String(run.id), 10),
        scheduleId: run.schedule_id,
        trainId: run.train_id,
        trainNumber: run.train_number,
        trainName: run.train_name,
        sandboxResetCount: run.sandbox_reset_count,
        runDate: formatDateOnly(run.run_date),
        runMode: run.run_mode,
        telemetrySource: run.telemetry_source,
        stopSequence: stop.stop_sequence,
        stationCode: stop.station_code,
        platform: stop.assigned_platform,
        gate: stop.assigned_gate,
        windowStatus: 'OPEN' as StopBoardingWindow,
        triggeredBy,
      },
    });
  }

  async openBoarding(
    scheduleId: number,
    triggeredBy = 'OPERATIONS',
    scope?: RunScopeOptions
  ): Promise<SimulationStateSnapshot> {
    const targetRunId = await this.resolveTargetRunId(scheduleId, scope);

    const updated = await withTransactionRetry(async (client) => {
      const cur = await client.query<JoinedRunRow>(
        `SELECT tr.*, t.train_number, t.train_name, s.duration_minutes
         FROM train_runs tr
         JOIN trains t ON t.id = tr.train_id
         JOIN schedules s ON s.id = tr.schedule_id
         WHERE tr.id = $1 FOR UPDATE OF tr`,
        [targetRunId]
      );
      if (cur.rowCount === 0) throw new Error(`Train run ${targetRunId} not found`);
      const run = cur.rows[0];
      const stops = await this.getRunStopsTx(client, targetRunId);
      const targetStop = scope?.stationCode
        ? stops.find((st) => st.station_code === scope.stationCode!.toUpperCase())
        : scope?.stopSequence
          ? stops.find((st) => st.stop_sequence === scope.stopSequence)
          : stops.find((st) => st.stop_status === 'DWELLING' && st.stop_sequence < stops.length) ?? stops[0];

      if (!targetStop) {
        const err = new Error('Target station stop not found on this train run') as Error & { statusCode: number };
        err.statusCode = 404;
        throw err;
      }

      await this.openStopBoardingInTx(client, run, targetStop, triggeredBy);

      const snap = (await this.fetchJoinedRunSnapshot(client, targetRunId))!;
      await enqueueOutboxEvent(client, {
        aggregateType: 'TRAIN_RUN',
        aggregateId: String(run.id),
        eventType: 'BOARDING_STARTED',
        targetRooms: [`schedule:${run.schedule_id}`, `run:${run.id}`, 'operations'],
        payload: {
          trainRunId: snap.trainRunId,
          scheduleId: snap.scheduleId,
          runDate: snap.runDate,
          runMode: snap.runMode,
          telemetrySource: snap.telemetrySource,
          simulation: snap,
        },
      });
      return snap;
    });

    return updated;
  }

  async triggerDelay(
    scheduleId: number,
    delayMinutes: number,
    reason = 'Signal clearance speed restriction',
    triggeredBy = 'OPERATIONS',
    scope?: RunScopeOptions
  ): Promise<SimulationStateSnapshot> {
    const targetRunId = await this.resolveTargetRunId(scheduleId, scope);

    const updated = await withTransactionRetry(async (client) => {
      const cur = await client.query<JoinedRunRow>(
        `SELECT tr.*, t.train_number, t.train_name, s.duration_minutes
         FROM train_runs tr
         JOIN trains t ON t.id = tr.train_id
         JOIN schedules s ON s.id = tr.schedule_id
         WHERE tr.id = $1 FOR UPDATE OF tr`,
        [targetRunId]
      );
      if (cur.rowCount === 0) throw new Error(`Train run ${targetRunId} not found`);
      const run = cur.rows[0];
      const stops = await this.getRunStopsTx(client, targetRunId);

      // Propagate delay down all stops not yet departed
      for (const st of stops) {
        if (st.stop_status !== 'DEPARTED') {
          const nextEstArr = st.scheduled_arrival_min + delayMinutes;
          const nextEstDep = st.scheduled_departure_min + delayMinutes;
          st.estimated_arrival_min = nextEstArr;
          st.estimated_departure_min = nextEstDep;
          await client.query(
            `UPDATE train_run_stops
             SET estimated_arrival_min = $2,
                 estimated_departure_min = $3
             WHERE id = $1`,
            [st.id, nextEstArr, nextEstDep]
          );
        }
      }

      const kin = this.computeKinematics(stops, Number(run.elapsed_sim_minutes));
      const monotonicProgress = Math.max(Number(run.progress_ratio), kin.progressRatio);
      const monotonicKm = Math.max(Number(run.current_km), kin.currentKm);
      await client.query(
        `UPDATE train_runs
         SET delay_minutes = $2,
             progress_ratio = $3,
             current_km = $4,
             eta_next_station_min = $5,
             eta_destination_min = $6,
             updated_at = NOW()
         WHERE id = $1`,
        [targetRunId, delayMinutes, monotonicProgress, monotonicKm, kin.etaNextStationMin, kin.etaDestinationMin]
      );

      await client.query(
        `INSERT INTO simulation_events (schedule_id, train_run_id, train_id, event_type, payload, triggered_by)
         VALUES ($1, $2, $3, 'TRAIN_DELAYED', $4, $5)`,
        [
          run.schedule_id,
          run.id,
          run.train_id,
          JSON.stringify({ trainRunId: parseInt(String(run.id), 10), delayMinutes, reason }),
          triggeredBy,
        ]
      );

      const snap = (await this.fetchJoinedRunSnapshot(client, targetRunId))!;
      await enqueueOutboxEvent(client, {
        aggregateType: 'TRAIN_RUN',
        aggregateId: String(run.id),
        eventType: 'RAILWAY_RUN_DELAY_UPDATED',
        targetRooms: [`schedule:${run.schedule_id}`, `run:${run.id}`, 'operations'],
        payload: {
          trainRunId: snap.trainRunId,
          scheduleId: snap.scheduleId,
          trainId: run.train_id,
          trainNumber: run.train_number,
          trainName: run.train_name,
          sandboxResetCount: run.sandbox_reset_count,
          runDate: snap.runDate,
          runMode: snap.runMode,
          telemetrySource: snap.telemetrySource,
          delayMinutes,
          reason,
          etaDestinationMin: snap.etaDestinationMin,
          simulation: snap,
        },
      });
      await enqueueOutboxEvent(client, {
        aggregateType: 'TRAIN_RUN',
        aggregateId: String(run.id),
        eventType: 'TRAIN_DELAYED',
        targetRooms: [`schedule:${snap.scheduleId}`, `run:${snap.trainRunId}`, 'operations'],
        payload: {
          trainRunId: snap.trainRunId,
          scheduleId: snap.scheduleId,
          runDate: snap.runDate,
          runMode: snap.runMode,
          telemetrySource: snap.telemetrySource,
          simulation: snap,
          delayMinutes,
          reason,
        },
      });
      return snap;
    });

    return updated;
  }

  async triggerPlatformChange(
    scheduleId: number,
    newPlatform: number,
    newGate?: string,
    triggeredBy = 'OPERATIONS',
    stationCode?: string,
    scope?: RunScopeOptions,
    txClient?: PoolClient
  ): Promise<SimulationStateSnapshot> {
    const runId = scope?.trainRunId ?? (await this.resolveTargetRunId(scheduleId, scope));
    const normalizedStation = stationCode?.trim().toUpperCase();

    const exec = async (client: PoolClient) => {
      const cur = await client.query<JoinedRunRow>(
        `SELECT tr.*, t.train_number, t.train_name, s.duration_minutes
         FROM train_runs tr
         JOIN trains t ON t.id = tr.train_id
         JOIN schedules s ON s.id = tr.schedule_id
         WHERE tr.id = $1 FOR UPDATE OF tr`,
        [runId]
      );
      if (cur.rowCount === 0) throw new Error(`Train run ${runId} not found`);
      const run = cur.rows[0];
      const stops = await this.getRunStopsTx(client, runId);
      const targetStop = normalizedStation
        ? stops.find((st) => st.station_code === normalizedStation)
        : stops[0];

      const resolvedGate =
        newGate ||
        (targetStop ? `${targetStop.assigned_gate.split('-').slice(0, 2).join('-')}-${newPlatform}` : `G-${newPlatform}`);

      if (targetStop) {
        await client.query(
          `UPDATE train_run_stops SET assigned_platform = $2, assigned_gate = $3 WHERE id = $1`,
          [targetStop.id, newPlatform, resolvedGate]
        );
      }

      if (!targetStop || targetStop.stop_sequence === 1) {
        await client.query(`UPDATE train_runs SET active_platform = $2, updated_at = NOW() WHERE id = $1`, [
          runId,
          newPlatform,
        ]);
      } else {
        await client.query(`UPDATE train_runs SET updated_at = NOW() WHERE id = $1`, [runId]);
      }

      await client.query(
        `INSERT INTO simulation_events (schedule_id, train_run_id, train_id, event_type, payload, triggered_by)
         VALUES ($1, $2, $3, 'PLATFORM_CHANGED', $4, $5)`,
        [
          run.schedule_id,
          run.id,
          run.train_id,
          JSON.stringify({
            trainRunId: parseInt(String(run.id), 10),
            newPlatform,
            newGate: resolvedGate,
            stationCode: targetStop?.station_code ?? normalizedStation ?? null,
          }),
          triggeredBy,
        ]
      );

      const snap = (await this.fetchJoinedRunSnapshot(client, runId))!;
      await enqueueOutboxEvent(client, {
        aggregateType: 'TRAIN_RUN',
        aggregateId: String(run.id),
        eventType: 'RAILWAY_PLATFORM_REASSIGNED',
        targetRooms: [`schedule:${run.schedule_id}`, `run:${run.id}`, 'operations'],
        payload: {
          trainRunId: snap.trainRunId,
          scheduleId: snap.scheduleId,
          trainId: run.train_id,
          trainNumber: run.train_number,
          trainName: run.train_name,
          sandboxResetCount: run.sandbox_reset_count,
          runDate: snap.runDate,
          runMode: snap.runMode,
          telemetrySource: snap.telemetrySource,
          stopSequence: targetStop?.stop_sequence,
          stationCode: targetStop?.station_code ?? normalizedStation,
          newPlatform,
          newGate: resolvedGate,
        },
      });
      await enqueueOutboxEvent(client, {
        aggregateType: 'TRAIN_RUN',
        aggregateId: String(run.id),
        eventType: 'PLATFORM_CHANGED',
        targetRooms: [`schedule:${snap.scheduleId}`, `run:${snap.trainRunId}`, 'operations'],
        payload: {
          trainRunId: snap.trainRunId,
          scheduleId: snap.scheduleId,
          runDate: snap.runDate,
          runMode: snap.runMode,
          telemetrySource: snap.telemetrySource,
          simulation: snap,
          newPlatform,
          newGate: resolvedGate,
          stationCode: targetStop?.station_code ?? normalizedStation,
        },
      });
      return snap;
    };

    if (txClient) {
      return exec(txClient);
    }
    return withTransactionRetry(exec);
  }

  private async advanceRunInTx(
    client: PoolClient,
    runId: number,
    deltaSimMinutes: number,
    triggeredBy = 'SIMULATOR'
  ): Promise<{ snapshot: RailwayRunSnapshot; stopEventsEmitted: number }> {
    const cur = await client.query<JoinedRunRow>(
      `SELECT tr.*, t.train_number, t.train_name, s.duration_minutes
       FROM train_runs tr
       JOIN trains t ON t.id = tr.train_id
       JOIN schedules s ON s.id = tr.schedule_id
       WHERE tr.id = $1 FOR UPDATE OF tr`,
      [runId]
    );
    if (cur.rowCount === 0) throw new Error(`Train run ${runId} not found`);
    const run = cur.rows[0];
    const stops = await this.getRunStopsTx(client, runId);
    const first = stops[0];
    const last = stops[stops.length - 1];
    const baseDep = first?.scheduled_departure_min ?? 360;
    const effectiveSpan = Math.max(1, (last?.estimated_arrival_min ?? baseDep + 127) - baseDep);

    const prevElapsed = Number(run.elapsed_sim_minutes);
    const nextElapsed = Math.min(effectiveSpan, prevElapsed + Math.max(0, deltaSimMinutes));
    const kin = this.computeKinematics(stops, nextElapsed);

    let stopEventsEmitted = 0;

    // Evaluate all stop window & movement milestones chronologically within (prevElapsed, nextElapsed]
    for (let i = 0; i < stops.length; i++) {
      const st = stops[i];
      const isOrigin = i === 0;
      const isTerminus = i === stops.length - 1;
      const arrRel = st.estimated_arrival_min - baseDep;
      const depRel = st.estimated_departure_min - baseDep;

      // 1. Stop boarding window opening (for non-terminus stops)
      if (!isTerminus) {
        const openAt = isOrigin ? 0 : Math.max(0, depRel - 20);
        const closingAt = Math.max(openAt, depRel - 3);
        const departAt = isOrigin ? Math.max(depRel, 2) : depRel;

        if (
          st.boarding_window_status === 'NOT_OPEN' &&
          nextElapsed >= openAt &&
          nextElapsed < departAt
        ) {
          st.boarding_window_status = 'OPEN';
          await client.query(
            `UPDATE train_run_stops SET boarding_window_status = 'OPEN' WHERE id = $1`,
            [st.id]
          );
          await enqueueOutboxEvent(client, {
            aggregateType: 'TRAIN_RUN',
            aggregateId: String(run.id),
            eventType: 'RAILWAY_BOARDING_WINDOW_CHANGED',
            targetRooms: [`schedule:${run.schedule_id}`, `run:${run.id}`, 'operations'],
            payload: {
              trainRunId: parseInt(String(run.id), 10),
              scheduleId: run.schedule_id,
              trainId: run.train_id,
              trainNumber: run.train_number,
              trainName: run.train_name,
              sandboxResetCount: run.sandbox_reset_count,
              stopSequence: st.stop_sequence,
              stationCode: st.station_code,
              platform: st.assigned_platform,
              gate: st.assigned_gate,
              windowStatus: 'OPEN',
              triggeredBy,
            },
          });
          stopEventsEmitted += 1;
        }

        if (
          st.boarding_window_status === 'OPEN' &&
          nextElapsed >= closingAt &&
          nextElapsed < departAt
        ) {
          st.boarding_window_status = 'CLOSING_SOON';
          await client.query(
            `UPDATE train_run_stops SET boarding_window_status = 'CLOSING_SOON' WHERE id = $1`,
            [st.id]
          );
        }
      }

      // 2. Approaching & Arrival transitions for stops >= 2
      if (!isOrigin) {
        const approachAt = Math.max(0, Math.min(arrRel - 8, Number((arrRel * 0.85).toFixed(2))));
        if (st.stop_status === 'PENDING' && nextElapsed >= approachAt) {
          st.stop_status = 'APPROACHING';
          await client.query(`UPDATE train_run_stops SET stop_status = 'APPROACHING' WHERE id = $1`, [st.id]);

          const etaStop = Number(Math.max(1, arrRel - Math.min(nextElapsed, arrRel)).toFixed(1));
          await enqueueOutboxEvent(client, {
            aggregateType: 'TRAIN_RUN',
            aggregateId: String(run.id),
            eventType: 'RAILWAY_RUN_STOP_APPROACHING',
            targetRooms: [`schedule:${run.schedule_id}`, `run:${run.id}`, 'operations'],
            payload: {
              trainRunId: parseInt(String(run.id), 10),
              scheduleId: run.schedule_id,
              trainId: run.train_id,
              trainNumber: run.train_number,
              trainName: run.train_name,
              sandboxResetCount: run.sandbox_reset_count,
              stopSequence: st.stop_sequence,
              stationCode: st.station_code,
              stationName: st.station_name,
              etaMin: etaStop,
            },
          });
          stopEventsEmitted += 1;
        }

        if (nextElapsed >= arrRel && st.actual_arrival_min === null) {
          const actualArr = String(baseDep + arrRel);
          st.actual_arrival_min = actualArr;
          st.stop_status = isTerminus ? 'DEPARTED' : 'DWELLING';
          await client.query(
            `UPDATE train_run_stops SET actual_arrival_min = $2, stop_status = $3 WHERE id = $1`,
            [st.id, actualArr, st.stop_status]
          );
          await client.query(
            `INSERT INTO simulation_events (schedule_id, train_run_id, train_id, event_type, payload, triggered_by)
             VALUES ($1, $2, $3, 'STOP_ARRIVED', $4, $5)`,
            [
              run.schedule_id,
              run.id,
              run.train_id,
              JSON.stringify({
                trainRunId: parseInt(String(run.id), 10),
                stopSequence: st.stop_sequence,
                stationCode: st.station_code,
                stationName: st.station_name,
              }),
              triggeredBy,
            ]
          );
          await enqueueOutboxEvent(client, {
            aggregateType: 'TRAIN_RUN',
            aggregateId: String(run.id),
            eventType: 'RAILWAY_RUN_STOP_ARRIVED',
            targetRooms: [`schedule:${run.schedule_id}`, `run:${run.id}`, 'operations'],
            payload: {
              trainRunId: parseInt(String(run.id), 10),
              scheduleId: run.schedule_id,
              trainId: run.train_id,
              trainNumber: run.train_number,
              trainName: run.train_name,
              sandboxResetCount: run.sandbox_reset_count,
              stopSequence: st.stop_sequence,
              stationCode: st.station_code,
              stationName: st.station_name,
            },
          });
          stopEventsEmitted += 1;
        }
      }

      // 3. Departure from non-terminus stops (closes only THIS stop's boarding window)
      if (!isTerminus) {
        const departAt = isOrigin ? Math.max(depRel, 2) : depRel;
        if (nextElapsed >= departAt && st.actual_departure_min === null) {
          const actualDep = String(baseDep + departAt);
          st.actual_departure_min = actualDep;
          st.stop_status = 'DEPARTED';
          st.boarding_window_status = 'CLOSED';
          await client.query(
            `UPDATE train_run_stops
             SET actual_departure_min = $2, stop_status = 'DEPARTED', boarding_window_status = 'CLOSED'
             WHERE id = $1`,
            [st.id, actualDep]
          );
          await enqueueOutboxEvent(client, {
            aggregateType: 'TRAIN_RUN',
            aggregateId: String(run.id),
            eventType: 'RAILWAY_RUN_STOP_DEPARTED',
            targetRooms: [`schedule:${run.schedule_id}`, `run:${run.id}`, 'operations'],
            payload: {
              trainRunId: parseInt(String(run.id), 10),
              scheduleId: run.schedule_id,
              trainId: run.train_id,
              trainNumber: run.train_number,
              stopSequence: st.stop_sequence,
              stationCode: st.station_code,
              stationName: st.station_name,
            },
          });
          stopEventsEmitted += 1;
        }
      }
    }

    // Overall run phase & aggregate boarding indicator
    const currentlyDwelling = stops.some((s, idx) => idx > 0 && idx < stops.length - 1 && s.stop_status === 'DWELLING');
    let nextPhase: TrainPhase = 'EN_ROUTE';
    let isRunning = run.is_running;
    const anyOpenStop = stops.some((s) => s.boarding_window_status === 'OPEN' || s.boarding_window_status === 'CLOSING_SOON');
    let nextBoardingStatus: BoardingStatus = anyOpenStop ? 'OPEN' : 'COMPLETED';

    if (kin.progressRatio >= 1) {
      nextPhase = 'ARRIVED';
      nextBoardingStatus = 'COMPLETED';
      isRunning = false;
    } else if (kin.progressRatio >= 0.85 || kin.etaDestinationMin <= 12) {
      nextPhase = 'APPROACHING';
    } else if (currentlyDwelling) {
      nextPhase = 'DWELLING';
    } else if (nextElapsed === 0 && anyOpenStop) {
      nextPhase = 'BOARDING';
      nextBoardingStatus = 'OPEN';
    } else if (nextElapsed === 0 && !anyOpenStop) {
      nextPhase = run.phase;
      nextBoardingStatus = run.boarding_status as BoardingStatus;
    }

    const safeProgressRatio = Math.max(Number(run.progress_ratio), kin.progressRatio);
    const safeCurrentKm = Math.max(Number(run.current_km), kin.currentKm);

    await client.query(
      `UPDATE train_runs
       SET elapsed_sim_minutes = $2,
           progress_ratio = $3,
           current_km = $4,
           current_speed_kmh = $5,
           current_station_code = $6,
           next_station_code = $7,
           eta_next_station_min = $8,
           eta_destination_min = $9,
           boarding_status = $10,
           phase = $11,
           is_running = $12,
           updated_at = NOW()
       WHERE id = $1`,
      [
        run.id,
        nextElapsed,
        safeProgressRatio,
        safeCurrentKm,
        kin.currentSpeedKmh,
        kin.currentStationCode,
        kin.nextStationCode,
        kin.etaNextStationMin,
        kin.etaDestinationMin,
        nextBoardingStatus,
        nextPhase,
        isRunning,
      ]
    );

    const updatedSnap = (await this.fetchJoinedRunSnapshot(client, run.id))!;

    if (nextPhase === 'APPROACHING' && run.phase !== 'APPROACHING') {
      await client.query(
        `INSERT INTO simulation_events (schedule_id, train_run_id, train_id, event_type, payload, triggered_by)
         VALUES ($1, $2, $3, 'DESTINATION_APPROACHING', $4, $5)`,
        [
          run.schedule_id,
          run.id,
          run.train_id,
          JSON.stringify({ nextStationCode: kin.nextStationCode, etaMin: kin.etaDestinationMin }),
          triggeredBy,
        ]
      );
      await enqueueOutboxEvent(client, {
        aggregateType: 'TRAIN_RUN',
        aggregateId: String(run.id),
        eventType: 'DESTINATION_APPROACHING',
        targetRooms: [`schedule:${run.schedule_id}`, `run:${run.id}`, 'operations'],
        payload: {
          trainRunId: updatedSnap.trainRunId,
          scheduleId: updatedSnap.scheduleId,
          runDate: updatedSnap.runDate,
          runMode: updatedSnap.runMode,
          telemetrySource: updatedSnap.telemetrySource,
          simulation: updatedSnap,
        },
      });
    }

    if (nextPhase === 'ARRIVED' && run.phase !== 'ARRIVED') {
      await client.query(
        `INSERT INTO simulation_events (schedule_id, train_run_id, train_id, event_type, payload, triggered_by)
         VALUES ($1, $2, $3, 'JOURNEY_COMPLETED', $4, $5)`,
        [run.schedule_id, run.id, run.train_id, JSON.stringify({ arrivedAt: new Date().toISOString() }), triggeredBy]
      );
      await enqueueOutboxEvent(client, {
        aggregateType: 'TRAIN_RUN',
        aggregateId: String(run.id),
        eventType: 'RAILWAY_RUN_COMPLETED',
        targetRooms: [`schedule:${run.schedule_id}`, `run:${run.id}`, 'operations'],
        payload: {
          trainRunId: updatedSnap.trainRunId,
          scheduleId: updatedSnap.scheduleId,
          runDate: updatedSnap.runDate,
          runMode: updatedSnap.runMode,
          telemetrySource: updatedSnap.telemetrySource,
          simulation: updatedSnap,
        },
      });
      await enqueueOutboxEvent(client, {
        aggregateType: 'TRAIN_RUN',
        aggregateId: String(run.id),
        eventType: 'JOURNEY_COMPLETED',
        targetRooms: [`schedule:${run.schedule_id}`, `run:${run.id}`, 'operations'],
        payload: {
          trainRunId: updatedSnap.trainRunId,
          scheduleId: updatedSnap.scheduleId,
          runDate: updatedSnap.runDate,
          runMode: updatedSnap.runMode,
          telemetrySource: updatedSnap.telemetrySource,
          simulation: updatedSnap,
        },
      });
    }

    if (
      stopEventsEmitted === 0 &&
      nextElapsed < effectiveSpan &&
      (Math.floor(prevElapsed / 3) !== Math.floor(nextElapsed / 3) || deltaSimMinutes >= 2)
    ) {
      await enqueueOutboxEvent(client, {
        aggregateType: 'TRAIN_RUN',
        aggregateId: String(run.id),
        eventType: 'RAILWAY_RUN_TIME_PROGRESSED',
        targetRooms: ['operations'],
        payload: {
          trainRunId: parseInt(String(run.id), 10),
          elapsedSimMinutes: nextElapsed,
        },
      });
    }

    return { snapshot: updatedSnap, stopEventsEmitted };
  }

  async advanceSimulation(
    scheduleId: number,
    deltaSimMinutes: number,
    scope?: RunScopeOptions
  ): Promise<SimulationStateSnapshot> {
    const targetRunId = await this.resolveTargetRunId(scheduleId, scope);
    const { snapshot } = await withTransactionRetry(async (client) =>
      this.advanceRunInTx(client, targetRunId, deltaSimMinutes, 'SIMULATOR_ADVANCE')
    );

    emitScheduleTelemetry(snapshot.scheduleId, { simulation: snapshot }, snapshot.trainRunId);
    return snapshot;
  }

  async getRecentEvents(scheduleId: number, limit = 20, scope?: RunScopeOptions) {
    if (scope?.trainRunId || scope?.runDate || scope?.runMode) {
      const targetRunId = await this.resolveTargetRunId(scheduleId, scope);
      const eventsRes = await query(
        `SELECT id, train_run_id, event_type, payload, triggered_by, created_at
         FROM simulation_events
         WHERE train_run_id = $1
         ORDER BY created_at DESC LIMIT $2`,
        [targetRunId, limit]
      );
      return eventsRes.rows;
    }

    const eventsRes = await query(
      `SELECT id, train_run_id, event_type, payload, triggered_by, created_at
       FROM simulation_events
       WHERE schedule_id = $1
       ORDER BY created_at DESC LIMIT $2`,
      [scheduleId, limit]
    );
    return eventsRes.rows;
  }

  async triggerApproach(scheduleId: number, scope?: RunScopeOptions): Promise<SimulationStateSnapshot | null> {
    const targetRunId = await this.resolveTargetRunId(scheduleId, scope);
    const snap = await this.getRunSnapshot(targetRunId);
    if (!snap) return null;

    const schedRes = await query<{ duration_minutes: number }>(
      'SELECT duration_minutes FROM schedules WHERE id = $1',
      [snap.scheduleId]
    );
    const totalDur = (schedRes.rows[0]?.duration_minutes ?? 127) + snap.delayMinutes;
    const targetElapsed = Math.round(totalDur * 0.88);
    const delta = Math.max(0.5, targetElapsed - snap.elapsedSimMinutes);

    return this.advanceSimulation(snap.scheduleId, delta, { ...scope, trainRunId: targetRunId });
  }

  private async tickAllRunning(): Promise<void> {
    if (this.isTicking) return;
    this.isTicking = true;
    try {
      // 1. Advance active environment clocks monotonically using bounded wall-clock elapsed time
      const clocks = await pool.query<ClockRow>(
        'SELECT * FROM simulation_clock WHERE is_running = TRUE'
      );
      for (const clk of clocks.rows) {
        const dtSec = Math.min(2.5, Math.max(0.05, (Date.now() - new Date(clk.last_wall_tick_at).getTime()) / 1000));
        const deltaMin = (dtSec / 60) * clk.speed_multiplier;
        await this.advanceClock(clk.environment, deltaMin);
      }

      // 2. Advance individually started train_runs ONLY while their environment clock is running
      //    (on a different date or prior to clock departure); never advance runs when clock is PAUSED.
      const runs = await pool.query<{
        id: number;
        schedule_id: number;
        speed_multiplier: number;
        updated_at: Date;
      }>(
        `SELECT tr.id, tr.schedule_id, tr.speed_multiplier, tr.updated_at
         FROM train_runs tr
         JOIN simulation_clock sc ON sc.environment = tr.run_mode
         WHERE tr.is_running = TRUE
           AND sc.is_running = TRUE
           AND tr.phase NOT IN ('ARRIVED', 'CANCELLED')
           AND (
             tr.run_date <> sc.active_run_date
             OR sc.sim_minutes_since_midnight < COALESCE(
               (SELECT MIN(trs.scheduled_departure_min) FROM train_run_stops trs WHERE trs.train_run_id = tr.id),
               0
             )
           )`
      );
      for (const row of runs.rows) {
        const dtSec = Math.min(2.5, Math.max(0.05, (Date.now() - new Date(row.updated_at).getTime()) / 1000));
        const deltaMin = (dtSec / 60) * row.speed_multiplier;
        await this.advanceSimulation(row.schedule_id, deltaMin, { trainRunId: parseInt(String(row.id), 10) });
      }
    } catch (err) {
      console.error('[Simulator] Tick error:', err);
    } finally {
      this.isTicking = false;
    }
  }
}

export const trainSimulator = new TrainSimulatorEngine();
