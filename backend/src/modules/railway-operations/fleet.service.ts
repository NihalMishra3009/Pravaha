import { RunMode } from '@pravaha/contracts';
import { getRailwayDataProvider } from '../../providers/railway';
import { getEnvironmentActiveDate, trainSimulator } from '../virtual-railway-engine';
import { operationsRepository } from './operations.repository';

export class FleetService {
  async getOverview(rawDate?: string, rawRunMode?: RunMode) {
    const runMode: RunMode = rawRunMode === 'SANDBOX' ? 'SANDBOX' : 'LIVE';
    const runDate =
      rawDate && /^\d{4}-\d{2}-\d{2}$/.test(rawDate)
        ? rawDate
        : await getEnvironmentActiveDate(runMode);
    const runSnapshots = await getRailwayDataProvider().listRunsForDate(runDate, runMode);
    const simByScheduleId = new Map(runSnapshots.map((s) => [s.scheduleId, s]));

    const [{ trainsRes, bookingsStatsRes, platformsSummaryRes, eventsRes }, clock] =
      await Promise.all([
        operationsRepository.fetchOverviewRows(runDate, runMode),
        trainSimulator.getClock(runMode),
      ]);

    const trains = trainsRes.rows.map((r) => {
      const authoritativeSim = simByScheduleId.get(r.schedule_id);
      return {
        trainRunId:
          authoritativeSim?.trainRunId ??
          (r.train_run_id ? parseInt(String(r.train_run_id), 10) : undefined),
        runDate,
        runMode,
        scheduleId: r.schedule_id,
        trainId: r.train_id,
        trainNumber: r.train_number,
        trainName: r.train_name,
        serviceType: r.service_type,
        direction: r.direction,
        departureTime: r.departure_time_ist,
        arrivalTime: r.arrival_time_ist,
        durationMinutes: r.duration_minutes,
        originCode: r.origin_code,
        originName: r.origin_name,
        destinationCode: r.dest_code,
        destinationName: r.dest_name,
        assignedPlatform: r.active_platform ?? r.origin_platform ?? 1,
        boardingGate: r.origin_gate,
        simulation: authoritativeSim ?? {
          trainRunId: r.train_run_id ? parseInt(String(r.train_run_id), 10) : undefined,
          runDate,
          runMode,
          originCode: r.origin_code,
          destinationCode: r.dest_code,
          direction: r.direction,
          telemetrySource: (r.telemetry_source as 'VIRTUAL_ENGINE' | 'EXTERNAL_FEED') ?? 'VIRTUAL_ENGINE',
          isSimulated: true,
          scheduleId: r.schedule_id,
          trainId: r.train_id,
          trainNumber: r.train_number,
          trainName: r.train_name,
          isRunning: Boolean(r.is_running),
          speedMultiplier: r.speed_multiplier ?? clock.speedMultiplier ?? 120,
          elapsedSimMinutes: Number(r.elapsed_sim_minutes ?? 0),
          progressRatio: Number(r.progress_ratio ?? 0),
          currentKm: Number(r.current_km ?? 0),
          currentSpeedKmh: r.is_running ? (r.current_speed_kmh ?? 0) : 0,
          currentStationCode: r.current_station_code,
          nextStationCode: r.next_station_code,
          etaNextStationMin: Number(r.eta_next_station_min ?? 0),
          etaDestinationMin: Number(r.eta_destination_min ?? r.duration_minutes),
          delayMinutes: r.delay_minutes ?? 0,
          activePlatform: r.active_platform ?? 1,
          boardingStatus: r.boarding_status ?? 'NOT_STARTED',
          phase: r.phase ?? 'SCHEDULED',
          clockIsRunning: clock.isRunning,
          clockVersion: clock.version,
          updatedAt: r.sim_updated_at?.toISOString() ?? new Date().toISOString(),
        },
      };
    });

    const totalScheduledTrains = trains.length;
    const activeTrains = trains.filter(
      (t) => t.simulation.isRunning || ['BOARDING', 'EN_ROUTE', 'APPROACHING'].includes(t.simulation.phase)
    ).length;
    const delayedTrains = trains.filter((t) => t.simulation.delayMinutes > 0).length;
    const onTimeTrains = totalScheduledTrains - delayedTrains;
    const boardingTrains = trains.filter((t) => t.simulation.boardingStatus === 'OPEN').length;
    const completedJourneys = trains.filter((t) => t.simulation.phase === 'ARRIVED').length;

    const totalPlatforms = parseInt(platformsSummaryRes.rows[0]?.total_platforms || '42', 10);
    const occupiedPlatforms = parseInt(platformsSummaryRes.rows[0]?.occupied_platforms || '0', 10);
    const bStats = bookingsStatsRes.rows[0];

    const alerts = trains
      .filter((t) => t.simulation.delayMinutes > 0 || t.simulation.boardingStatus === 'OPEN')
      .map((t) => ({
        id: `alert-${t.scheduleId}`,
        scheduleId: t.scheduleId,
        trainNumber: t.trainNumber,
        severity: t.simulation.delayMinutes > 0 ? 'WARNING' : 'INFO',
        title:
          t.simulation.delayMinutes > 0
            ? `Train ${t.trainNumber} Delayed +${t.simulation.delayMinutes}m`
            : `Train ${t.trainNumber} Boarding Open (PF ${t.assignedPlatform})`,
        detail:
          t.simulation.delayMinutes > 0
            ? `Next: ${t.simulation.nextStationCode ?? t.destinationCode} • ETA ${Math.round(t.simulation.etaDestinationMin)} min`
            : `${t.originCode} → ${t.destinationCode} • Departs ${t.departureTime}`,
      }));

    return {
      kpis: {
        totalScheduledTrains,
        activeTrains,
        onTimeTrains,
        delayedTrains,
        boardingTrains,
        completedJourneys,
        passengerBookings: parseInt(bStats?.total_bookings || '0', 10),
        activePassengerBookings: parseInt(bStats?.active_bookings || '0', 10),
        onboardPassengers: parseInt(bStats?.onboard_bookings || '0', 10),
        completedBookings: parseInt(bStats?.completed_bookings || '0', 10),
        occupiedPlatforms,
        totalPlatforms,
        platformOccupancyPct: totalPlatforms > 0 ? Math.round((occupiedPlatforms / totalPlatforms) * 100) : 0,
      },
      trains,
      clock,
      alerts,
      recentEvents: eventsRes.rows.map((e) => ({
        id: e.id,
        scheduleId: e.schedule_id,
        trainId: e.train_id,
        trainNumber: e.train_number,
        trainName: e.train_name,
        eventType: e.event_type,
        payload: e.payload,
        triggeredBy: e.triggered_by,
        createdAt: e.created_at,
      })),
      serverTimestamp: new Date().toISOString(),
    };
  }

  async listTrains(rawDate?: string, rawRunMode?: RunMode) {
    const runMode: RunMode = rawRunMode === 'SANDBOX' ? 'SANDBOX' : 'LIVE';
    const runDate =
      rawDate && /^\d{4}-\d{2}-\d{2}$/.test(rawDate)
        ? rawDate
        : await getEnvironmentActiveDate(runMode);
    const runSnapshots = await getRailwayDataProvider().listRunsForDate(runDate, runMode);
    const simByScheduleId = new Map(runSnapshots.map((s) => [s.scheduleId, s]));

    const [rows, clock] = await Promise.all([
      operationsRepository.fetchTrainsSummaryRows(runDate, runMode),
      trainSimulator.getClock(runMode),
    ]);
    return rows.map((r) => {
      const authoritativeSim = simByScheduleId.get(r.schedule_id);
      return {
        trainRunId:
          authoritativeSim?.trainRunId ??
          (r.train_run_id ? parseInt(String(r.train_run_id), 10) : undefined),
        runDate,
        runMode,
        scheduleId: r.schedule_id,
        trainId: r.train_id,
        trainNumber: r.train_number,
        trainName: r.train_name,
        serviceType: r.service_type,
        direction: r.direction,
        totalCoaches: r.total_coaches,
        maxSpeedKmh: r.max_speed_kmh,
        departureTime: r.departure_time_ist,
        arrivalTime: r.arrival_time_ist,
        durationMinutes: r.duration_minutes,
        originCode: r.origin_code,
        originName: r.origin_name,
        destinationCode: r.dest_code,
        destinationName: r.dest_name,
        assignedPlatform: r.active_platform ?? r.origin_platform ?? 1,
        boardingGate: r.origin_gate,
        stopsCount: parseInt(r.stops_count, 10),
        bookingCount: parseInt(r.booking_count, 10),
        simulation: authoritativeSim ?? {
          trainRunId: r.train_run_id ? parseInt(String(r.train_run_id), 10) : undefined,
          runDate,
          runMode,
          originCode: r.origin_code,
          destinationCode: r.dest_code,
          direction: r.direction,
          telemetrySource: (r.telemetry_source as 'VIRTUAL_ENGINE' | 'EXTERNAL_FEED') ?? 'VIRTUAL_ENGINE',
          isSimulated: true,
          scheduleId: r.schedule_id,
          trainId: r.train_id,
          trainNumber: r.train_number,
          trainName: r.train_name,
          isRunning: Boolean(r.is_running),
          speedMultiplier: r.speed_multiplier ?? clock.speedMultiplier ?? 120,
          elapsedSimMinutes: Number(r.elapsed_sim_minutes ?? 0),
          progressRatio: Number(r.progress_ratio ?? 0),
          currentKm: Number(r.current_km ?? 0),
          currentSpeedKmh: r.is_running ? (r.current_speed_kmh ?? 0) : 0,
          currentStationCode: r.current_station_code,
          nextStationCode: r.next_station_code,
          etaNextStationMin: Number(r.eta_next_station_min ?? 0),
          etaDestinationMin: Number(r.eta_destination_min ?? r.duration_minutes),
          delayMinutes: r.delay_minutes ?? 0,
          activePlatform: r.active_platform ?? 1,
          boardingStatus: r.boarding_status ?? 'NOT_STARTED',
          phase: r.phase ?? 'SCHEDULED',
          clockIsRunning: clock.isRunning,
          clockVersion: clock.version,
          updatedAt: r.sim_updated_at?.toISOString() ?? new Date().toISOString(),
        },
      };
    });
  }

  async getTrainDetail(scheduleId: number, rawDate?: string, rawRunMode?: RunMode) {
    const detail = await operationsRepository.fetchScheduleDetail(scheduleId);
    if (!detail) return null;
    const runMode: RunMode = rawRunMode === 'SANDBOX' ? 'SANDBOX' : 'LIVE';
    const runDate =
      rawDate && /^\d{4}-\d{2}-\d{2}$/.test(rawDate)
        ? rawDate
        : await getEnvironmentActiveDate(runMode);
    const simulation = await getRailwayDataProvider().getRunSnapshotBySchedule(
      scheduleId,
      runDate,
      runMode
    );
    const { schedule: s, stops, coaches, bookingStats, events } = detail;

    const stateCounts: Record<string, number> = {};
    for (const row of bookingStats) {
      stateCounts[row.journey_state] = parseInt(row.cnt, 10);
    }

    return {
      scheduleId: s.id,
      trainId: s.train_id,
      trainNumber: s.train_number,
      trainName: s.train_name,
      serviceType: s.service_type,
      direction: s.direction,
      routeName: s.route_name,
      originCode: s.origin_station_code,
      destinationCode: s.destination_station_code,
      totalDistanceKm: Number(s.total_distance_km),
      maxSpeedKmh: s.max_speed_kmh,
      totalCoaches: s.total_coaches,
      departureTime: s.departure_time_ist,
      arrivalTime: s.arrival_time_ist,
      durationMinutes: s.duration_minutes,
      stops: stops.map((r) => ({
        stopSequence: r.stop_sequence,
        stationId: r.station_id,
        code: r.code,
        name: r.name,
        shortName: r.short_name,
        scheduledArrival: r.scheduled_arrival,
        scheduledDeparture: r.scheduled_departure,
        platform: r.default_platform,
        gate: r.default_gate,
        haltMinutes: r.halt_minutes,
        distanceKm: Number(r.distance_km),
      })),
      coaches: coaches.map((c) => ({
        id: c.id,
        coachCode: c.coach_code,
        coachClass: c.coach_class,
        seatCount: c.seat_count,
        occupiedCount: parseInt(c.occupied_count, 10),
        layoutType: c.layout_type,
        positionIndex: c.position_index,
      })),
      bookingSummary: stateCounts,
      recentEvents: events,
      simulation,
    };
  }

  async listEvents(scheduleId: number | null, eventType: string) {
    const rows = await operationsRepository.fetchEvents(scheduleId, eventType);
    return rows.map((e) => ({
      id: e.id,
      scheduleId: e.schedule_id,
      trainId: e.train_id,
      trainNumber: e.train_number,
      trainName: e.train_name,
      eventType: e.event_type,
      payload: e.payload,
      triggeredBy: e.triggered_by,
      createdAt: e.created_at,
    }));
  }
}

export const fleetService = new FleetService();
