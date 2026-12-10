import type {
  PassengerCheckpoint,
  StationNavigationRouteResponse,
} from '@pravaha/contracts';
import { RouteProp, useRoute } from '@react-navigation/native';
import * as Haptics from 'expo-haptics';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, Pressable, StyleSheet, Switch, Text, View } from 'react-native';
import Svg, { Circle, Line, Rect, Text as SvgText } from 'react-native-svg';
import { AppButton } from '../components/AppButton';
import { AppCard } from '../components/AppCard';
import { AppIcon } from '../components/AppIcon';
import { BkcTerminalMasterMap } from '../components/BkcTerminalMasterMap';
import { BrandGradientBar } from '../components/BrandGradientBar';
import { ScreenContainer } from '../components/ScreenContainer';
import { OfflineBannerCard } from '../components/StateFeedbackCard';
import { StationPickerModal } from '../components/StationPickerModal';
import { StatusBadge } from '../components/StatusBadge';
import { getStationLocalizedName } from '../constants/stations';
import { offlineStore, useApp } from '../context/AppContext';
import {
  formatLocaleDate,
  formatLocaleNumber,
  formatLocaleTime,
  localizeDigits,
} from '../i18n/localeFormat';
import {
  getLocalizedFacilityZone,
  getLocalizedStationContent,
} from '../i18n/stationContent';
import { MainTabParamList } from '../navigation/types';
import {
  formatCoachSeatSummary,
  isBookingCancelled,
} from '../services/activeJourneyUtils';
import { apiClient } from '../services/apiClient';
import {
  BkcEntranceChoice,
  buildBkcRouteSegments,
  buildBkcWayfindingSteps,
  getClosedEdgeNodes,
  getStepVisualState,
  stepIndexForBackendCheckpoint,
} from '../services/bkcMasterPlanConfig';
import {
  hasSeenLocationOnboarding,
  markLocationOnboardingSkipped,
  openSystemAppSettings,
} from '../services/devicePermissions';
import { computeOfflineStationRoute } from '../services/offlineStationRouter';
import { COLORS, FONT_FAMILIES, RADII, SPACING, TYPOGRAPHY } from '../theme/tokens';
import { Station } from '../types/models';

const CHECKPOINT_CHOICES: Array<{ key: Exclude<PassengerCheckpoint, 'NONE'>; label: string }> = [
  { key: 'AT_ENTRANCE', label: 'Entrance' },
  { key: 'PASSED_SECURITY', label: 'Security' },
  { key: 'TICKET_VERIFIED', label: 'QR Check' },
  { key: 'AT_WAITING_AREA', label: 'Lounge' },
  { key: 'AT_BOARDING_GATE', label: 'Gate' },
  { key: 'ON_PLATFORM', label: 'Platform' },
  { key: 'AT_COACH', label: 'Coach' },
];

export const StationNavigationScreen: React.FC = () => {
  const { t } = useTranslation();
  const route = useRoute<RouteProp<MainTabParamList, 'StationTab'>>();
  const {
    stations,
    bookings,
    activeBooking,
    setSelectedBookingId,
    user,
    language,
    isOnline,
    dataFreshnessLabel,
    orchestrationByBooking,
    updatePreferences,
    updateCheckpoint,
    refreshBookings,
    locationPermission,
    requestDeviceLocationPermission,
  } = useApp();

  const [showLocationPrimer, setShowLocationPrimer] = useState(false);

  useEffect(() => {
    void hasSeenLocationOnboarding().then((seen) => {
      if (!seen && locationPermission.status !== 'granted' && locationPermission.status !== 'unavailable') {
        setShowLocationPrimer(true);
      } else {
        setShowLocationPrimer(false);
      }
    });
  }, [locationPermission.status]);

  const targetBooking = useMemo(() => {
    if (route.params?.bookingId) {
      const explicit = bookings.find((b) => b.id === route.params?.bookingId);
      if (explicit && !isBookingCancelled(explicit)) return explicit;
    }
    return activeBooking && !isBookingCancelled(activeBooking) ? activeBooking : null;
  }, [route.params?.bookingId, bookings, activeBooking]);

  const initialCode = route.params?.stationCode || targetBooking?.origin.code || 'MUM';
  const [stationCode, setStationCode] = useState(initialCode);
  const [stationDetail, setStationDetail] = useState<Station | null>(null);
  const [pickerVisible, setPickerVisible] = useState(false);
  const [navRoute, setNavRoute] = useState<StationNavigationRouteResponse | null>(null);
  const [usingCachedNav, setUsingCachedNav] = useState(false);
  const [selectedCheckpoint, setSelectedCheckpoint] =
    useState<Exclude<PassengerCheckpoint, 'NONE'>>('AT_ENTRANCE');
  const [stepIdx, setStepIdx] = useState(0);
  const [bkcStepIdx, setBkcStepIdx] = useState(0);
  const [entranceChoice, setEntranceChoice] = useState<BkcEntranceChoice>('NORTH');
  const lastOrchCheckpointRef = useRef<PassengerCheckpoint | undefined>(undefined);
  const [stepFreeOnly, setStepFreeOnly] = useState(
    Boolean(user?.accessibilityPrefs.stepFreeRouteOnly || user?.accessibilityPrefs.wheelchairAssistance)
  );
  const [assisting, setAssisting] = useState(false);

  const isBkcTerminal = stationCode === 'MUM';
  const isBookingOrigin = Boolean(targetBooking && targetBooking.origin.code === stationCode);
  const isBookingDestination = Boolean(
    targetBooking && targetBooking.destination.code === stationCode
  );
  const activeOrch = targetBooking ? orchestrationByBooking[targetBooking.id] : undefined;

  useEffect(() => {
    if (route.params?.bookingId) {
      setSelectedBookingId(route.params.bookingId);
    }
  }, [route.params?.bookingId, setSelectedBookingId]);

  useEffect(() => {
    if (route.params?.stationCode) {
      setStationCode(route.params.stationCode);
    } else if (route.params?.bookingId && targetBooking) {
      setStationCode(
        targetBooking.journeyState === 'ARRIVING'
          ? targetBooking.destination.code
          : targetBooking.origin.code
      );
    }
  }, [route.params?.stationCode, route.params?.bookingId, targetBooking]);

  useEffect(() => {
    if (!isBookingOrigin) return;
    const ckpt = activeOrch?.currentCheckpoint;
    if (ckpt && ckpt !== 'NONE' && ckpt !== lastOrchCheckpointRef.current) {
      lastOrchCheckpointRef.current = ckpt;
      if (ckpt !== 'BOARDED') {
        setSelectedCheckpoint(ckpt);
      }
      setBkcStepIdx((prev) => stepIndexForBackendCheckpoint(ckpt, prev));
    }
  }, [isBookingOrigin, activeOrch?.currentCheckpoint]);

  useEffect(() => {
    apiClient
      .getStation(stationCode)
      .then((res) => setStationDetail(res.station))
      .catch(() => {
        setStationDetail(stations.find((s) => s.code === stationCode) ?? stations[0]);
      });
  }, [stationCode, stations]);

  const station = stationDetail ?? stations.find((s) => s.code === stationCode) ?? stations[0];
  const stationDisplayName = getStationLocalizedName(t, station.code, station.name);
  const localizedStation = useMemo(
    () => getLocalizedStationContent(station, language),
    [station, language]
  );

  const firstPax = isBookingOrigin ? targetBooking?.passengers[0] : undefined;
  const fallbackPlatform = isBookingOrigin ? targetBooking?.assignedPlatform ?? 1 : 1;

  const loadRoute = useCallback(async () => {
    const wheelchair = Boolean(user?.accessibilityPrefs.wheelchairAssistance);
    try {
      const res = await apiClient.getStationNavigationRoute(stationCode, {
        checkpoint: selectedCheckpoint,
        toPlatform: fallbackPlatform,
        coachCode: firstPax?.coachCode,
        stepFree: stepFreeOnly,
        wheelchair,
        bookingId: isBookingOrigin ? targetBooking?.id : undefined,
      });
      setNavRoute(res);
      setUsingCachedNav(false);
      setStepIdx(0);
      await offlineStore.saveStationGraph({
        stationCode: res.stationCode,
        stationName: res.stationName,
        isUnderground: res.isUnderground,
        isIllustrativeLayout: res.isIllustrativeLayout,
        nodes: res.nodes,
        edges: res.edges,
        cachedAt: res.calculatedAt,
      });
      if (user?.id) {
        await offlineStore.saveLastNavigationRoute(user.id, stationCode, res);
      }
    } catch {
      const cachedGraph = await offlineStore.loadStationGraph(stationCode);
      if (cachedGraph) {
        const offlineRoute = computeOfflineStationRoute(cachedGraph, {
          checkpoint: selectedCheckpoint,
          toPlatform: fallbackPlatform,
          coachCode: firstPax?.coachCode,
          stepFree: stepFreeOnly,
          wheelchair,
        });
        setNavRoute(offlineRoute);
        setUsingCachedNav(true);
        setStepIdx(0);
      } else if (user?.id) {
        const prevRoute = await offlineStore.loadLastNavigationRoute(user.id, stationCode);
        if (prevRoute) {
          setNavRoute(prevRoute);
          setUsingCachedNav(true);
          setStepIdx(0);
        }
      }
    }
  }, [
    stationCode,
    selectedCheckpoint,
    fallbackPlatform,
    firstPax?.coachCode,
    stepFreeOnly,
    user?.accessibilityPrefs.wheelchairAssistance,
    user?.id,
    isBookingOrigin,
    targetBooking?.id,
  ]);

  useEffect(() => {
    void loadRoute();
  }, [loadRoute]);

  const targetPlatform = navRoute?.resolvedPlatform ?? fallbackPlatform;
  const targetGate =
    navRoute?.resolvedGate ??
    (isBookingOrigin ? targetBooking?.boardingGate : null) ??
    `${station.defaultBoardingGatePrefix}-${targetPlatform}`;

  const instructions = navRoute?.instructions ?? [];
  const activeStep = instructions[Math.min(stepIdx, Math.max(0, instructions.length - 1))];

  const bkcSteps = useMemo(
    () =>
      buildBkcWayfindingSteps({
        entranceChoice,
        stepFreeOnly,
        platformNumber: targetPlatform,
        gateCode: targetGate,
        coachCode: firstPax?.coachCode,
        seatNumber: firstPax?.seatNumber,
        navRoute,
      }),
    [
      entranceChoice,
      stepFreeOnly,
      targetPlatform,
      targetGate,
      firstPax?.coachCode,
      firstPax?.seatNumber,
      navRoute,
    ]
  );

  const safeBkcStepIdx = Math.min(bkcStepIdx, Math.max(0, bkcSteps.length - 1));
  const currentBkcStep = bkcSteps[safeBkcStepIdx];
  const bkcRouteSegments = useMemo(
    () =>
      buildBkcRouteSegments({
        steps: bkcSteps,
        activeStepIndex: safeBkcStepIdx,
        stepFreeOnly,
        entranceChoice,
      }),
    [bkcSteps, safeBkcStepIdx, stepFreeOnly, entranceChoice]
  );
  const hasRestrictedEdges =
    getClosedEdgeNodes(navRoute).length > 0 || Boolean(navRoute?.closedEdgesEncountered?.length);

  const handleSelectBkcStep = async (nextIdx: number) => {
    const clampedIdx = Math.max(0, Math.min(bkcSteps.length - 1, nextIdx));
    const chosen = bkcSteps[clampedIdx];
    void Haptics.selectionAsync();
    setBkcStepIdx(clampedIdx);
    if (chosen) {
      lastOrchCheckpointRef.current = chosen.backendCheckpoint;
      setSelectedCheckpoint(chosen.backendCheckpoint);
      if (isBookingOrigin && targetBooking) {
        await updateCheckpoint(targetBooking.id, chosen.backendCheckpoint);
      }
    }
  };

  const handleSelectCheckpoint = async (ckpt: Exclude<PassengerCheckpoint, 'NONE'>) => {
    void Haptics.selectionAsync();
    lastOrchCheckpointRef.current = ckpt;
    setSelectedCheckpoint(ckpt);
    if (isBookingOrigin && targetBooking) {
      await updateCheckpoint(targetBooking.id, ckpt);
    }
  };

  const handleToggleAccessible = async (val: boolean) => {
    setStepFreeOnly(val);
    void Haptics.selectionAsync();
    try {
      await updatePreferences({
        accessibilityPrefs: { stepFreeRouteOnly: val },
      });
    } catch {
      // Offline queue or local preference
    }
  };

  const handleRequestAssistance = async () => {
    if (!targetBooking) {
      Alert.alert(
        t('stationNav.assistDeskTitle'),
        t('stationNav.assistDeskBody', { name: stationDisplayName })
      );
      return;
    }
    setAssisting(true);
    try {
      await apiClient.requestAssistance(
        targetBooking.id,
        `Step-free & wheelchair escort requested at ${station.name} for Platform ${targetPlatform}`
      );
      await refreshBookings();
      Alert.alert(
        t('stationNav.assistConfirmTitle'),
        t('stationNav.assistConfirmBody', {
          name: stationDisplayName,
          platform: targetPlatform,
          gate: targetGate,
        })
      );
    } catch (e) {
      Alert.alert(t('stationNav.assistFailTitle'), (e as Error).message);
    } finally {
      setAssisting(false);
    }
  };

  return (
    <ScreenContainer
      title={t('stationNav.title')}
      subtitle={t('stationNav.subtitle', {
        name: stationDisplayName,
        code: station.code,
        platform: targetPlatform,
      })}
      rightAction={
        <Pressable
          onPress={() => setPickerVisible(true)}
          style={({ pressed }) => [styles.switchBtn, pressed && styles.switchBtnPressed]}
          accessibilityRole="button"
          accessibilityLabel={t('stationNav.pickerTitle')}
        >
          <AppIcon name="swap-horizontal" size={16} color={COLORS.primary} />
          <Text style={styles.switchBtnText}>{station.code}</Text>
        </Pressable>
      }
    >
      {/* B. Booked Train Summary Card (or graceful terminal preview when no booking exists) */}
      {targetBooking && (isBookingOrigin || isBookingDestination) ? (
        <AppCard elevated style={styles.trainSummaryCard}>
          <BrandGradientBar height={4} style={styles.cardTopAccent} />
          <View style={styles.trainSummaryBody}>
            <View style={styles.seqHeader}>
              <View style={styles.flex}>
                <Text style={styles.trainTitleLine} numberOfLines={1}>
                  {localizeDigits(targetBooking.trainNumber, language)} • {targetBooking.trainName}
                </Text>
                <Text style={styles.trainRouteSub}>
                  {formatLocaleDate(targetBooking.travelDate, language)} • {t('common.dep')}{' '}
                  {formatLocaleTime(targetBooking.origin.departureTime, language)}
                </Text>
              </View>
              <StatusBadge
                label={`${targetBooking.origin.code} → ${targetBooking.destination.code}`}
                color={COLORS.primary}
                backgroundColor={COLORS.surfaceTint}
              />
            </View>

            <View style={styles.summaryMetaCol}>
              <View style={styles.summaryMetaRow}>
                <View style={styles.summaryTile}>
                  <Text style={styles.summaryTileLabel}>{t('home.pnrRefLabel')}</Text>
                  <Text style={styles.summaryTileVal} numberOfLines={1}>
                    {targetBooking.bookingRef}
                  </Text>
                </View>
                <View style={styles.summaryTile}>
                  <Text style={styles.summaryTileLabel}>{t('home.platformGateLabel')}</Text>
                  <Text style={styles.summaryTileAccent} numberOfLines={1}>
                    PF {formatLocaleNumber(targetPlatform, language)} • {targetGate}
                  </Text>
                </View>
              </View>
              <View style={styles.summaryMetaRow}>
                <View style={styles.summaryTile}>
                  <Text style={styles.summaryTileLabel}>{t('home.coachSeatLabel')}</Text>
                  <Text style={styles.summaryTileVal} numberOfLines={1}>
                    {formatCoachSeatSummary(targetBooking.passengers, t)}
                  </Text>
                </View>
                <View style={styles.summaryTile}>
                  <Text style={styles.summaryTileLabel}>{t('home.passengersCountLabel')}</Text>
                  <Text style={styles.summaryTileVal} numberOfLines={1}>
                    {t('home.passengersCountValue', {
                      count: formatLocaleNumber(targetBooking.passengers.length, language),
                    })}
                  </Text>
                </View>
              </View>
            </View>
          </View>
        </AppCard>
      ) : (
        <AppCard variant="secondary">
          <View style={styles.seqHeader}>
            <View style={styles.flex}>
              <Text style={styles.accessTitle}>
                {stationDisplayName} ({station.code}) Terminal Guide
              </Text>
              <Text style={styles.accessSub}>
                No active confirmed ticket selected for this station • Showing Platform{' '}
                {formatLocaleNumber(targetPlatform, language)} layout
              </Text>
            </View>
            <StatusBadge
              label={`PF ${formatLocaleNumber(targetPlatform, language)}`}
              color={COLORS.primary}
              backgroundColor={COLORS.surfaceTint}
            />
          </View>
        </AppCard>
      )}

      {/* C. Main BKC Terminal Map (or fallback schematic graph for other stations) */}
      {isBkcTerminal ? (
        <AppCard elevated style={styles.mapCardContainer}>
          <View style={styles.mapTitleRow}>
            <Text style={styles.mapCardTitle} numberOfLines={1}>
              BKC Terminal Master Plan
            </Text>
            <View style={styles.badgeNoShrink}>
              <StatusBadge
                label={`PF ${formatLocaleNumber(targetPlatform, language)} • ${targetGate}`}
                color={COLORS.primary}
                backgroundColor={COLORS.surfaceTint}
              />
            </View>
          </View>
          <BkcTerminalMasterMap
            steps={bkcSteps}
            segments={bkcRouteSegments}
            activeStepIndex={safeBkcStepIdx}
            entranceChoice={entranceChoice}
            stepFreeOnly={stepFreeOnly}
            platformNumber={targetPlatform}
            gateCode={targetGate}
            coachCode={firstPax?.coachCode}
            hasRestrictedEdges={hasRestrictedEdges}
            onSelectStep={(idx) => void handleSelectBkcStep(idx)}
            onSelectEntrance={(choice) => setEntranceChoice(choice)}
            onPrevStep={() => void handleSelectBkcStep(safeBkcStepIdx - 1)}
            onNextStep={() => void handleSelectBkcStep(safeBkcStepIdx + 1)}
          />
        </AppCard>
      ) : (
        <AppCard>
          <View style={styles.mapHeader}>
            <Text style={styles.cardHeading}>{t('stationNav.mapTitle')}</Text>
            <Text style={styles.mapMeta}>
              {station.isUnderground
                ? t('stationNav.undergroundMeta')
                : t('stationNav.elevatedMeta')}
            </Text>
          </View>

          <View style={styles.svgBox}>
            <Svg width="100%" height={205} viewBox="0 0 740 340">
              <Rect
                x={14}
                y={14}
                width={712}
                height={312}
                rx={12}
                fill="#F5F5FA"
                stroke="#E5E7EF"
                strokeWidth={2}
              />
              <SvgText x={28} y={38} fill="#5F647D" fontSize={13} fontWeight="bold">
                {`${station.code} ILLUSTRATIVE GRAPH • PF ${targetPlatform} (${targetGate})${firstPax ? ` • COACH ${firstPax.coachCode}` : ''}`}
              </SvgText>

              {(navRoute?.edges ?? [])
                .filter((e) => !stepFreeOnly || e.isStepFree)
                .slice(0, 60)
                .map((edge) => {
                  const fn = navRoute?.nodes.find((n) => n.id === edge.fromNodeId);
                  const tn = navRoute?.nodes.find((n) => n.id === edge.toNodeId);
                  if (!fn || !tn) return null;
                  return (
                    <Line
                      key={edge.edgeCode}
                      x1={fn.x}
                      y1={fn.y}
                      x2={tn.x}
                      y2={tn.y}
                      stroke={edge.isTemporarilyClosed || !edge.isOperational ? '#B91C1C' : '#CBD5E1'}
                      strokeWidth={edge.isTemporarilyClosed ? 3 : 1.5}
                      strokeDasharray={edge.isTemporarilyClosed ? '5,4' : undefined}
                    />
                  );
                })}

              {(navRoute?.geometry ?? []).map((pt, idx, arr) => {
                if (idx >= arr.length - 1) return null;
                const nxt = arr[idx + 1];
                const isDone = idx < stepIdx;
                return (
                  <Line
                    key={`${pt.nodeCode}-${nxt.nodeCode}`}
                    x1={pt.x}
                    y1={pt.y}
                    x2={nxt.x}
                    y2={nxt.y}
                    stroke={isDone ? '#166534' : '#3045EE'}
                    strokeWidth={4}
                    strokeDasharray={stepFreeOnly ? '6,4' : undefined}
                  />
                );
              })}

              {(navRoute?.geometry ?? []).map((pt, idx, arr) => {
                const isCurrent = idx === Math.min(stepIdx, arr.length - 1);
                const isDest = idx === arr.length - 1;
                return (
                  <React.Fragment key={pt.nodeCode}>
                    <Circle
                      cx={pt.x}
                      cy={pt.y}
                      r={isCurrent ? 11 : 7}
                      fill={isCurrent ? '#30229E' : isDest ? '#00CFE8' : '#FFFFFF'}
                      stroke={isCurrent ? '#FFFFFF' : '#30229E'}
                      strokeWidth={isCurrent ? 2.5 : 2}
                    />
                    <SvgText
                      x={pt.x}
                      y={pt.y + 22}
                      fill={isCurrent ? '#30229E' : '#101035'}
                      fontSize={10}
                      fontWeight="bold"
                      textAnchor="middle"
                    >
                      {pt.nodeCode.replace('COACH_', 'C').replace('MAIN_ENTRANCE', 'ENTRY')}
                    </SvgText>
                  </React.Fragment>
                );
              })}
            </Svg>
          </View>
        </AppCard>
      )}

      {/* D. Interactive Wayfinding Sequence directly below the map */}
      {isBkcTerminal ? (
        <AppCard highlighted>
          <View style={styles.seqHeader}>
            <Text style={styles.seqTitle} numberOfLines={1}>
              {t('stationNav.wayfindingTitle')}
            </Text>
            <View style={styles.badgeNoShrink}>
              <StatusBadge
                color={navRoute?.reachable === false ? COLORS.error : COLORS.primary}
                backgroundColor={
                  navRoute?.reachable === false ? COLORS.errorBackground : COLORS.surfaceTint
                }
                label={
                  navRoute?.reachable === false
                    ? 'Route Blocked'
                    : navRoute?.reachable && navRoute.totalDistanceMeters > 0
                      ? `${navRoute.totalWalkMinutes} min • ${Math.round(navRoute.totalDistanceMeters)} m`
                      : `Step ${safeBkcStepIdx + 1}/${bkcSteps.length}`
                }
              />
            </View>
          </View>

          <Text style={styles.routePrompt} numberOfLines={2}>
            {stepFreeOnly ? 'Step-free route to ' : 'Route to '}
            {firstPax
              ? `Coach ${firstPax.coachCode} • Seat ${localizeDigits(firstPax.seatNumber, language)} (PF ${formatLocaleNumber(targetPlatform, language)})`
              : `Platform ${formatLocaleNumber(targetPlatform, language)} (${targetGate})`}
          </Text>

          <View style={styles.stepperGrid}>
            {bkcSteps.map((st, idx) => {
              const vState = getStepVisualState(idx, safeBkcStepIdx, st.isRestricted);
              const isCompleted = vState === 'completed';
              const isCurrent = vState === 'current';
              const isRestricted = vState === 'restricted';

              return (
                <Pressable
                  key={st.id}
                  onPress={() => void handleSelectBkcStep(idx)}
                  accessibilityRole="button"
                  accessibilityState={{ selected: isCurrent }}
                  accessibilityLabel={`Step ${st.stepNumber}: ${st.shortLabel}`}
                  style={[
                    styles.stepPillGrid,
                    isCompleted && styles.stepPillCompleted,
                    isCurrent && styles.stepPillCurrent,
                    isRestricted && styles.stepPillRestricted,
                  ]}
                >
                  {isCompleted ? (
                    <AppIcon name="check" size={12} color={COLORS.success} />
                  ) : null}
                  <Text
                    style={[
                      styles.stepPillText,
                      isCompleted && styles.stepPillTextCompleted,
                      isCurrent && styles.stepPillTextActive,
                      isRestricted && styles.stepPillTextRestricted,
                    ]}
                    numberOfLines={1}
                  >
                    {st.stepNumber}. {st.shortLabel}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          {navRoute && !navRoute.reachable ? (
            <View style={[styles.instructionBox, styles.instructionBoxError]}>
              <Text style={[styles.instructionTitle, { color: COLORS.error }]}>
                Route Restriction • Step {safeBkcStepIdx + 1}/{bkcSteps.length}
              </Text>
              <Text style={styles.instructionBody}>
                {navRoute.unreachableReason ||
                  'Selected corridor segment is closed. Enable Step-Free Route or choose an alternate checkpoint.'}
              </Text>
            </View>
          ) : currentBkcStep ? (
            <View style={styles.instructionBox}>
              <Text style={styles.instructionTitle}>
                Step {currentBkcStep.stepNumber}/{bkcSteps.length} • {currentBkcStep.title}
              </Text>
              <Text style={styles.instructionMeta}>{currentBkcStep.levelLabel}</Text>
              <Text style={styles.instructionBody}>{currentBkcStep.instruction}</Text>
              <View style={styles.nextDestRow}>
                <AppIcon name="arrow-right" size={13} color={COLORS.primary} />
                <Text style={styles.nextDestText} numberOfLines={1}>
                  Next: {currentBkcStep.nextDestination}
                </Text>
              </View>
            </View>
          ) : null}

          <View style={styles.navBtnRow}>
            <AppButton
              title={t('stationNav.prevStep')}
              variant="secondary"
              compact
              disabled={safeBkcStepIdx === 0}
              style={styles.flex}
              onPress={() => void handleSelectBkcStep(safeBkcStepIdx - 1)}
            />
            <AppButton
              title={
                safeBkcStepIdx >= bkcSteps.length - 1
                  ? t('stationNav.atSeat')
                  : t('stationNav.nextStep')
              }
              compact
              disabled={safeBkcStepIdx >= bkcSteps.length - 1}
              style={styles.flex}
              onPress={() => void handleSelectBkcStep(safeBkcStepIdx + 1)}
            />
          </View>
        </AppCard>
      ) : (
        <AppCard highlighted>
          <View style={styles.seqHeader}>
            <Text style={styles.seqTitle}>{t('stationNav.wayfindingTitle')}</Text>
            <StatusBadge
              color={navRoute?.reachable === false ? COLORS.error : COLORS.primary}
              backgroundColor={
                navRoute?.reachable === false ? COLORS.errorBackground : COLORS.surfaceTint
              }
              label={
                navRoute?.reachable === false
                  ? 'Route Blocked'
                  : navRoute
                    ? `${navRoute.totalWalkMinutes} min • ${Math.round(navRoute.totalDistanceMeters)} m`
                    : t('stationNav.stepCounter', {
                        current: instructions.length > 0 ? stepIdx + 1 : 0,
                        total: instructions.length,
                      })
              }
            />
          </View>

          <Text style={styles.routePrompt}>
            Select your current station checkpoint to calculate shortest {stepFreeOnly ? 'step-free ' : ''}route to{' '}
            {firstPax ? `Coach ${firstPax.coachCode} (PF ${targetPlatform})` : `Platform ${targetPlatform}`}:
          </Text>

          <View style={styles.stepperRow}>
            {CHECKPOINT_CHOICES.map((cp) => {
              const isCurrent = cp.key === selectedCheckpoint;
              return (
                <Pressable
                  key={cp.key}
                  onPress={() => void handleSelectCheckpoint(cp.key)}
                  accessibilityRole="button"
                  accessibilityState={{ selected: isCurrent }}
                  style={[styles.stepPill, isCurrent && styles.stepPillCurrent]}
                >
                  {isCurrent ? <AppIcon name="check" size={12} color={COLORS.primary} /> : null}
                  <Text style={[styles.stepPillText, isCurrent && styles.stepPillTextActive]}>
                    {cp.label}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          {navRoute && !navRoute.reachable ? (
            <View style={[styles.instructionBox, styles.instructionBoxError]}>
              <Text style={[styles.instructionTitle, { color: COLORS.error }]}>
                Destination Currently Unreachable
              </Text>
              <Text style={styles.instructionBody}>
                {navRoute.unreachableReason ||
                  'No accessible corridor currently connects this checkpoint to your platform.'}
              </Text>
            </View>
          ) : activeStep ? (
            <View style={styles.instructionBox}>
              <Text style={styles.instructionTitle}>
                Step {activeStep.stepIndex}/{instructions.length} • {activeStep.toLabel} ({activeStep.levelLabel})
              </Text>
              <Text style={styles.instructionBody}>{activeStep.instructionText}</Text>
            </View>
          ) : (
            <View style={styles.instructionBox}>
              <Text style={styles.instructionTitle}>Already at Target Position</Text>
              <Text style={styles.instructionBody}>
                You are at {navRoute?.toNodeCode || `Platform ${targetPlatform}`} (Gate {targetGate}).
              </Text>
            </View>
          )}

          <View style={styles.navBtnRow}>
            <AppButton
              title={t('stationNav.prevStep')}
              variant="secondary"
              compact
              disabled={stepIdx === 0 || instructions.length === 0}
              style={styles.flex}
              onPress={() => setStepIdx((i) => Math.max(0, i - 1))}
            />
            <AppButton
              title={
                instructions.length > 0 && stepIdx >= instructions.length - 1
                  ? t('stationNav.atSeat')
                  : t('stationNav.nextStep')
              }
              compact
              disabled={instructions.length === 0}
              style={styles.flex}
              onPress={() =>
                setStepIdx((i) => Math.min(Math.max(0, instructions.length - 1), i + 1))
              }
            />
          </View>
        </AppCard>
      )}

      {/* Accessible Step-Free Routing & Alerts */}
      <AppCard>
        <View style={styles.accessToggleRowTop}>
          <View style={styles.flex}>
            <Text style={styles.accessTitle}>{t('stationNav.stepFreeTitle')}</Text>
            <Text style={styles.accessSub}>{localizedStation.accessibilityNotes}</Text>
          </View>
          <Switch
            value={stepFreeOnly}
            onValueChange={(v) => void handleToggleAccessible(v)}
            trackColor={{ false: COLORS.border, true: COLORS.surfaceTint }}
            thumbColor={stepFreeOnly ? COLORS.primary : COLORS.controlBorder}
          />
        </View>
      </AppCard>

      {navRoute?.reroutedDueToClosure ? (
        <OfflineBannerCard
          tone="info"
          text={`Rerouted around temporarily closed corridor segment(s): ${navRoute.closedEdgesEncountered.join(', ')}`}
        />
      ) : null}

      {usingCachedNav || !isOnline ? (
        <OfflineBannerCard
          tone="warning"
          text={`Offline Cached Navigation (${dataFreshnessLabel}) • Manual checkpoint progression`}
        />
      ) : null}

      {showLocationPrimer ? (
        <AppCard>
          <View style={styles.seqHeader}>
            <Text style={styles.seqTitle}>Station Location Access</Text>
            <StatusBadge
              label={locationPermission.status === 'denied' ? 'Denied' : 'Not Requested'}
              color={COLORS.warning}
              backgroundColor={COLORS.warningBackground}
            />
          </View>
          <Text style={styles.routePrompt}>
            Allow foreground location to highlight nearby MAHSR stations and terminal navigation cues. Ticket booking and indoor step-by-step routing remain usable if declined.
          </Text>
          <View style={{ flexDirection: 'row', gap: SPACING.sm, marginTop: SPACING.sm }}>
            {locationPermission.status === 'denied' && !locationPermission.canAskAgain ? (
              <AppButton
                title="Open Android Settings"
                compact
                style={{ flex: 1 }}
                onPress={() => void openSystemAppSettings()}
              />
            ) : (
              <AppButton
                title="Allow Location"
                compact
                style={{ flex: 1 }}
                onPress={() => {
                  void requestDeviceLocationPermission().then(() => setShowLocationPrimer(false));
                }}
              />
            )}
            <AppButton
              title="Maybe Later"
              variant="ghost"
              compact
              style={{ flex: 1 }}
              onPress={() => {
                void markLocationOnboardingSkipped().then(() => setShowLocationPrimer(false));
              }}
            />
          </View>
        </AppCard>
      ) : null}

      {/* Station Parking, Taxi, and Facilities */}
      <AppCard>
        <Text style={styles.sectionCardHeading}>{t('stationNav.parkingTitle')}</Text>
        <View style={styles.detailBlock}>
          <View style={styles.detailIconWrap}>
            <AppIcon name="car" size={18} color={COLORS.primary} />
          </View>
          <View style={styles.flex}>
            <Text style={styles.detailTitle}>{localizedStation.parkingLevels}</Text>
            <Text style={styles.detailSub}>
              {t('stationNav.parkingSub', {
                ev: station.parkingInfo.evChargingBays,
                acc: station.parkingInfo.accessibleSpaces,
                zone: localizedStation.pickupZone,
              })}
            </Text>
          </View>
        </View>
        <View style={[styles.detailBlock, styles.detailBlockLast]}>
          <View style={styles.detailIconWrap}>
            <AppIcon name="train" size={18} color={COLORS.info} />
          </View>
          <View style={styles.flex}>
            <Text style={styles.detailTitle}>{localizedStation.taxiBay}</Text>
            <Text style={styles.detailSub}>
              {localizedStation.appCabPickup} • {localizedStation.metroLink}
            </Text>
          </View>
        </View>
      </AppCard>

      {station.facilities?.length > 0 ? (
        <AppCard>
          <Text style={styles.sectionCardHeading}>{t('stationNav.facilitiesTitle')}</Text>
          {station.facilities.map((f, idx) => {
            const locFac = localizedStation.facilities[f.id];
            return (
              <View
                key={f.id}
                style={[
                  styles.facRow,
                  idx === station.facilities.length - 1 && styles.facRowLast,
                ]}
              >
                <View style={styles.flex}>
                  <Text style={styles.facName} numberOfLines={1}>
                    {locFac?.name ?? f.name}
                  </Text>
                  <Text style={styles.facMeta} numberOfLines={1}>
                    {getLocalizedFacilityZone(f.zone, language)} • {locFac?.level ?? f.level}
                  </Text>
                </View>
                {f.accessible ? (
                  <View style={styles.facAccessBadge}>
                    <AppIcon name="accessibility" size={16} color={COLORS.info} />
                  </View>
                ) : null}
              </View>
            );
          })}
        </AppCard>
      ) : null}

      <AppButton
        title={
          targetBooking?.assistanceRequested
            ? t('stationNav.assistRequestedBtn')
            : t('stationNav.requestAssistBtn')
        }
        variant={targetBooking?.assistanceRequested ? 'secondary' : 'ghost'}
        onPress={() => void handleRequestAssistance()}
        loading={assisting}
        icon={<AppIcon name="accessibility" size={18} color={COLORS.primary} />}
      />

      <StationPickerModal
        visible={pickerVisible}
        title={t('stationNav.pickerTitle')}
        stations={stations}
        selectedCode={station.code}
        onSelect={(st) => setStationCode(st.code)}
        onClose={() => setPickerVisible(false)}
      />
    </ScreenContainer>
  );
};

const styles = StyleSheet.create({
  flex: { flex: 1, minWidth: 0 },
  badgeNoShrink: { flexShrink: 0 },
  switchBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    minHeight: 40,
    paddingHorizontal: SPACING.md,
    paddingVertical: 6,
    borderRadius: RADII.pill,
    backgroundColor: COLORS.surfaceTint,
    borderWidth: 1,
    borderColor: COLORS.primary,
  },
  switchBtnPressed: {
    backgroundColor: '#DDD6FE',
  },
  switchBtnText: {
    ...TYPOGRAPHY.label,
    color: COLORS.primary,
  },
  seqHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: SPACING.sm,
  },
  seqTitle: {
    ...TYPOGRAPHY.cardTitle,
    color: COLORS.textPrimary,
    flex: 1,
    minWidth: 0,
  },
  routePrompt: {
    ...TYPOGRAPHY.caption,
    color: COLORS.textSecondary,
    marginTop: SPACING.xs + 2,
  },
  stepperRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: SPACING.xs + 2,
    marginTop: SPACING.md,
  },
  stepperGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    justifyContent: 'space-between',
    rowGap: SPACING.xs + 2,
    marginTop: SPACING.sm + 2,
  },
  stepPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    minHeight: 38,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: RADII.sm,
    backgroundColor: COLORS.surfaceSecondary,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  stepPillGrid: {
    width: '48.8%',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    minHeight: 38,
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: RADII.sm,
    backgroundColor: COLORS.surfaceSecondary,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  stepPillCompleted: {
    backgroundColor: COLORS.successBackground,
    borderColor: COLORS.success,
  },
  stepPillCurrent: {
    backgroundColor: COLORS.surfaceTint,
    borderColor: COLORS.primary,
    borderWidth: 1.5,
  },
  stepPillRestricted: {
    backgroundColor: COLORS.errorBackground,
    borderColor: COLORS.error,
  },
  stepPillText: {
    fontFamily: FONT_FAMILIES.bodySemiBold,
    fontSize: 12,
    color: COLORS.textSecondary,
  },
  stepPillTextCompleted: {
    color: COLORS.success,
  },
  stepPillTextActive: {
    color: COLORS.primary,
  },
  stepPillTextRestricted: {
    color: COLORS.error,
  },
  trainSummaryCard: {
    padding: 0,
    overflow: 'hidden',
  },
  cardTopAccent: {
    width: '100%',
  },
  trainSummaryBody: {
    paddingHorizontal: SPACING.md,
    paddingVertical: SPACING.md,
    gap: SPACING.sm,
  },
  trainTitleLine: {
    ...TYPOGRAPHY.cardTitle,
    color: COLORS.textPrimary,
  },
  trainRouteSub: {
    ...TYPOGRAPHY.caption,
    color: COLORS.textSecondary,
    marginTop: 2,
  },
  summaryMetaCol: {
    gap: SPACING.xs + 2,
  },
  summaryMetaRow: {
    flexDirection: 'row',
    gap: SPACING.xs + 2,
  },
  summaryTile: {
    flex: 1,
    minWidth: 0,
    backgroundColor: COLORS.surfaceSecondary,
    borderRadius: RADII.sm,
    borderWidth: 1,
    borderColor: COLORS.border,
    paddingHorizontal: SPACING.sm + 2,
    paddingVertical: 6,
  },
  summaryTileLabel: {
    fontFamily: FONT_FAMILIES.bodyMedium,
    fontSize: 10.5,
    color: COLORS.textSecondary,
  },
  summaryTileVal: {
    fontFamily: FONT_FAMILIES.bodySemiBold,
    fontSize: 12.5,
    color: COLORS.textPrimary,
    marginTop: 1,
  },
  summaryTileAccent: {
    fontFamily: FONT_FAMILIES.bodyBold,
    fontSize: 12.5,
    color: COLORS.primary,
    marginTop: 1,
  },
  mapCardContainer: {
    padding: SPACING.md,
    gap: SPACING.sm,
  },
  mapTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: SPACING.sm,
  },
  mapCardTitle: {
    ...TYPOGRAPHY.cardTitle,
    color: COLORS.textPrimary,
    flex: 1,
    minWidth: 0,
  },
  sectionCardHeading: {
    ...TYPOGRAPHY.cardTitle,
    color: COLORS.textPrimary,
    marginBottom: SPACING.xs,
  },
  instructionMeta: {
    ...TYPOGRAPHY.captionMedium,
    color: COLORS.textSecondary,
  },
  nextDestRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    marginTop: 4,
    paddingTop: 6,
    borderTopWidth: 1,
    borderTopColor: COLORS.border,
  },
  nextDestText: {
    fontFamily: FONT_FAMILIES.bodySemiBold,
    fontSize: 12,
    color: COLORS.primary,
    flex: 1,
  },
  liveLegNote: {
    ...TYPOGRAPHY.caption,
    fontSize: 11.5,
    color: COLORS.textSecondary,
    marginTop: 2,
  },
  accessToggleRowTop: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACING.md,
  },
  instructionBox: {
    backgroundColor: COLORS.surfaceSecondary,
    borderRadius: RADII.md,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: SPACING.md,
    marginTop: SPACING.md,
    gap: 4,
  },
  instructionBoxError: {
    backgroundColor: COLORS.errorBackground,
    borderColor: '#FECACA',
  },
  instructionTitle: {
    ...TYPOGRAPHY.label,
    color: COLORS.primary,
  },
  instructionBody: {
    ...TYPOGRAPHY.body,
    color: COLORS.textPrimary,
    fontSize: 15,
  },
  navBtnRow: {
    flexDirection: 'row',
    gap: SPACING.sm,
    marginTop: SPACING.md,
  },
  mapHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: SPACING.sm,
  },
  cardHeading: {
    ...TYPOGRAPHY.sectionHeading,
    color: COLORS.textPrimary,
    marginBottom: SPACING.xs,
  },
  mapMeta: {
    ...TYPOGRAPHY.captionMedium,
    color: COLORS.primary,
    fontWeight: '600',
  },
  svgBox: {
    backgroundColor: COLORS.surfaceSecondary,
    borderRadius: RADII.md,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  accessToggleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACING.md,
    marginTop: SPACING.md,
    paddingTop: SPACING.md,
    borderTopWidth: 1,
    borderTopColor: COLORS.border,
  },
  accessTitle: {
    ...TYPOGRAPHY.bodyMedium,
    color: COLORS.textPrimary,
  },
  accessSub: {
    ...TYPOGRAPHY.caption,
    color: COLORS.textSecondary,
    marginTop: 2,
  },
  detailBlock: {
    flexDirection: 'row',
    gap: SPACING.md,
    paddingVertical: SPACING.sm + 2,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
    alignItems: 'flex-start',
  },
  detailBlockLast: {
    borderBottomWidth: 0,
    paddingBottom: 2,
  },
  detailIconWrap: {
    width: 36,
    height: 36,
    borderRadius: RADII.sm,
    backgroundColor: COLORS.surfaceTint,
    alignItems: 'center',
    justifyContent: 'center',
  },
  detailTitle: {
    ...TYPOGRAPHY.bodyMedium,
    color: COLORS.textPrimary,
  },
  detailSub: {
    ...TYPOGRAPHY.caption,
    color: COLORS.textSecondary,
    marginTop: 2,
  },
  facRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: SPACING.sm,
    minHeight: 56,
    paddingVertical: SPACING.sm,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
  },
  facRowLast: {
    borderBottomWidth: 0,
    paddingBottom: 2,
  },
  facAccessBadge: {
    width: 32,
    height: 32,
    borderRadius: RADII.sm,
    backgroundColor: COLORS.infoBackground,
    alignItems: 'center',
    justifyContent: 'center',
    flexShrink: 0,
  },
  facName: {
    ...TYPOGRAPHY.bodyMedium,
    color: COLORS.textPrimary,
  },
  facMeta: {
    ...TYPOGRAPHY.caption,
    color: COLORS.textSecondary,
  },
});
