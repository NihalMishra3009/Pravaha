import type { JourneyOrchestrationSnapshot } from '@pravaha/contracts';
import type { TFunction } from 'i18next';
import { BookingDetail, BookingPassenger, JourneyState } from '../types/models';

const ACTIVE_STATE_PRIORITY: Record<JourneyState, number> = {
  ONBOARD: 0,
  ARRIVING: 1,
  BOARDING: 2,
  AT_STATION: 3,
  BOOKED: 4,
  COMPLETED: 5,
  CANCELLED: 6,
};

export function isBookingCancelled(booking: BookingDetail): boolean {
  const payStatus = String(booking.paymentStatus || '').toUpperCase();
  return (
    booking.journeyState === 'CANCELLED' ||
    booking.ticket?.status === 'CANCELLED' ||
    payStatus === 'CANCELLED' ||
    payStatus === 'FAILED'
  );
}

export function isBookingCompleted(booking: BookingDetail): boolean {
  return !isBookingCancelled(booking) && booking.journeyState === 'COMPLETED';
}

export function isBookingPaymentConfirmed(booking: BookingDetail): boolean {
  const payStatus = String(booking.paymentStatus || '').toUpperCase();
  if (!payStatus) return true;
  return payStatus === 'CONFIRMED' || payStatus === 'PAID' || payStatus === 'SUCCEEDED';
}

export function isConfirmedActiveBooking(booking: BookingDetail): boolean {
  if (isBookingCancelled(booking) || isBookingCompleted(booking)) {
    return false;
  }
  if (!isBookingPaymentConfirmed(booking)) {
    return false;
  }
  return (
    booking.journeyState === 'BOOKED' ||
    booking.journeyState === 'AT_STATION' ||
    booking.journeyState === 'BOARDING' ||
    booking.journeyState === 'ONBOARD' ||
    booking.journeyState === 'ARRIVING'
  );
}

function compareActiveBookings(a: BookingDetail, b: BookingDetail): number {
  const pDiff = ACTIVE_STATE_PRIORITY[a.journeyState] - ACTIVE_STATE_PRIORITY[b.journeyState];
  if (pDiff !== 0) return pDiff;

  const dateDiff = (a.travelDate || '').localeCompare(b.travelDate || '');
  if (dateDiff !== 0) return dateDiff;

  const timeDiff = (a.origin?.departureTime || '').localeCompare(b.origin?.departureTime || '');
  if (timeDiff !== 0) return timeDiff;

  return (b.createdAt || '').localeCompare(a.createdAt || '');
}

function compareMostRecentFirst(a: BookingDetail, b: BookingDetail): number {
  const dateDiff = (b.travelDate || '').localeCompare(a.travelDate || '');
  if (dateDiff !== 0) return dateDiff;
  return (b.updatedAt || b.createdAt || '').localeCompare(a.updatedAt || a.createdAt || '');
}

export function selectPrimaryActiveBooking(
  bookings: BookingDetail[],
  selectedBookingId?: string | null
): BookingDetail | null {
  const active = bookings.filter(isConfirmedActiveBooking).sort(compareActiveBookings);
  if (active.length === 0) return null;
  if (selectedBookingId) {
    const selected = active.find((b) => b.id === selectedBookingId);
    if (selected) return selected;
  }
  return active[0];
}

export interface HomeBookingViewState {
  mode: 'ACTIVE_JOURNEY' | 'PLANNER';
  activeBookings: BookingDetail[];
  primaryActiveBooking: BookingDetail | null;
  completedBookings: BookingDetail[];
  cancelledCount: number;
}

export function deriveHomeBookingViewState(
  bookings: BookingDetail[],
  selectedBookingId?: string | null
): HomeBookingViewState {
  const activeBookings = bookings.filter(isConfirmedActiveBooking).sort(compareActiveBookings);
  const completedBookings = bookings.filter(isBookingCompleted).sort(compareMostRecentFirst);
  const cancelledCount = bookings.filter(isBookingCancelled).length;
  const primaryActiveBooking = selectPrimaryActiveBooking(activeBookings, selectedBookingId);

  return {
    mode: activeBookings.length > 0 ? 'ACTIVE_JOURNEY' : 'PLANNER',
    activeBookings,
    primaryActiveBooking,
    completedBookings,
    cancelledCount,
  };
}

export function resolveRouteStationCodeForBooking(booking: BookingDetail): string {
  return booking.journeyState === 'ARRIVING' ? booking.destination.code : booking.origin.code;
}

export function formatCoachSeatSummary(passengers: BookingPassenger[], t: TFunction): string {
  if (!passengers || passengers.length === 0) {
    return t('home.seatPending');
  }
  if (passengers.length === 1) {
    const p = passengers[0];
    return `${t('common.coach')} ${p.coachCode} • ${t('common.seat')} ${p.seatNumber}`;
  }
  return passengers.map((p) => `${p.coachCode}-${p.seatNumber}`).join(', ');
}

export function buildActiveJourneyNextStep(params: {
  booking: BookingDetail;
  orchestration?: JourneyOrchestrationSnapshot;
  originDisplayName: string;
  destDisplayName: string;
  resolvedPlatform?: number | null;
  resolvedGate?: string | null;
  delayMinutes?: number;
  t: TFunction;
}): string {
  const {
    booking,
    orchestration,
    originDisplayName,
    destDisplayName,
    resolvedPlatform,
    resolvedGate,
    delayMinutes = 0,
    t,
  } = params;

  if (orchestration?.primaryRecommendation?.description) {
    return orchestration.primaryRecommendation.description;
  }

  const platformStr =
    resolvedPlatform && resolvedPlatform > 0 ? String(resolvedPlatform) : t('home.tbaShort');
  const gateStr = resolvedGate || booking.boardingGate || t('home.tbaShort');
  const firstCoach = booking.passengers[0]?.coachCode || '';

  if (booking.journeyState === 'ONBOARD') {
    return delayMinutes > 0
      ? t('home.nextStepOnboardDelayed', { dest: destDisplayName, mins: delayMinutes })
      : t('home.nextStepOnboard', { dest: destDisplayName });
  }
  if (booking.journeyState === 'ARRIVING') {
    return t('home.nextStepArriving', { dest: destDisplayName });
  }
  if (booking.journeyState === 'BOARDING' || booking.boardingStatus === 'OPEN') {
    return firstCoach
      ? t('home.nextStepBoardingCoach', {
          platform: platformStr,
          gate: gateStr,
          coach: firstCoach,
        })
      : t('home.nextStepBoarding', { platform: platformStr, gate: gateStr });
  }
  if (booking.journeyState === 'AT_STATION') {
    return t('home.nextStepAtStation', { platform: platformStr, gate: gateStr });
  }

  return t('home.nextStepBooked', {
    origin: originDisplayName,
    platform: platformStr,
    gate: gateStr,
  });
}
