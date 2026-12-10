import {
  buildRailwayRoute,
  computeAllClassFaresInr,
  computeSegmentKm,
  CORRIDOR_CONSTANTS,
  toRailwayRouteGeoJson,
  toStationPointsGeoJson,
  type CorridorStationGeometry,
} from '@pravaha/contracts';
import { getRailwayDataProvider } from '../../providers/railway';
import { catalogRepository } from './catalog.repository';

function createHttpError(message: string, statusCode: number): Error & { statusCode: number } {
  const err = new Error(message) as Error & { statusCode: number };
  err.statusCode = statusCode;
  return err;
}

export class CatalogService {
  private stationsCache: { expiresAt: number; data: Awaited<ReturnType<CatalogService['fetchStationsUncached']>> } | null = null;
  private geoJsonCache: { expiresAt: number; data: Awaited<ReturnType<CatalogService['fetchCorridorGeoJsonUncached']>> } | null = null;
  private readonly cacheTtlMs = 60_000;

  private async fetchStationsUncached() {
    const rows = await catalogRepository.findAllStations();
    const stations = rows.map((r) => ({
      id: r.id,
      code: r.code,
      name: r.name,
      shortName: r.short_name,
      city: r.city,
      state: r.state,
      sequenceOrder: r.sequence_order,
      kmFromMumbai: Number(r.km_from_mumbai),
      isUnderground: r.is_underground,
      latitude: Number(r.latitude),
      longitude: Number(r.longitude),
      platformCount: r.platform_count,
      defaultBoardingGatePrefix: r.default_boarding_gate_prefix,
      tagline: r.tagline,
      parkingInfo: r.parking_info,
      taxiInfo: r.taxi_info,
      facilities: r.facilities,
      accessibilityNotes: r.accessibility_notes,
    }));

    return {
      corridor: CORRIDOR_CONSTANTS.corridorName,
      totalDistanceKm: CORRIDOR_CONSTANTS.totalDistanceKm,
      stationCount: stations.length,
      stations,
    };
  }

  async listStations() {
    const now = Date.now();
    if (this.stationsCache && now < this.stationsCache.expiresAt) {
      return this.stationsCache.data;
    }
    const data = await this.fetchStationsUncached();
    if (data.stationCount > 0) {
      this.stationsCache = { expiresAt: now + this.cacheTtlMs, data };
    }
    return data;
  }

  private async fetchCorridorGeoJsonUncached() {
    const rows = await catalogRepository.findAllStations();
    const stations: CorridorStationGeometry[] = rows.map((r) => ({
      code: r.code,
      name: r.name,
      shortName: r.short_name,
      city: r.city,
      state: r.state,
      sequenceOrder: r.sequence_order,
      kmFromMumbai: Number(r.km_from_mumbai),
      latitude: Number(r.latitude),
      longitude: Number(r.longitude),
      isUnderground: Boolean(r.is_underground),
    }));
    const ordered = stations.sort((a, b) => a.sequenceOrder - b.sequenceOrder);
    const route = buildRailwayRoute(ordered.length > 0 ? ordered : undefined);
    return {
      corridor: CORRIDOR_CONSTANTS.corridorName,
      geometryMode: route.geometryMode,
      geometryNotice: CORRIDOR_CONSTANTS.corridorGeometryNotice,
      route,
      routeGeoJson: toRailwayRouteGeoJson(ordered.length > 0 ? ordered : undefined),
      stationsGeoJson: toStationPointsGeoJson(ordered.length > 0 ? ordered : undefined),
    };
  }

  async getCorridorGeoJson() {
    const now = Date.now();
    if (this.geoJsonCache && now < this.geoJsonCache.expiresAt) {
      return this.geoJsonCache.data;
    }
    const data = await this.fetchCorridorGeoJsonUncached();
    if (data.route.stations.length > 0) {
      this.geoJsonCache = { expiresAt: now + this.cacheTtlMs, data };
    }
    return data;
  }

  async getStationByCode(rawCode: string) {
    const code = rawCode.toUpperCase();
    const found = await catalogRepository.findStationByCode(code);
    if (!found) {
      throw createHttpError(`Station ${code} not found on MAHSR corridor`, 404);
    }
    const { station: r, platforms } = found;
    return {
      id: r.id,
      code: r.code,
      name: r.name,
      shortName: r.short_name,
      city: r.city,
      state: r.state,
      sequenceOrder: r.sequence_order,
      kmFromMumbai: Number(r.km_from_mumbai),
      isUnderground: r.is_underground,
      latitude: Number(r.latitude),
      longitude: Number(r.longitude),
      platformCount: r.platform_count,
      defaultBoardingGatePrefix: r.default_boarding_gate_prefix,
      tagline: r.tagline,
      parkingInfo: r.parking_info,
      taxiInfo: r.taxi_info,
      facilities: r.facilities,
      accessibilityNotes: r.accessibility_notes,
      platforms: platforms.map((p) => ({
        platformNumber: p.platform_number,
        boardingGate: p.boarding_gate,
        status: p.status,
      })),
      prototypeNotice:
        'Illustrative station layout prototype for PRAVAHA on the MAHSR corridor. Not an official NHSRCL as-built architectural plan.',
    };
  }

  async searchTrains(params: {
    from: string;
    to: string;
    date?: string;
    passengers: number;
    serviceType?: string;
  }) {
    const fromCode = params.from.toUpperCase();
    const toCode = params.to.toUpperCase();
    const travelDate = params.date || new Date().toISOString().slice(0, 10);

    if (fromCode === toCode) {
      throw createHttpError('Origin and destination stations cannot be the same', 400);
    }

    const foundStations = await catalogRepository.findStationSequencesByCodes(fromCode, toCode);
    const fromSt = foundStations.find((s) => s.code === fromCode);
    const toSt = foundStations.find((s) => s.code === toCode);

    if (!fromSt || !toSt) {
      throw createHttpError('Invalid MAHSR station code supplied', 404);
    }

    const direction = toSt.sequence_order > fromSt.sequence_order ? 'NORTHBOUND' : 'SOUTHBOUND';
    const schedules = await catalogRepository.searchDirectionalSchedules(
      fromSt.id,
      toSt.id,
      direction,
      params.serviceType || 'ALL'
    );

    const results = await Promise.all(
      schedules.map(async (row) => {
        const durationMin = Number(row.to_arr_offset) - Number(row.from_dep_offset);
        const segmentKm = computeSegmentKm(Number(row.from_km), Number(row.to_km));
        const computedFares = computeAllClassFaresInr(
          {
            STANDARD: row.base_fare_standard,
            EXECUTIVE: row.base_fare_executive,
            BUSINESS: row.base_fare_business,
          },
          Number(row.from_km),
          Number(row.to_km)
        );

        const [stopsRows, availRows] = await Promise.all([
          catalogRepository.findSegmentStops(row.schedule_id, row.from_seq, row.to_seq),
          catalogRepository.findClassAvailability(
            row.schedule_id,
            travelDate,
            row.train_id,
            row.from_seq,
            row.to_seq
          ),
        ]);

        const classes: Record<string, { fareInr: number; availableSeats: number; totalSeats: number }> = {
          STANDARD: { fareInr: computedFares.STANDARD, availableSeats: 0, totalSeats: 0 },
          EXECUTIVE: { fareInr: computedFares.EXECUTIVE, availableSeats: 0, totalSeats: 0 },
          BUSINESS: { fareInr: computedFares.BUSINESS, availableSeats: 0, totalSeats: 0 },
        };

        let totalAvailable = 0;
        for (const a of availRows) {
          const total = parseInt(a.total_seats, 10);
          const booked = parseInt(a.booked_seats, 10);
          const avail = Math.max(0, total - booked);
          totalAvailable += avail;
          if (classes[a.coach_class]) {
            classes[a.coach_class].availableSeats = avail;
            classes[a.coach_class].totalSeats = total;
          }
        }

        return {
          scheduleId: row.schedule_id,
          trainId: row.train_id,
          trainNumber: row.train_number,
          trainName: row.train_name,
          serviceType: row.service_type,
          direction: row.direction,
          maxSpeedKmh: row.max_speed_kmh,
          travelDate,
          origin: {
            code: fromSt.code,
            name: fromSt.name,
            departureTime: row.origin_departure,
            platform: row.origin_platform,
            gate: row.origin_gate,
          },
          destination: {
            code: toSt.code,
            name: toSt.name,
            arrivalTime: row.dest_arrival,
          },
          durationMinutes: durationMin,
          distanceKm: Number(segmentKm.toFixed(1)),
          intermediateStopsCount: Math.max(0, stopsRows.length - 2),
          stops: stopsRows.map((st) => ({
            stopSequence: st.stop_sequence,
            code: st.code,
            name: st.name,
            shortName: st.short_name,
            arrivalTime: st.scheduled_arrival,
            departureTime: st.scheduled_departure,
            haltMinutes: st.halt_minutes,
            platform: st.default_platform,
          })),
          classes,
          totalAvailableSeats: totalAvailable,
          meetsPassengerCount: totalAvailable >= params.passengers,
          isIllustrative: row.is_illustrative,
          disclaimer: 'Illustrative schedule & sample fare for PRAVAHA corridor demonstration.',
        };
      })
    );

    return {
      query: { from: fromCode, to: toCode, date: travelDate, passengers: params.passengers, direction },
      count: results.length,
      trains: results,
    };
  }

  async getScheduleDetail(scheduleId: number) {
    const found = await catalogRepository.findScheduleDetail(scheduleId);
    if (!found) {
      throw createHttpError('Train schedule not found', 404);
    }
    const { schedule: s, stops, coaches } = found;
    const simulation = await getRailwayDataProvider().getRunSnapshotBySchedule(scheduleId);

    return {
      scheduleId: s.id,
      trainId: s.train_id,
      trainNumber: s.train_number,
      trainName: s.train_name,
      serviceType: s.service_type,
      direction: s.direction,
      routeName: s.route_name,
      totalDistanceKm: Number(s.total_distance_km),
      maxSpeedKmh: s.max_speed_kmh,
      totalCoaches: s.total_coaches,
      departureTime: s.departure_time_ist,
      arrivalTime: s.arrival_time_ist,
      durationMinutes: s.duration_minutes,
      fares: {
        STANDARD: s.base_fare_standard,
        EXECUTIVE: s.base_fare_executive,
        BUSINESS: s.base_fare_business,
      },
      isIllustrative: s.is_illustrative,
      disclaimer: 'Illustrative timetable and fare figures — not official NHSRCL operating schedules.',
      stops: stops.map((r) => ({
        stopSequence: r.stop_sequence,
        stationId: r.station_id,
        code: r.code,
        name: r.name,
        shortName: r.short_name,
        city: r.city,
        isUnderground: r.is_underground,
        scheduledArrival: r.scheduled_arrival,
        scheduledDeparture: r.scheduled_departure,
        arrivalOffsetMin: r.arrival_offset_min,
        departureOffsetMin: r.departure_offset_min,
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
        layoutType: c.layout_type,
        positionIndex: c.position_index,
      })),
      simulation,
    };
  }

  async getSeats(
    scheduleId: number,
    rawDate: unknown,
    currentUserId?: string,
    fromCode?: unknown,
    toCode?: unknown,
    runModeRaw?: unknown
  ) {
    const travelDate =
      typeof rawDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(rawDate)
        ? rawDate
        : new Date().toISOString().slice(0, 10);
    const from = typeof fromCode === 'string' && fromCode.trim() ? fromCode.trim().toUpperCase() : undefined;
    const to = typeof toCode === 'string' && toCode.trim() ? toCode.trim().toUpperCase() : undefined;
    const runMode = runModeRaw === 'SANDBOX' ? 'SANDBOX' : 'LIVE';

    const found = await catalogRepository.findSeatsForSchedule(scheduleId, travelDate, from, to, runMode);
    if (!found) {
      throw createHttpError('Schedule not found', 404);
    }

    const seatsByCoach = new Map<number, unknown[]>();
    for (const row of found.seats) {
      const lockedByOther = Boolean(row.locked_by_user_id) && row.locked_by_user_id !== currentUserId;
      const status = row.is_booked || lockedByOther ? 'OCCUPIED' : 'AVAILABLE';
      const list = seatsByCoach.get(row.coach_id) ?? [];
      list.push({
        id: row.id,
        seatNumber: row.seat_number,
        rowNum: row.row_num,
        colLetter: row.col_letter,
        seatType: row.seat_type,
        isAccessible: row.is_accessible,
        status,
        lockedByMe: Boolean(row.locked_by_user_id) && row.locked_by_user_id === currentUserId,
      });
      seatsByCoach.set(row.coach_id, list);
    }

    return {
      scheduleId,
      travelDate,
      segmentRange: { fromStopSequence: found.fromSeq, toStopSequence: found.toSeq },
      coaches: found.coaches.map((c) => ({
        id: c.id,
        coachCode: c.coach_code,
        coachClass: c.coach_class,
        seatCount: c.seat_count,
        layoutType: c.layout_type,
        positionIndex: c.position_index,
        seats: seatsByCoach.get(c.id) ?? [],
      })),
    };
  }
}

export const catalogService = new CatalogService();
