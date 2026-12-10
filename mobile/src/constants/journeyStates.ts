import type { TFunction } from 'i18next';
import { COLORS } from '../theme/tokens';
import { JourneyState } from '../types/models';

export const JOURNEY_STAGES: Array<{
  key: JourneyState;
  label: string;
  shortLabel: string;
}> = [
  { key: 'BOOKED', label: 'Booked', shortLabel: 'Booked' },
  { key: 'AT_STATION', label: 'At Station', shortLabel: 'Station' },
  { key: 'BOARDING', label: 'Boarding', shortLabel: 'Boarding' },
  { key: 'ONBOARD', label: 'Onboard', shortLabel: 'Onboard' },
  { key: 'ARRIVING', label: 'Arriving', shortLabel: 'Arriving' },
  { key: 'COMPLETED', label: 'Completed', shortLabel: 'Done' },
];

export const JOURNEY_STATE_META: Record<
  JourneyState,
  { label: string; color: string; bg: string; description: string }
> = {
  BOOKED: {
    label: 'Confirmed',
    color: COLORS.primary,
    bg: COLORS.surfaceTint,
    description: 'Ticket issued. Proceed to your origin station before departure.',
  },
  AT_STATION: {
    label: 'At Station',
    color: COLORS.info,
    bg: COLORS.infoBackground,
    description: 'Navigate through Security and Concourse to your assigned Platform.',
  },
  BOARDING: {
    label: 'Boarding Open',
    color: COLORS.warning,
    bg: COLORS.warningBackground,
    description: 'Platform gate is open. Scan your QR ticket to board.',
  },
  ONBOARD: {
    label: 'Onboard • Live',
    color: COLORS.success,
    bg: COLORS.successBackground,
    description: 'Live journey mode active. Tracking real-time corridor progress.',
  },
  ARRIVING: {
    label: 'Arriving Soon',
    color: COLORS.warning,
    bg: COLORS.warningBackground,
    description: 'Approaching destination station. Prepare your luggage.',
  },
  COMPLETED: {
    label: 'Completed',
    color: COLORS.success,
    bg: COLORS.successBackground,
    description: 'Journey completed safely.',
  },
  CANCELLED: {
    label: 'Cancelled',
    color: COLORS.error,
    bg: COLORS.errorBackground,
    description: 'This booking has been cancelled.',
  },
};

export function isLiveJourneyAllowed(state: JourneyState): boolean {
  return state === 'ONBOARD' || state === 'ARRIVING' || state === 'COMPLETED';
}

export function getLocalizedJourneyStateMeta(
  state: JourneyState,
  t: TFunction
): { label: string; shortLabel: string; color: string; bg: string; description: string } {
  const base = JOURNEY_STATE_META[state];
  return {
    label: t(`journeyStates.${state}.label`, { defaultValue: base.label }),
    shortLabel: t(`journeyStates.${state}.shortLabel`, { defaultValue: state }),
    color: base.color,
    bg: base.bg,
    description: t(`journeyStates.${state}.description`, { defaultValue: base.description }),
  };
}
