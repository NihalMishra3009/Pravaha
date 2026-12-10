import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import i18n from '../i18n';
import {
  buildActiveJourneyNextStep,
  deriveHomeBookingViewState,
  formatCoachSeatSummary,
  isBookingCancelled,
  isBookingCompleted,
  isConfirmedActiveBooking,
  resolveRouteStationCodeForBooking,
} from '../services/activeJourneyUtils';
import type { BookingDetail } from '../types/models';

function makeBooking(overrides: Partial<BookingDetail> = {}): BookingDetail {
  return {
    id: overrides.id ?? 'bk-1',
    bookingRef: overrides.bookingRef ?? 'PRV-100001',
    userId: 'usr-1',
    scheduleId: 1,
    trainRunId: 10,
    trainId: 1,
    trainNumber: '89101',
    trainName: 'MAHSR Bullet Express',
    serviceType: 'LIMITED_STOP',
    direction: 'NORTHBOUND',
    travelDate: '2026-12-12',
    origin: {
      code: 'MUM',
      name: 'Mumbai BKC',
      city: 'Mumbai',
      departureTime: '06:35',
    },
    destination: {
      code: 'SBR',
      name: 'Sabarmati',
      city: 'Ahmedabad',
      arrivalTime: '08:42',
    },
    durationMinutes: 127,
    coachClass: 'EXECUTIVE',
    journeyState: 'BOOKED',
    totalFareInr: 3450,
    fareBreakdown: {
      baseFareTotal: 3000,
      convenienceFee: 150,
      gstInr: 300,
      totalFareInr: 3450,
    },
    assignedPlatform: 2,
    boardingGate: 'G-BKC-2',
    boardingStatus: 'NOT_STARTED',
    paymentStatus: 'CONFIRMED',
    assistanceRequested: false,
    assistanceNote: null,
    createdAt: '2026-12-10T09:00:00.000Z',
    updatedAt: '2026-12-10T09:00:00.000Z',
    passengers: [
      {
        id: 'pax-1',
        fullName: 'Nihal Mishra',
        age: 24,
        gender: 'MALE',
        idType: 'AADHAAR',
        idLast4: '4321',
        seatId: 12,
        coachCode: 'E1',
        coachPosition: 2,
        seatNumber: '12A',
        passengerFareInr: 3000,
        accessibilityNeed: false,
      },
    ],
    ticket: {
      id: 'tkt-1',
      ticketCode: 'TKT-PRV-1',
      qrPayload: 'PRV|bk-1|sig',
      qrSignature: 'sig',
      status: 'VALID',
      issuedAt: '2026-12-10T09:00:00.000Z',
    },
    journeyHistory: [],
    simulation: null,
    ...overrides,
  };
}

describe('Plan Screen — Active Journey State & Post-Booking Dashboard Logic', () => {
  it('shows journey planner mode when user has no bookings', () => {
    const view = deriveHomeBookingViewState([], null);
    assert.equal(view.mode, 'PLANNER');
    assert.equal(view.activeBookings.length, 0);
    assert.equal(view.primaryActiveBooking, null);
    assert.equal(view.completedBookings.length, 0);
  });

  it('replaces planner with active journey mode when a confirmed booking exists', () => {
    const confirmed = makeBooking({ id: 'bk-active', journeyState: 'BOOKED' });
    const view = deriveHomeBookingViewState([confirmed], null);
    assert.equal(view.mode, 'ACTIVE_JOURNEY');
    assert.equal(view.activeBookings.length, 1);
    assert.equal(view.primaryActiveBooking?.id, 'bk-active');
    assert.equal(isConfirmedActiveBooking(confirmed), true);
  });

  it('does not treat cancelled, failed, or pending bookings as active journeys', () => {
    const cancelled = makeBooking({ id: 'bk-canc', journeyState: 'CANCELLED' });
    const cancelledTicket = makeBooking({
      id: 'bk-tkt-canc',
      journeyState: 'BOOKED',
      ticket: {
        id: 't-2',
        ticketCode: 'TKT-2',
        qrPayload: 'x',
        qrSignature: 'y',
        status: 'CANCELLED',
        issuedAt: '2026-12-10T09:00:00.000Z',
      },
    });
    const pendingPay = makeBooking({ id: 'bk-pend', paymentStatus: 'PENDING' });
    const failedPay = makeBooking({ id: 'bk-fail', paymentStatus: 'FAILED' });

    assert.equal(isBookingCancelled(cancelled), true);
    assert.equal(isBookingCancelled(cancelledTicket), true);
    assert.equal(isBookingCancelled(failedPay), true);

    const view = deriveHomeBookingViewState(
      [cancelled, cancelledTicket, pendingPay, failedPay],
      'bk-canc'
    );
    assert.equal(view.mode, 'PLANNER');
    assert.equal(view.activeBookings.length, 0);
    assert.equal(view.primaryActiveBooking, null);
    assert.equal(view.cancelledCount, 3);
  });

  it('separates completed journeys cleanly and returns to planner mode when no active ticket remains', () => {
    const completed = makeBooking({
      id: 'bk-done',
      journeyState: 'COMPLETED',
      travelDate: '2026-12-08',
    });
    const cancelled = makeBooking({ id: 'bk-canc', journeyState: 'CANCELLED' });

    assert.equal(isBookingCompleted(completed), true);

    const view = deriveHomeBookingViewState([cancelled, completed], null);
    assert.equal(view.mode, 'PLANNER');
    assert.equal(view.activeBookings.length, 0);
    assert.equal(view.completedBookings.length, 1);
    assert.equal(view.completedBookings[0].id, 'bk-done');
  });

  it('handles multiple upcoming confirmed tickets without hiding any and honors selectedBookingId', () => {
    const futureBooked = makeBooking({
      id: 'bk-later',
      bookingRef: 'PRV-222222',
      travelDate: '2026-12-15',
      journeyState: 'BOOKED',
      origin: { code: 'SUR', name: 'Surat', city: 'Surat', departureTime: '09:15' },
      destination: { code: 'ADI', name: 'Ahmedabad', city: 'Ahmedabad', arrivalTime: '10:30' },
    });
    const immediateBoarding = makeBooking({
      id: 'bk-now',
      bookingRef: 'PRV-111111',
      travelDate: '2026-12-12',
      journeyState: 'BOARDING',
      boardingStatus: 'OPEN',
    });

    const defaultView = deriveHomeBookingViewState([futureBooked, immediateBoarding], null);
    assert.equal(defaultView.mode, 'ACTIVE_JOURNEY');
    assert.equal(defaultView.activeBookings.length, 2);
    assert.equal(defaultView.primaryActiveBooking?.id, 'bk-now');

    const switchedView = deriveHomeBookingViewState([futureBooked, immediateBoarding], 'bk-later');
    assert.equal(switchedView.primaryActiveBooking?.id, 'bk-later');
  });

  it('resolves station navigation target, coach/seat summary, and next-step instruction accurately', () => {
    const t = i18n.getFixedT('en');
    const multiPax = makeBooking({
      journeyState: 'BOARDING',
      boardingStatus: 'OPEN',
      passengers: [
        {
          id: 'p1',
          fullName: 'Aarav',
          age: 29,
          gender: 'MALE',
          idType: 'AADHAAR',
          idLast4: '1111',
          seatId: 1,
          coachCode: 'E1',
          coachPosition: 2,
          seatNumber: '12A',
          passengerFareInr: 1500,
          accessibilityNeed: false,
        },
        {
          id: 'p2',
          fullName: 'Meera',
          age: 27,
          gender: 'FEMALE',
          idType: 'AADHAAR',
          idLast4: '2222',
          seatId: 2,
          coachCode: 'E1',
          coachPosition: 2,
          seatNumber: '12B',
          passengerFareInr: 1500,
          accessibilityNeed: false,
        },
      ],
    });

    assert.equal(resolveRouteStationCodeForBooking(multiPax), 'MUM');
    assert.equal(
      resolveRouteStationCodeForBooking(makeBooking({ journeyState: 'ARRIVING' })),
      'SBR'
    );
    assert.equal(formatCoachSeatSummary(multiPax.passengers, t), 'E1-12A, E1-12B');
    assert.equal(
      formatCoachSeatSummary(makeBooking().passengers, t),
      'Coach E1 • Seat 12A'
    );

    const step = buildActiveJourneyNextStep({
      booking: multiPax,
      originDisplayName: 'Mumbai BKC',
      destDisplayName: 'Sabarmati',
      resolvedPlatform: 3,
      resolvedGate: 'G-BKC-3',
      t,
    });
    assert.ok(step.includes('Platform 3'));
    assert.ok(step.includes('G-BKC-3'));
    assert.ok(step.includes('E1'));
  });
});
