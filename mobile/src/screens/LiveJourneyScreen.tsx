import type { JourneyRecoveryOfferDto } from '@pravaha/contracts';
import { BottomTabNavigationProp } from '@react-navigation/bottom-tabs';
import { CompositeNavigationProp, RouteProp, useNavigation, useRoute } from '@react-navigation/native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, StyleSheet, Text, View } from 'react-native';
import Animated, {
  Easing,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import { AppButton } from '../components/AppButton';
import { AppCard } from '../components/AppCard';
import { AppIcon } from '../components/AppIcon';
import { BrandGradientBar } from '../components/BrandGradientBar';
import { ScreenContainer } from '../components/ScreenContainer';
import { EmptyStateCard, OfflineBannerCard } from '../components/StateFeedbackCard';
import { StatusBadge } from '../components/StatusBadge';
import {
  getLocalizedJourneyStateMeta,
  isLiveJourneyAllowed,
  JOURNEY_STAGES,
} from '../constants/journeyStates';
import { formatCurrencyInr } from '../constants/stations';
import { useApp } from '../context/AppContext';
import {
  formatLocaleNumber,
  formatLocaleTime,
  localizeDigits,
} from '../i18n/localeFormat';
import { MainTabParamList, RootStackParamList } from '../navigation/types';
import { formatClockIst } from '../services/clockSync';
import { COLORS, FONT_FAMILIES, MOTION, RADII, SPACING, TYPOGRAPHY } from '../theme/tokens';

type JourneyNav = CompositeNavigationProp<
  BottomTabNavigationProp<MainTabParamList, 'JourneyTab'>,
  NativeStackNavigationProp<RootStackParamList>
>;

export const LiveJourneyScreen: React.FC = () => {
  const { t } = useTranslation();
  const route = useRoute<RouteProp<MainTabParamList, 'JourneyTab'>>();
  const navigation = useNavigation<JourneyNav>();
  const reducedMotion = useReducedMotion();
  const {
    language,
    activeBooking,
    setSelectedBookingId,
    simulationBySchedule,
    simulationByRun,
    simulationClock,
    isOnline,
    dataFreshnessLabel,
    pendingOfflineActionsCount,
    orchestrationByBooking,
    recoveryByBooking,
    refreshSimulation,
    refreshClock,
    refreshOrchestration,
    refreshRecovery,
    acknowledgeRecommendation,
    acceptRecoveryOffer,
    requestRecoveryAssistance,
  } = useApp();

  useEffect(() => {
    if (route.params?.bookingId) {
      setSelectedBookingId(route.params.bookingId);
    }
  }, [route.params?.bookingId, setSelectedBookingId]);

  const [recoveryBusyId, setRecoveryBusyId] = useState<string | null>(null);

  const bookedRunId =
    activeBooking?.trainRunId != null ? Number(activeBooking.trainRunId) : undefined;
  const sim = activeBooking
    ? (bookedRunId ? simulationByRun[bookedRunId] : undefined) ??
      simulationBySchedule[activeBooking.scheduleId] ??
      activeBooking.simulation
    : null;
  const orch = activeBooking ? orchestrationByBooking[activeBooking.id] : undefined;
  const offers = activeBooking ? recoveryByBooking[activeBooking.id] ?? [] : [];

  const progressAnim = useSharedValue(sim?.progressRatio ?? 0);

  useEffect(() => {
    const nextVal = sim?.progressRatio ?? 0;
    progressAnim.value = reducedMotion
      ? nextVal
      : withTiming(nextVal, {
          duration: MOTION.standard,
          easing: Easing.out(Easing.cubic),
        });
  }, [sim?.progressRatio, progressAnim, reducedMotion]);

  const progressFillStyle = useAnimatedStyle(() => ({
    width: `${Math.max(4, Math.min(100, progressAnim.value * 100))}%`,
  }));

  useEffect(() => {
    if (!activeBooking) return;
    void refreshSimulation(activeBooking.scheduleId, {
      ...(activeBooking.trainRunId ? { trainRunId: activeBooking.trainRunId } : {}),
      runDate: activeBooking.travelDate,
    });
    void refreshClock();
    void refreshOrchestration(activeBooking.id);
    void refreshRecovery(activeBooking.id);
  }, [
    activeBooking?.id,
    activeBooking?.scheduleId,
    activeBooking?.trainRunId,
    activeBooking?.travelDate,
    refreshClock,
    refreshOrchestration,
    refreshRecovery,
    refreshSimulation,
  ]);

  const handleAcceptRecovery = (offer: JourneyRecoveryOfferDto) => {
    Alert.alert(
      t('liveJourney.confirmSwitchTitle'),
      t('liveJourney.confirmSwitchBody', {
        number: localizeDigits(offer.candidateTrainNumber ?? '', language),
        time: `${formatLocaleTime(offer.candidateDepartureIst ?? '', language)} ${t('liveJourney.istLabel')}`,
      }),
      [
        { text: t('liveJourney.keepBooking'), style: 'cancel' },
        {
          text: t('liveJourney.confirmSwitchAction'),
          onPress: () => {
            setRecoveryBusyId(offer.id);
            void acceptRecoveryOffer(offer.id)
              .then((nextB) => {
                if (nextB) {
                  Alert.alert(
                    t('liveJourney.rebookedTitle'),
                    t('liveJourney.rebookedBody', {
                      ref: nextB.bookingRef,
                      platform: formatLocaleNumber(nextB.assignedPlatform, language),
                    })
                  );
                }
              })
              .catch((e) => Alert.alert(t('liveJourney.recoveryFailed'), (e as Error).message))
              .finally(() => setRecoveryBusyId(null));
          },
        },
      ]
    );
  };

  const handleRequestAssist = async (offer: JourneyRecoveryOfferDto) => {
    if (!activeBooking) return;
    setRecoveryBusyId(offer.id);
    try {
      await requestRecoveryAssistance(offer.id, activeBooking.id);
      Alert.alert(
        t('liveJourney.assistRequestedTitle'),
        t('liveJourney.assistRequestedBody')
      );
    } catch (e) {
      Alert.alert(t('liveJourney.requestFailed'), (e as Error).message);
    } finally {
      setRecoveryBusyId(null);
    }
  };

  const readinessColors = (cat?: string) => {
    if (cat === 'CRITICAL') return { c: COLORS.error, bg: COLORS.errorBackground };
    if (cat === 'AT_RISK' || cat === 'ATTENTION_REQUIRED') {
      return { c: COLORS.warning, bg: COLORS.warningBackground };
    }
    return { c: COLORS.success, bg: COLORS.successBackground };
  };

  const renderIntelligenceCards = () => {
    if (!activeBooking) return null;
    const activeOffers = offers.filter((o) => o.status === 'OFFERED' || o.status === 'ASSISTANCE_REQUESTED');
    const rc = readinessColors(orch?.readiness.category);

    return (
      <>
        {!isOnline || pendingOfflineActionsCount > 0 ? (
          <OfflineBannerCard
            text={`${dataFreshnessLabel}${
              pendingOfflineActionsCount > 0
                ? ` • ${t('liveJourney.offlineActionsQueued', {
                    count: formatLocaleNumber(pendingOfflineActionsCount, language),
                  })}`
                : ''
            }`}
          />
        ) : null}

        {orch ? (
          <AppCard highlighted>
            <View style={styles.telemetryTop}>
              <Text style={styles.simTitle}>{t('liveJourney.intelligenceTitle')}</Text>
              <StatusBadge
                label={t(`liveJourney.readiness.${orch.readiness.category}`, {
                  defaultValue: orch.readiness.category.replace(/_/g, ' '),
                })}
                color={rc.c}
                backgroundColor={rc.bg}
              />
            </View>
            <Text style={[styles.simSub, { marginTop: SPACING.xs }]}>{orch.readiness.summary}</Text>

            {orch.primaryRecommendation ? (
              <View style={styles.recBox}>
                <Text style={styles.metricLabel}>
                  {t('liveJourney.nextBestAction', {
                    priority: t(`notifications.priorities.${orch.primaryRecommendation.priority}`, {
                      defaultValue: orch.primaryRecommendation.priority,
                    }),
                  })}
                </Text>
                <Text style={styles.metricVal}>{orch.primaryRecommendation.title}</Text>
                <Text style={styles.simSub}>{orch.primaryRecommendation.description}</Text>
                <Text style={styles.recReason}>
                  {t('liveJourney.whyLabel', { reason: orch.primaryRecommendation.reason })}
                </Text>
                <View style={[styles.btnRow, { marginTop: SPACING.sm }]}>
                  <AppButton
                    title={t('liveJourney.openRouteBtn')}
                    compact
                    style={styles.flex}
                    onPress={() =>
                      navigation.navigate('MainTabs', {
                        screen: 'StationTab',
                        params: {
                          stationCode:
                            orch.primaryRecommendation?.recommendedDestination.stationCode ||
                            activeBooking.origin.code,
                        },
                      })
                    }
                  />
                  <AppButton
                    title={t('liveJourney.acknowledgeBtn')}
                    variant="secondary"
                    compact
                    style={styles.flex}
                    onPress={() =>
                      void acknowledgeRecommendation(
                        orch.primaryRecommendation!.id,
                        activeBooking.id
                      )
                    }
                  />
                </View>
              </View>
            ) : null}
          </AppCard>
        ) : null}

        {activeOffers.length > 0 ? (
          <AppCard style={styles.recoveryCard}>
            <Text style={styles.recoveryTitle}>
              {t('liveJourney.recoveryTitle', {
                count: formatLocaleNumber(activeOffers.length, language),
              })}
            </Text>
            <Text style={[styles.simSub, { marginBottom: SPACING.sm }]}>
              {t('liveJourney.recoveryDisclaimer')}
            </Text>
            {activeOffers.slice(0, 3).map((offer) => {
              const deltaText =
                offer.fareDeltaInr >= 0
                  ? `+${formatCurrencyInr(offer.fareDeltaInr, language)}`
                  : `-${formatCurrencyInr(Math.abs(offer.fareDeltaInr), language)}`;
              return (
                <View key={offer.id} style={styles.recBox}>
                  <View style={styles.telemetryTop}>
                    <Text style={[styles.metricLabel, styles.flex]}>
                      {t('liveJourney.scoreLabel', {
                        type: t(`liveJourney.disruptionTypes.${offer.disruptionType}`, {
                          defaultValue: offer.disruptionType.replace(/_/g, ' '),
                        }),
                        score: formatLocaleNumber(Math.round(offer.rankScore), language),
                      })}
                    </Text>
                    <StatusBadge
                      label={
                        offer.status === 'ASSISTANCE_REQUESTED'
                          ? t('liveJourney.assistanceSent')
                          : offer.isSelfServiceConfirmable
                            ? t('liveJourney.selfService')
                            : t('liveJourney.operatorAssist')
                      }
                      color={offer.isSelfServiceConfirmable ? COLORS.primary : COLORS.warning}
                      backgroundColor={
                        offer.isSelfServiceConfirmable ? COLORS.surfaceTint : COLORS.warningBackground
                      }
                    />
                  </View>
                  <Text style={styles.metricVal}>{offer.title}</Text>
                  <Text style={styles.simSub}>{offer.description}</Text>

                  {offer.isSelfServiceConfirmable && offer.status === 'OFFERED' ? (
                    <AppButton
                      title={t('liveJourney.confirmSwitchBtn', {
                        number: localizeDigits(offer.candidateTrainNumber ?? '', language),
                        delta: deltaText,
                      })}
                      compact
                      loading={recoveryBusyId === offer.id}
                      onPress={() => handleAcceptRecovery(offer)}
                    />
                  ) : offer.requiresOperatorAssistance && offer.status === 'OFFERED' ? (
                    <AppButton
                      title={t('liveJourney.requestAssistBtn')}
                      variant="secondary"
                      compact
                      loading={recoveryBusyId === offer.id}
                      onPress={() => void handleRequestAssist(offer)}
                    />
                  ) : null}
                </View>
              );
            })}
          </AppCard>
        ) : null}
      </>
    );
  };

  if (!activeBooking) {
    return (
      <ScreenContainer
        title={t('liveJourney.title')}
        subtitle={t('liveJourney.telemetrySub')}
      >
        <EmptyStateCard
          icon="train"
          showIllustration
          title={t('liveJourney.noBookingTitle')}
          body={t('liveJourney.noBookingBody')}
          actionLabel={t('liveJourney.planJourneyBtn')}
          onAction={() => navigation.navigate('HomeTab')}
        />
      </ScreenContainer>
    );
  }

  const allowed = isLiveJourneyAllowed(activeBooking.journeyState);

  if (!allowed) {
    const meta = getLocalizedJourneyStateMeta(activeBooking.journeyState, t);
    return (
      <ScreenContainer
        title={t('liveJourney.title')}
        subtitle={`${t('home.trainPrefix', {
          number: localizeDigits(activeBooking.trainNumber, language),
        })} • ${activeBooking.origin.code} → ${activeBooking.destination.code}`}
      >
        <AppCard elevated style={styles.lockCard}>
          <View style={styles.lockIconCircle}>
            <AppIcon name="lock" size={26} color={COLORS.warning} />
          </View>
          <StatusBadge
            label={t('liveJourney.statusBadge', { label: meta.label })}
            color={meta.color}
            backgroundColor={meta.bg}
          />
          <Text style={styles.lockTitle}>{t('liveJourney.lockedTitle')}</Text>
          <Text style={styles.lockBody}>
            {t('liveJourney.lockedBody', {
              platform: formatLocaleNumber(activeBooking.assignedPlatform, language),
              gate: activeBooking.boardingGate,
            })}
          </Text>
          <View style={styles.lockActions}>
            <AppButton
              title={t('liveJourney.showQrBtn')}
              onPress={() =>
                navigation.navigate('QrTicket', { bookingId: activeBooking.id })
              }
              icon={<AppIcon name="qr-code" size={18} color={COLORS.white} />}
            />
            <AppButton
              title={t('liveJourney.platformStatusBtn')}
              variant="secondary"
              onPress={() =>
                navigation.navigate('PlatformBoarding', { bookingId: activeBooking.id })
              }
              icon={<AppIcon name="log-in" size={18} color={COLORS.primary} />}
            />
          </View>
        </AppCard>
        {renderIntelligenceCards()}
      </ScreenContainer>
    );
  }

  const progressPct = Math.round((sim?.progressRatio ?? 0) * 100);
  const firstPax = activeBooking.passengers[0];
  const isDelayed = (sim?.delayMinutes ?? 0) > 0;

  return (
    <ScreenContainer
      title={t('liveJourney.title')}
      subtitle={`${t('home.trainPrefix', {
        number: localizeDigits(activeBooking.trainNumber, language),
      })} • ${activeBooking.trainName}`}
    >
      {/* Primary Live Telemetry Card */}
      <AppCard elevated style={styles.telemetryCard}>
        <BrandGradientBar height={4} style={styles.cardTopAccent} />
        <View style={styles.telemetryTop}>
          <StatusBadge
            label={
              activeBooking.journeyState === 'COMPLETED'
                ? t('liveJourney.arrivedBadge')
                : sim?.phase === 'APPROACHING'
                ? t('liveJourney.approachingBadge')
                : t('liveJourney.onboardBadge')
            }
            color={COLORS.success}
            backgroundColor={COLORS.successBackground}
            pulse={activeBooking.journeyState !== 'COMPLETED'}
          />
          <StatusBadge
            label={
              isDelayed
                ? t('liveJourney.delayBadge', {
                    mins: formatLocaleNumber(sim?.delayMinutes ?? 0, language),
                  })
                : t('liveJourney.onTimeBadge')
            }
            color={isDelayed ? COLORS.warning : COLORS.primary}
            backgroundColor={isDelayed ? COLORS.warningBackground : COLORS.surfaceTint}
          />
        </View>

        <View style={styles.speedRow}>
          <View>
            <Text style={styles.speedValue}>
              {formatLocaleNumber(sim?.currentSpeedKmh ?? 0, language)}
            </Text>
            <Text style={styles.speedUnit}>{t('liveJourney.speedUnit')}</Text>
          </View>
          <View style={styles.rightAlign}>
            <Text style={styles.etaValue}>
              {activeBooking.journeyState === 'COMPLETED'
                ? t('liveJourney.arrivedText')
                : `${formatLocaleNumber(
                    Math.max(1, Math.round(sim?.etaDestinationMin ?? 0)),
                    language
                  )} ${t('common.min')}`}
            </Text>
            <Text style={styles.speedUnit}>
              {t('liveJourney.etaUnit', { code: activeBooking.destination.code })}
            </Text>
          </View>
        </View>

        {/* Animated Corridor Progress Track */}
        <View style={styles.trackSection}>
          <View style={styles.trackLabels}>
            <Text style={styles.trackEndpoint}>{activeBooking.origin.code}</Text>
            <Text style={styles.trackMid}>
              {formatLocaleNumber(sim?.currentKm ?? 0, language, {
                minimumFractionDigits: 1,
                maximumFractionDigits: 1,
              })}{' '}
              {t('common.km')} • {formatLocaleNumber(progressPct, language)}%
            </Text>
            <Text style={styles.trackEndpoint}>{activeBooking.destination.code}</Text>
          </View>
          <View style={styles.trackRail}>
            <Animated.View style={[styles.trackFill, progressFillStyle]}>
              <View style={styles.trainBeacon}>
                <AppIcon name="zap" size={11} color={COLORS.primary} />
              </View>
            </Animated.View>
          </View>
        </View>

        {/* Next Station & Seat Info */}
        <View style={styles.metricsGrid}>
          <View style={styles.metricBox}>
            <Text style={styles.metricLabel}>{t('liveJourney.currentPosition')}</Text>
            <Text style={styles.metricVal}>{sim?.currentStationCode ?? activeBooking.origin.code}</Text>
          </View>
          <View style={styles.metricBox}>
            <Text style={styles.metricLabel}>{t('liveJourney.nextStation')}</Text>
            <Text style={styles.metricValAccent}>
              {sim?.nextStationCode ?? activeBooking.destination.code} (
              {formatLocaleNumber(Math.round(sim?.etaNextStationMin ?? 0), language)}
              {t('common.minShort')})
            </Text>
          </View>
          <View style={styles.metricBox}>
            <Text style={styles.metricLabel}>{t('liveJourney.coachSeat')}</Text>
            <Text style={styles.metricVal}>
              {firstPax
                ? `${firstPax.coachCode} • ${localizeDigits(firstPax.seatNumber, language)}`
                : t('liveJourney.assigned')}
            </Text>
          </View>
          <View style={styles.metricBox}>
            <Text style={styles.metricLabel}>{t('liveJourney.simClock')}</Text>
            <Text style={styles.metricVal}>
              {simulationClock
                ? `${formatClockIst(
                    simulationClock.simMinutesSinceMidnight,
                    language,
                    t('liveJourney.istLabel')
                  )} • ${formatLocaleNumber(simulationClock.speedMultiplier, language)}×${
                    simulationClock.isRunning || sim?.isRunning
                      ? ''
                      : ` (${t('liveJourney.pausedTag')})`
                  }`
                : t('liveJourney.accelerated', {
                    mult: formatLocaleNumber(sim?.speedMultiplier ?? 120, language),
                  })}
            </Text>
          </View>
        </View>
      </AppCard>

      {/* Journey Lifecycle Stepper */}
      <AppCard>
        <Text style={styles.cardHeading}>{t('liveJourney.lifecycleTitle')}</Text>
        <View style={styles.stageRow}>
          {JOURNEY_STAGES.map((st, idx) => {
            const curIdx = JOURNEY_STAGES.findIndex((s) => s.key === activeBooking.journeyState);
            const active = idx <= curIdx;
            const localStage = getLocalizedJourneyStateMeta(st.key, t);
            return (
              <View key={st.key} style={styles.stageItem}>
                <View style={[styles.stageDot, active && styles.stageDotActive]} />
                <Text style={[styles.stageLabel, active && styles.stageLabelActive]}>
                  {localStage.shortLabel}
                </Text>
              </View>
            );
          })}
        </View>
      </AppCard>
      {renderIntelligenceCards()}
    </ScreenContainer>
  );
};

const styles = StyleSheet.create({
  flex: { flex: 1 },
  lockCard: {
    alignItems: 'center',
    paddingVertical: SPACING.xxl,
    gap: SPACING.md,
  },
  lockIconCircle: {
    width: 60,
    height: 60,
    borderRadius: 30,
    backgroundColor: COLORS.warningBackground,
    alignItems: 'center',
    justifyContent: 'center',
  },
  lockTitle: {
    ...TYPOGRAPHY.sectionHeading,
    color: COLORS.textPrimary,
    textAlign: 'center',
  },
  lockBody: {
    ...TYPOGRAPHY.body,
    color: COLORS.textSecondary,
    textAlign: 'center',
  },
  lockActions: {
    width: '100%',
    gap: SPACING.sm,
    marginTop: SPACING.xs,
  },
  telemetryCard: {
    gap: SPACING.lg,
    overflow: 'hidden',
  },
  cardTopAccent: {
    marginTop: -SPACING.lg,
    marginHorizontal: -SPACING.lg,
    width: undefined,
  },
  telemetryTop: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: SPACING.sm,
  },
  speedRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-end',
  },
  speedValue: {
    fontFamily: FONT_FAMILIES.headingExtraBold,
    fontSize: 42,
    color: COLORS.primary,
    lineHeight: 46,
  },
  etaValue: {
    fontFamily: FONT_FAMILIES.headingBold,
    fontSize: 28,
    color: COLORS.textPrimary,
    lineHeight: 34,
  },
  speedUnit: {
    ...TYPOGRAPHY.captionMedium,
    color: COLORS.textSecondary,
    fontWeight: '600',
  },
  rightAlign: {
    alignItems: 'flex-end',
  },
  trackSection: {
    gap: SPACING.sm,
  },
  trackLabels: {
    flexDirection: 'row',
    justifyContent: 'space-between',
  },
  trackEndpoint: {
    ...TYPOGRAPHY.label,
    color: COLORS.textPrimary,
  },
  trackMid: {
    ...TYPOGRAPHY.captionMedium,
    color: COLORS.primary,
    fontWeight: '600',
  },
  trackRail: {
    height: 12,
    borderRadius: 6,
    backgroundColor: COLORS.surfaceTint,
    borderWidth: 1,
    borderColor: '#D6CCF9',
    overflow: 'visible',
    justifyContent: 'center',
  },
  trackFill: {
    height: 10,
    borderRadius: 5,
    backgroundColor: COLORS.primary,
    justifyContent: 'center',
    alignItems: 'flex-end',
  },
  trainBeacon: {
    width: 22,
    height: 22,
    borderRadius: 11,
    backgroundColor: COLORS.white,
    borderWidth: 2,
    borderColor: COLORS.primary,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: -6,
  },
  metricsGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: SPACING.sm,
  },
  metricBox: {
    width: '48%',
    backgroundColor: COLORS.surfaceSecondary,
    borderRadius: RADII.md,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: SPACING.md,
    gap: 3,
  },
  recBox: {
    width: '100%',
    backgroundColor: COLORS.surfaceSecondary,
    borderRadius: RADII.md,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: SPACING.md,
    gap: SPACING.xs,
    marginTop: SPACING.md,
  },
  recReason: {
    ...TYPOGRAPHY.captionMedium,
    color: COLORS.primary,
    marginTop: 2,
  },
  metricLabel: {
    ...TYPOGRAPHY.captionMedium,
    color: COLORS.textSecondary,
    fontWeight: '600',
  },
  metricVal: {
    ...TYPOGRAPHY.cardTitle,
    color: COLORS.textPrimary,
    fontSize: 15,
  },
  metricValAccent: {
    ...TYPOGRAPHY.cardTitle,
    color: COLORS.primary,
    fontSize: 15,
  },
  cardHeading: {
    ...TYPOGRAPHY.sectionHeading,
    color: COLORS.textPrimary,
    marginBottom: SPACING.md,
  },
  stageRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
  },
  stageItem: {
    alignItems: 'center',
    gap: 6,
  },
  stageDot: {
    width: 12,
    height: 12,
    borderRadius: 6,
    backgroundColor: COLORS.surfaceSecondary,
    borderWidth: 2,
    borderColor: COLORS.border,
  },
  stageDotActive: {
    backgroundColor: COLORS.primary,
    borderColor: COLORS.primary,
  },
  stageLabel: {
    fontFamily: FONT_FAMILIES.bodyMedium,
    fontSize: 11,
    color: COLORS.textSecondary,
  },
  stageLabelActive: {
    color: COLORS.primary,
    fontFamily: FONT_FAMILIES.bodyBold,
  },
  simTitle: {
    ...TYPOGRAPHY.sectionHeading,
    color: COLORS.textPrimary,
  },
  simSub: {
    ...TYPOGRAPHY.caption,
    color: COLORS.textSecondary,
  },
  btnRow: {
    flexDirection: 'row',
    gap: SPACING.sm,
  },
  recoveryCard: {
    borderColor: '#FDE68A',
    backgroundColor: '#FFFDF7',
  },
  recoveryTitle: {
    ...TYPOGRAPHY.sectionHeading,
    color: COLORS.warning,
  },
});
