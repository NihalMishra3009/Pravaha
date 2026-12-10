import type { SimulationClockDto } from '@pravaha/contracts';
import { formatLocaleNumber } from '../i18n/localeFormat';
import type { LanguageCode, SimulationStateSnapshot } from '../types/models';

export function formatClockIst(
  simMinutesSinceMidnight?: number | null,
  lang: LanguageCode = 'en',
  tzLabel = 'IST'
): string {
  if (simMinutesSinceMidnight === null || simMinutesSinceMidnight === undefined) {
    return `--:-- ${tzLabel}`;
  }
  const clamped = Math.max(0, Math.min(1439, Math.floor(simMinutesSinceMidnight)));
  const hh = formatLocaleNumber(Math.floor(clamped / 60), lang, { minimumIntegerDigits: 2 });
  const mm = formatLocaleNumber(clamped % 60, lang, { minimumIntegerDigits: 2 });
  return `${hh}:${mm} ${tzLabel}`;
}

/**
 * Accepts only monotonically newer authoritative simulation clock snapshots
 * (never lets stale HTTP responses or out-of-order WS frames regress the clock).
 */
export function reconcileClockSnapshot(
  prev: SimulationClockDto | null,
  incoming: SimulationClockDto
): SimulationClockDto {
  if (!prev) {
    return incoming;
  }
  if (incoming.environment !== prev.environment) return incoming;
  if (incoming.version < prev.version) {
    return prev;
  }
  if (incoming.version === prev.version) {
    const prevMs = Date.parse(prev.updatedAt);
    const incMs = Date.parse(incoming.updatedAt);
    if (Number.isFinite(prevMs) && Number.isFinite(incMs) && incMs < prevMs) {
      return prev;
    }
    if (
      incoming.activeRunDate === prev.activeRunDate &&
      incoming.isRunning === prev.isRunning &&
      incoming.speedMultiplier === prev.speedMultiplier &&
      incoming.simMinutesSinceMidnight < prev.simMinutesSinceMidnight
    ) {
      return prev;
    }
  }
  return incoming;
}

export function normalizeRunId(id?: number | string | null): number | null {
  if (id === null || id === undefined) return null;
  const n = typeof id === 'number' ? id : parseInt(String(id), 10);
  return Number.isFinite(n) && n > 0 ? n : null;
}

/**
 * Reconciles train run telemetry safely:
 * - Rejects frames belonging to a different `trainRunId` when a passenger booking pins a specific run.
 * - Rejects stale out-of-order updates based on `updatedAt` timestamp and monotonic run progression.
 */
export function reconcileRunSimulation(
  prev: SimulationStateSnapshot | undefined,
  incoming: SimulationStateSnapshot,
  pinnedTrainRunId?: number | string | null
): SimulationStateSnapshot | undefined {
  const pinnedNum = normalizeRunId(pinnedTrainRunId);
  const incomingNum = normalizeRunId(incoming.trainRunId);
  if (pinnedNum && incomingNum && incomingNum !== pinnedNum) {
    return prev;
  }

  const normalizedIncoming: SimulationStateSnapshot =
    incomingNum && incoming.trainRunId !== incomingNum
      ? { ...incoming, trainRunId: incomingNum }
      : incoming;

  if (!prev) {
    return normalizedIncoming;
  }

  const prevRunNum = normalizeRunId(prev.trainRunId);
  if (prevRunNum && incomingNum && prevRunNum !== incomingNum) {
    return normalizedIncoming;
  }

  const isReset = normalizedIncoming.phase === 'SCHEDULED' && normalizedIncoming.elapsedSimMinutes === 0;
  const isCancelled = normalizedIncoming.phase === 'CANCELLED';

  if (!isReset && !isCancelled) {
    if (
      typeof normalizedIncoming.eventSeq === 'number' &&
      typeof prev.eventSeq === 'number' &&
      normalizedIncoming.eventSeq < prev.eventSeq
    ) {
      return prev;
    }

    if (prev.phase === 'ARRIVED' && normalizedIncoming.phase !== 'ARRIVED') {
      return prev;
    }

    const prevMs = Date.parse(prev.updatedAt);
    const incMs = Date.parse(normalizedIncoming.updatedAt);
    if (Number.isFinite(prevMs) && Number.isFinite(incMs) && incMs < prevMs) {
      return prev;
    }

    if (
      prev.phase !== 'SCHEDULED' &&
      normalizedIncoming.elapsedSimMinutes < prev.elapsedSimMinutes
    ) {
      return prev;
    }
  }

  return normalizedIncoming;
}
