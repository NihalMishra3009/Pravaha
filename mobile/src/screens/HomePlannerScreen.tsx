import { BottomTabNavigationProp } from '@react-navigation/bottom-tabs';
import { CompositeNavigationProp, useFocusEffect, useNavigation } from '@react-navigation/native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import * as Haptics from 'expo-haptics';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, RefreshControl, ScrollView, StyleSheet, Text, View } from 'react-native';
import { AppButton } from '../components/AppButton';
import { AppCard } from '../components/AppCard';
import { AppIcon } from '../components/AppIcon';
import { BrandGradientBar } from '../components/BrandGradientBar';
import { PravahaLogo } from '../components/PravahaLogo';
import { ScreenContainer } from '../components/ScreenContainer';
import { SectionHeader } from '../components/SectionHeader';
import { StationPickerModal } from '../components/StationPickerModal';
import { StatusBadge } from '../components/StatusBadge';
import { getLocalizedJourneyStateMeta } from '../constants/journeyStates';
import { formatDurationMinutes, getStationLocalizedName } from '../constants/stations';
import { useApp } from '../context/AppContext';
import { LOCALE_BY_LANGUAGE } from '../i18n';
import {
  formatLocaleDate,
  formatLocaleNumber,
  formatLocaleTime,
  localizeDigits,
} from '../i18n/localeFormat';
import { MainTabParamList, RootStackParamList } from '../navigation/types';
import {
  buildActiveJourneyNextStep,
  deriveHomeBookingViewState,
  formatCoachSeatSummary,
  resolveRouteStationCodeForBooking,
} from '../services/activeJourneyUtils';
import {
  hasCompletedNotificationOnboarding,
  markNotificationOnboardingSkipped,
} from '../services/devicePermissions';
import { COLORS, FONT_FAMILIES, RADII, SPACING, TYPOGRAPHY } from '../theme/tokens';
import { LanguageCode } from '../types/models';

type HomeNavProp = CompositeNavigationProp<
  BottomTabNavigationProp<MainTabParamList, 'HomeTab'>,
  NativeStackNavigationProp<RootStackParamList>
>;

function getNextDays(
  count: number,
  lang: LanguageCode,
  todayLabel: string,
  tomorrowLabel: string
) {
  const list: Array<{ iso: string; dayLabel: string; dateNum: string; month: string }> = [];
  const base = new Date();
  const locale = LOCALE_BY_LANGUAGE[lang] || 'en-IN';
  for (let i = 0; i < count; i++) {
    const d = new Date(base.getTime() + i * 86400000);
    const iso = d.toISOString().slice(0, 10);
    const dayLabel =
      i === 0 ? todayLabel : i === 1 ? tomorrowLabel : d.toLocaleDateString(locale, { weekday: 'short' });
    const dateNum = formatLocaleNumber(d.getDate(), lang);
    const month = d.toLocaleDateString(locale, { month: 'short' });
    list.push({ iso, dayLabel, dateNum, month });
  }
  return list;
}

export const HomePlannerScreen: React.FC = () => {
  const { t } = useTranslation();
  const navigation = useNavigation<HomeNavProp>();
  const {
    user,
    language,
    stations,
    bookings,
    selectedBookingId,
    setSelectedBookingId,
    simulationBySchedule,
    simulationByRun,
    orchestrationByBooking,
    unreadCount,
    recentSearches,
    addRecentSearch,
    refreshBookings,
    refreshOrchestration,
    refreshSimulation,
    isRealtimeConnected,
    notificationPermission,
    requestDeviceNotificationPermission,
  } = useApp();

  const [showNotifOnboarding, setShowNotifOnboarding] = useState(false);
  const [showAnotherPlanner, setShowAnotherPlanner] = useState(false);
  const [refreshing, setRefreshing] = useState(false);

  useEffect(() => {
    void hasCompletedNotificationOnboarding().then((seen) => {
      if (!seen && notificationPermission.status !== 'granted' && notificationPermission.status !== 'unavailable') {
        setShowNotifOnboarding(true);
      } else {
        setShowNotifOnboarding(false);
      }
    });
  }, [notificationPermission.status]);

  const [fromCode, setFromCode] = useState('MUM');
  const [toCode, setToCode] = useState('SBR');
  const days = useMemo(
    () => getNextDays(7, language, t('home.today'), t('home.tomorrow')),
    [language, t]
  );
  const [selectedDate, setSelectedDate] = useState(days[0].iso);
  const [passengers, setPassengers] = useState(1);
  const [pickerTarget, setPickerTarget] = useState<'from' | 'to' | null>(null);
  const [validationError, setValidationError] = useState<string | null>(null);

  const fromStation = stations.find((s) => s.code === fromCode) ?? stations[0];
  const toStation = stations.find((s) => s.code === toCode) ?? stations[stations.length - 1];
  const fromDisplayName = getStationLocalizedName(t, fromStation.code, fromStation.name);
  const toDisplayName = getStationLocalizedName(t, toStation.code, toStation.name);

  const handleSwap = () => {
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    setFromCode(toCode);
    setToCode(fromCode);
    setValidationError(null);
  };

  const handleSearch = async () => {
    if (fromCode === toCode) {
      setValidationError(t('home.sameStationError'));
      return;
    }
    setValidationError(null);
    await addRecentSearch({
      fromCode,
      toCode,
      date: selectedDate,
      passengers,
    });
    navigation.navigate('TrainSearchResults', {
      fromCode,
      toCode,
      date: selectedDate,
      passengers,
    });
  };

  const bookingView = useMemo(
    () => deriveHomeBookingViewState(bookings, selectedBookingId),
    [bookings, selectedBookingId]
  );
  const primaryActive = bookingView.primaryActiveBooking;
  const activeBookings = bookingView.activeBookings;
  const latestCompleted = bookingView.completedBookings[0] ?? null;

  useEffect(() => {
    setShowAnotherPlanner(false);
  }, [activeBookings.length]);

  useFocusEffect(
    useCallback(() => {
      setShowAnotherPlanner(false);
      void refreshBookings();
    }, [refreshBookings])
  );

  useEffect(() => {
    if (!primaryActive) return;
    void refreshOrchestration(primaryActive.id);
    void refreshSimulation(primaryActive.scheduleId, {
      ...(primaryActive.trainRunId ? { trainRunId: primaryActive.trainRunId } : {}),
      runDate: primaryActive.travelDate,
    });
  }, [
    primaryActive?.id,
    primaryActive?.scheduleId,
    primaryActive?.trainRunId,
    primaryActive?.travelDate,
    refreshOrchestration,
    refreshSimulation,
  ]);

  const handleRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      await refreshBookings();
      if (primaryActive) {
        await Promise.all([
          refreshOrchestration(primaryActive.id),
          refreshSimulation(primaryActive.scheduleId, {
            ...(primaryActive.trainRunId ? { trainRunId: primaryActive.trainRunId } : {}),
            runDate: primaryActive.travelDate,
          }),
        ]);
      }
    } finally {
      setRefreshing(false);
    }
  }, [primaryActive, refreshBookings, refreshOrchestration, refreshSimulation]);

  const primarySim = primaryActive
    ? (primaryActive.trainRunId != null ? simulationByRun[Number(primaryActive.trainRunId)] : undefined) ??
      simulationBySchedule[primaryActive.scheduleId] ??
      primaryActive.simulation
    : null;
  const primaryOrch = primaryActive ? orchestrationByBooking[primaryActive.id] : undefined;
  const activeStateMeta = primaryActive
    ? getLocalizedJourneyStateMeta(primaryActive.journeyState, t)
    : null;
  const passengerFirstName =
    user?.isGuest || !user?.fullName
      ? t('common.passenger')
      : user.fullName.split(' ')[0];

  const showActiveDashboard = Boolean(primaryActive && activeStateMeta);
  const shouldShowPlannerForm = !showActiveDashboard || showAnotherPlanner;

  return (
    <ScreenContainer
      contentContainerStyle={styles.homeScrollContent}
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          onRefresh={() => void handleRefresh()}
          tintColor={COLORS.primary}
          colors={[COLORS.primary]}
        />
      }
    >
      {/* Top Brand Header Bar */}
      <View style={styles.brandHeaderRow}>
        <PravahaLogo symbolHeight={28} showWordmark style={{ padding: 0 }} />
        <View style={styles.topActions}>
          <View
            style={[
              styles.syncPill,
              isRealtimeConnected ? styles.syncPillLive : styles.syncPillWarn,
            ]}
          >
            <View
              style={[
                styles.syncDot,
                { backgroundColor: isRealtimeConnected ? COLORS.success : COLORS.warning },
              ]}
            />
            <Text
              style={[
                styles.syncText,
                { color: isRealtimeConnected ? COLORS.success : COLORS.warning },
              ]}
            >
              {isRealtimeConnected ? t('common.live') : t('common.sync')}
            </Text>
          </View>
          <Pressable
            onPress={() => navigation.navigate('NotificationCentre')}
            style={({ pressed }) => [styles.bellBtn, pressed && styles.bellBtnPressed]}
            accessibilityRole="button"
            accessibilityLabel={t('home.notificationsA11y')}
          >
            <AppIcon name="bell" size={20} color={COLORS.textPrimary} />
            {unreadCount > 0 ? (
              <View style={styles.bellBadge}>
                <Text style={styles.bellBadgeText}>
                  {unreadCount > 9
                    ? `${formatLocaleNumber(9, language)}+`
                    : formatLocaleNumber(unreadCount, language)}
                </Text>
              </View>
            ) : null}
          </Pressable>
        </View>
      </View>

      {/* Passenger Greeting */}
      <View style={styles.greetingBlock}>
        <Text style={styles.greetingLabel}>{t('common.corridorShort')}</Text>
        <Text style={styles.greetingTitle} numberOfLines={1}>
          {t('home.hello', { name: passengerFirstName })}
        </Text>
      </View>

      {showNotifOnboarding ? (
        <AppCard highlighted>
          <View style={styles.plannerHeader}>
            <Text style={[styles.plannerTitle, styles.flex]}>
              Enable Android Notifications
            </Text>
            <StatusBadge
              label="OFF"
              color={COLORS.warning}
              backgroundColor={COLORS.warningBackground}
            />
          </View>
          <Text style={[TYPOGRAPHY.caption, { color: COLORS.textSecondary, marginTop: SPACING.xs }]}>
            Get instant Android alerts for booking confirmations, platform changes, boarding gates, and train delays even when PRAVAHA is closed. You can manage this anytime in Profile → Device Permissions.
          </Text>
          <View style={{ flexDirection: 'row', gap: SPACING.sm, marginTop: SPACING.md }}>
            <AppButton
              title="Allow"
              compact
              style={styles.flex}
              onPress={() => {
                void requestDeviceNotificationPermission().then(() => setShowNotifOnboarding(false));
              }}
            />
            <AppButton
              title="Not Now"
              variant="ghost"
              compact
              style={styles.flex}
              onPress={() => {
                void markNotificationOnboardingSkipped().then(() => setShowNotifOnboarding(false));
              }}
            />
          </View>
        </AppCard>
      ) : null}

      {/* Active Journey Companion OR Journey Planner Form */}
      {!shouldShowPlannerForm && primaryActive && activeStateMeta ? (
        (() => {
          const originDisplay = getStationLocalizedName(
            t,
            primaryActive.origin.code,
            primaryActive.origin.name
          );
          const destDisplay = getStationLocalizedName(
            t,
            primaryActive.destination.code,
            primaryActive.destination.name
          );
          const resolvedPlatform = primarySim?.activePlatform ?? primaryActive.assignedPlatform;
          const resolvedGate = primaryActive.boardingGate || t('home.tbaShort');
          const delayMins = primarySim?.delayMinutes ?? 0;
          const coachSeatText = formatCoachSeatSummary(primaryActive.passengers, t);
          const nextStepInstruction = buildActiveJourneyNextStep({
            booking: primaryActive,
            orchestration: primaryOrch,
            originDisplayName: originDisplay,
            destDisplayName: destDisplay,
            resolvedPlatform,
            resolvedGate,
            delayMinutes: delayMins,
            t,
          });
          const targetNavStation = resolveRouteStationCodeForBooking(primaryActive);

          return (
            <View style={styles.sectionBlock}>
              <SectionHeader
                title={
                  activeBookings.length > 1
                    ? t('home.activeJourneysCount', {
                        count: formatLocaleNumber(activeBookings.length, language),
                      })
                    : t('home.activeJourney')
                }
                actionLabel={t('home.allTickets')}
                onAction={() => navigation.navigate('TicketsTab')}
              />

              {activeBookings.length > 1 ? (
                <ScrollView
                  horizontal
                  showsHorizontalScrollIndicator={false}
                  contentContainerStyle={styles.upcomingSwitcherRow}
                >
                  {activeBookings.map((item) => {
                    const isSelected = item.id === primaryActive.id;
                    const itemMeta = getLocalizedJourneyStateMeta(item.journeyState, t);
                    return (
                      <Pressable
                        key={item.id}
                        onPress={() => {
                          void Haptics.selectionAsync();
                          setSelectedBookingId(item.id);
                        }}
                        accessibilityRole="button"
                        accessibilityState={{ selected: isSelected }}
                        accessibilityLabel={`${item.origin.code} to ${item.destination.code}, ${item.travelDate}`}
                        style={[
                          styles.upcomingPill,
                          isSelected && styles.upcomingPillActive,
                        ]}
                      >
                        <Text
                          style={[
                            styles.upcomingPillRoute,
                            isSelected && styles.upcomingPillRouteActive,
                          ]}
                        >
                          {item.origin.code} → {item.destination.code}
                        </Text>
                        <Text style={styles.upcomingPillMeta} numberOfLines={1}>
                          {formatLocaleDate(item.travelDate, language)} • {itemMeta.shortLabel}
                        </Text>
                      </Pressable>
                    );
                  })}
                </ScrollView>
              ) : null}

              <AppCard elevated highlighted style={styles.plannerCard}>
                <BrandGradientBar height={4} style={styles.cardTopAccent} />
                <View style={styles.plannerBody}>
                  {/* Status & PNR Row */}
                  <View style={styles.badgeCluster}>
                    <StatusBadge
                      label={t('home.bookingConfirmedBadge')}
                      color={COLORS.success}
                      backgroundColor={COLORS.successBackground}
                    />
                    <StatusBadge
                      label={activeStateMeta.label}
                      color={activeStateMeta.color}
                      backgroundColor={activeStateMeta.bg}
                      pulse={
                        primaryActive.journeyState === 'ONBOARD' ||
                        primaryActive.journeyState === 'BOARDING'
                      }
                    />
                    {delayMins > 0 ? (
                      <StatusBadge
                        label={t('home.delayedByMins', {
                          mins: formatLocaleNumber(delayMins, language),
                        })}
                        color={COLORS.warning}
                        backgroundColor={COLORS.warningBackground}
                      />
                    ) : null}
                  </View>

                  <View style={styles.trainRefRow}>
                    <Text style={[styles.plannerTitle, styles.flex]} numberOfLines={2}>
                      {t('home.trainPrefix', {
                        number: localizeDigits(primaryActive.trainNumber, language),
                      })}{' '}
                      • {primaryActive.trainName}
                    </Text>
                    <View style={styles.refPill}>
                      <Text style={styles.refPillLabel}>{t('home.pnrRefLabel')}</Text>
                      <Text style={styles.refPillCode}>{primaryActive.bookingRef}</Text>
                    </View>
                  </View>

                  {/* Route & Departure Schedule */}
                  <View style={styles.companionRouteBox}>
                    <View style={styles.flex}>
                      <Text style={styles.companionCode}>{primaryActive.origin.code}</Text>
                      <Text style={styles.companionStation} numberOfLines={1}>
                        {originDisplay}
                      </Text>
                      <Text style={styles.companionTime}>
                        {t('common.dep')}{' '}
                        {formatLocaleTime(primaryActive.origin.departureTime, language)}
                      </Text>
                    </View>

                    <View style={styles.routeCenterCol}>
                      <Text style={styles.durationText}>
                        {formatDurationMinutes(primaryActive.durationMinutes, t, language)}
                      </Text>
                      <AppIcon name="arrow-right" size={18} color={COLORS.primary} />
                      <Text style={styles.travelDateText}>
                        {formatLocaleDate(primaryActive.travelDate, language)}
                      </Text>
                    </View>

                    <View style={[styles.flex, styles.alignRight]}>
                      <Text style={styles.companionCode}>{primaryActive.destination.code}</Text>
                      <Text style={[styles.companionStation, styles.textRight]} numberOfLines={1}>
                        {destDisplay}
                      </Text>
                      <Text style={[styles.companionTime, styles.textRight]}>
                        {t('common.arr')}{' '}
                        {formatLocaleTime(primaryActive.destination.arrivalTime, language)}
                      </Text>
                    </View>
                  </View>

                  {/* Platform, Coach/Seat & Passenger Summary */}
                  <View style={styles.companionMetaGrid}>
                    <View style={styles.companionMetaTile}>
                      <Text style={styles.metaTileLabel}>{t('home.platformGateLabel')}</Text>
                      <Text style={styles.metaTileValueAccent} numberOfLines={1}>
                        {resolvedPlatform > 0
                          ? `${t('common.platform')} ${formatLocaleNumber(resolvedPlatform, language)}`
                          : t('home.tbaShort')}
                        {' • '}
                        {resolvedGate}
                      </Text>
                    </View>
                    <View style={styles.companionMetaTile}>
                      <Text style={styles.metaTileLabel}>{t('home.coachSeatLabel')}</Text>
                      <Text style={styles.metaTileValue} numberOfLines={2}>
                        {coachSeatText}
                      </Text>
                    </View>
                  </View>

                  <View style={styles.companionMetaTile}>
                    <Text style={styles.metaTileLabel}>{t('home.passengersCountLabel')}</Text>
                    <Text style={styles.metaTileValue}>
                      {t('home.passengersCountValue', {
                        count: formatLocaleNumber(primaryActive.passengers.length, language),
                      })}
                      {primaryActive.passengers[0]?.fullName
                        ? ` • ${primaryActive.passengers[0].fullName}`
                        : ''}
                    </Text>
                  </View>

                  {/* Current Status & Next Step Instructions */}
                  <View style={styles.nextStepBox}>
                    <View style={styles.nextStepHeader}>
                      <AppIcon name="info" size={15} color={COLORS.primary} />
                      <Text style={styles.nextStepLabel}>{t('home.nextStepLabel')}</Text>
                    </View>
                    <Text style={styles.nextStepText}>{nextStepInstruction}</Text>
                  </View>

                  {/* Primary Action — Open Route */}
                  <AppButton
                    title={t('home.openRouteBtn')}
                    icon={<AppIcon name="navigation" size={18} color={COLORS.white} />}
                    onPress={() => {
                      setSelectedBookingId(primaryActive.id);
                      navigation.navigate('StationTab', {
                        stationCode: targetNavStation,
                        bookingId: primaryActive.id,
                      });
                    }}
                  />

                  {/* Secondary Companion Actions */}
                  <View style={styles.quickBtnRow}>
                    <AppButton
                      title={t('home.viewTicketBtn')}
                      variant="secondary"
                      compact
                      style={styles.flex}
                      icon={<AppIcon name="qr-code" size={15} color={COLORS.primary} />}
                      onPress={() => {
                        setSelectedBookingId(primaryActive.id);
                        navigation.navigate('QrTicket', { bookingId: primaryActive.id });
                      }}
                    />
                    <AppButton
                      title={t('home.trackJourneyBtn')}
                      variant="secondary"
                      compact
                      style={styles.flex}
                      icon={<AppIcon name="zap" size={15} color={COLORS.primary} />}
                      onPress={() => {
                        setSelectedBookingId(primaryActive.id);
                        navigation.navigate('JourneyTab', { bookingId: primaryActive.id });
                      }}
                    />
                  </View>

                  <AppButton
                    title={t('home.journeyDetailsBtn')}
                    variant="ghost"
                    compact
                    onPress={() => {
                      setSelectedBookingId(primaryActive.id);
                      navigation.navigate('BookingConfirmation', { bookingId: primaryActive.id });
                    }}
                  />
                </View>
              </AppCard>

              <AppButton
                title={t('home.planAnotherTripBtn')}
                variant="ghost"
                compact
                icon={<AppIcon name="search" size={16} color={COLORS.primary} />}
                onPress={() => setShowAnotherPlanner(true)}
              />
            </View>
          );
        })()
      ) : (
        <>
          {showActiveDashboard ? (
            <AppButton
              title={t('home.backToActiveJourneyBtn')}
              variant="secondary"
              compact
              icon={<AppIcon name="chevron-left" size={16} color={COLORS.primary} />}
              onPress={() => setShowAnotherPlanner(false)}
            />
          ) : null}

          {/* Journey Planner Card */}
          <AppCard elevated style={styles.plannerCard}>
            <BrandGradientBar height={4} style={styles.cardTopAccent} />
            <View style={styles.plannerBody}>
              <View style={styles.plannerHeader}>
                <Text style={[styles.plannerTitle, styles.flex]} numberOfLines={2}>
                  {t('home.planTitle')}
                </Text>
                <StatusBadge
                  label={
                    toStation.sequenceOrder > fromStation.sequenceOrder
                      ? t('home.northbound')
                      : t('home.southbound')
                  }
                />
              </View>

              <View style={styles.stationBoxGroup}>
                <Pressable
                  onPress={() => setPickerTarget('from')}
                  accessibilityRole="button"
                  accessibilityLabel={`${t('home.fromStation')}: ${fromDisplayName}`}
                  style={({ pressed }) => [
                    styles.stationSelector,
                    pressed && styles.stationSelectorPressed,
                  ]}
                >
                  <View style={styles.stationLabelRow}>
                    <View style={styles.originDot} />
                    <Text style={styles.selectorTag}>{t('home.fromStation')}</Text>
                  </View>
                  <View style={styles.selectorMain}>
                    <Text style={styles.selectorName} numberOfLines={1}>
                      {fromDisplayName}
                    </Text>
                    <View style={styles.codePill}>
                      <Text style={styles.selectorCode}>{fromStation.code}</Text>
                    </View>
                  </View>
                </Pressable>

                <Pressable
                  onPress={handleSwap}
                  hitSlop={4}
                  style={({ pressed }) => [styles.swapBtn, pressed && styles.swapBtnPressed]}
                  accessibilityRole="button"
                  accessibilityLabel={t('home.swapA11y')}
                >
                  <AppIcon name="swap-vertical" size={17} color={COLORS.white} />
                </Pressable>

                <Pressable
                  onPress={() => setPickerTarget('to')}
                  accessibilityRole="button"
                  accessibilityLabel={`${t('home.toStation')}: ${toDisplayName}`}
                  style={({ pressed }) => [
                    styles.stationSelector,
                    pressed && styles.stationSelectorPressed,
                  ]}
                >
                  <View style={styles.stationLabelRow}>
                    <AppIcon name="map-pin" size={13} color={COLORS.primary} />
                    <Text style={styles.selectorTag}>{t('home.toStation')}</Text>
                  </View>
                  <View style={styles.selectorMain}>
                    <Text style={styles.selectorName} numberOfLines={1}>
                      {toDisplayName}
                    </Text>
                    <View style={styles.codePill}>
                      <Text style={styles.selectorCode}>{toStation.code}</Text>
                    </View>
                  </View>
                </Pressable>
              </View>

              {/* Date Selector */}
              <View style={styles.subSection}>
                <Text style={styles.selectorTag}>{t('home.departureDate')}</Text>
                <ScrollView
                  horizontal
                  showsHorizontalScrollIndicator={false}
                  contentContainerStyle={styles.dateRow}
                >
                  {days.map((d) => {
                    const active = d.iso === selectedDate;
                    return (
                      <Pressable
                        key={d.iso}
                        onPress={() => {
                          void Haptics.selectionAsync();
                          setSelectedDate(d.iso);
                        }}
                        accessibilityRole="button"
                        accessibilityState={{ selected: active }}
                        accessibilityLabel={`${d.dayLabel} ${d.dateNum} ${d.month}`}
                        style={[styles.dateChip, active && styles.dateChipActive]}
                      >
                        <Text
                          style={[styles.dateDay, active && styles.dateTextActive]}
                          numberOfLines={1}
                        >
                          {d.dayLabel}
                        </Text>
                        <Text style={[styles.dateNum, active && styles.dateTextActive]}>
                          {d.dateNum}
                        </Text>
                        <Text
                          style={[styles.dateMonth, active && styles.dateTextActive]}
                          numberOfLines={1}
                        >
                          {d.month}
                        </Text>
                      </Pressable>
                    );
                  })}
                </ScrollView>
              </View>

              {/* Passenger Counter */}
              <View style={styles.paxRow}>
                <View style={styles.flex}>
                  <Text style={styles.selectorTag}>{t('home.passengersLabel')}</Text>
                  <Text style={styles.paxSubtitle}>
                    {formatLocaleNumber(passengers, language)}{' '}
                    {passengers === 1 ? t('common.traveler') : t('common.travelers')} •{' '}
                    {t('home.maxSix')}
                  </Text>
                </View>
                <View style={styles.counterWrap}>
                  <Pressable
                    onPress={() => setPassengers((p) => Math.max(1, p - 1))}
                    hitSlop={4}
                    style={({ pressed }) => [
                      styles.counterBtn,
                      pressed && styles.counterBtnPressed,
                    ]}
                    accessibilityRole="button"
                    accessibilityLabel={t('home.decreasePassengersA11y')}
                  >
                    <AppIcon name="minus" size={17} color={COLORS.textPrimary} />
                  </Pressable>
                  <Text style={styles.counterValue}>{formatLocaleNumber(passengers, language)}</Text>
                  <Pressable
                    onPress={() => setPassengers((p) => Math.min(6, p + 1))}
                    hitSlop={4}
                    style={({ pressed }) => [
                      styles.counterBtn,
                      pressed && styles.counterBtnPressed,
                    ]}
                    accessibilityRole="button"
                    accessibilityLabel={t('home.increasePassengersA11y')}
                  >
                    <AppIcon name="plus" size={17} color={COLORS.textPrimary} />
                  </Pressable>
                </View>
              </View>

              {validationError ? (
                <View style={styles.errorBox}>
                  <AppIcon name="alert-circle" size={16} color={COLORS.error} />
                  <Text style={styles.errorText}>{validationError}</Text>
                </View>
              ) : null}

              <AppButton
                title={t('home.searchBtn')}
                onPress={() => void handleSearch()}
                icon={<AppIcon name="search" size={18} color={COLORS.white} />}
              />
            </View>
          </AppCard>

          {/* Completed Journey Summary when no active upcoming ticket exists */}
          {latestCompleted ? (
            (() => {
              const completedMeta = getLocalizedJourneyStateMeta(latestCompleted.journeyState, t);
              return (
                <View style={styles.sectionBlock}>
                  <SectionHeader
                    title={t('home.completedJourneyTitle')}
                    actionLabel={t('home.allTickets')}
                    onAction={() => navigation.navigate('TicketsTab')}
                  />
                  <AppCard variant="secondary">
                    <View style={styles.activeTop}>
                      <View style={styles.flex}>
                        <Text style={styles.trainMeta}>
                          {t('home.trainPrefix', {
                            number: localizeDigits(latestCompleted.trainNumber, language),
                          })}{' '}
                          • {latestCompleted.trainName}
                        </Text>
                        <Text style={styles.routeLine}>
                          {latestCompleted.origin.code} → {latestCompleted.destination.code}
                        </Text>
                      </View>
                      <StatusBadge
                        label={completedMeta.label}
                        color={completedMeta.color}
                        backgroundColor={completedMeta.bg}
                      />
                    </View>
                    <View style={styles.activeInfoRow}>
                      <Text style={styles.activeInfoText}>
                        {formatLocaleDate(latestCompleted.travelDate, language)} •{' '}
                        {t('home.pnrRefLabel')}: {latestCompleted.bookingRef}
                      </Text>
                    </View>
                    <View style={styles.quickBtnRow}>
                      <AppButton
                        title={t('home.viewTicketBtn')}
                        variant="secondary"
                        compact
                        style={styles.flex}
                        onPress={() =>
                          navigation.navigate('QrTicket', { bookingId: latestCompleted.id })
                        }
                      />
                      <AppButton
                        title={t('home.journeyDetailsBtn')}
                        variant="ghost"
                        compact
                        style={styles.flex}
                        onPress={() =>
                          navigation.navigate('BookingConfirmation', {
                            bookingId: latestCompleted.id,
                          })
                        }
                      />
                    </View>
                  </AppCard>
                </View>
              );
            })()
          ) : null}
        </>
      )}

      {/* Recent Searches (shown in planner mode) */}
      {shouldShowPlannerForm && recentSearches.length > 0 ? (
        <View style={styles.sectionBlock}>
          <SectionHeader title={t('home.recentSearches')} />
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.recentRow}
          >
            {recentSearches.map((item, idx) => (
              <Pressable
                key={`${item.fromCode}-${item.toCode}-${idx}`}
                onPress={() => {
                  setFromCode(item.fromCode);
                  setToCode(item.toCode);
                  setPassengers(item.passengers);
                  navigation.navigate('TrainSearchResults', {
                    fromCode: item.fromCode,
                    toCode: item.toCode,
                    date: item.date,
                    passengers: item.passengers,
                  });
                }}
                accessibilityRole="button"
                accessibilityLabel={`${item.fromCode} to ${item.toCode}, ${item.date}`}
                style={({ pressed }) => [styles.recentChip, pressed && styles.recentChipPressed]}
              >
                <Text style={styles.recentRoute}>
                  {item.fromCode} → {item.toCode}
                </Text>
                <Text style={styles.recentMeta}>
                  {formatLocaleDate(item.date, language)} •{' '}
                  {t('home.paxShort', { count: formatLocaleNumber(item.passengers, language) })}
                </Text>
              </Pressable>
            ))}
          </ScrollView>
        </View>
      ) : null}

      {/* Corridor Travel Highlights */}
      <View style={styles.sectionBlock}>
        <SectionHeader title={t('home.corridorInfo')} />
        <View style={styles.infoGrid}>
          <AppCard variant="secondary" style={styles.infoCard}>
            <View style={styles.infoIconBadge}>
              <AppIcon name="gauge" size={18} color={COLORS.primary} />
            </View>
            <Text style={styles.infoValue}>{t('home.designSpeedVal')}</Text>
            <Text style={styles.infoLabel}>{t('home.designSpeedLabel')}</Text>
          </AppCard>
          <AppCard variant="secondary" style={styles.infoCard}>
            <View style={styles.infoIconBadge}>
              <AppIcon name="train" size={18} color={COLORS.primary} />
            </View>
            <Text style={styles.infoValue}>{t('home.hubsVal')}</Text>
            <Text style={styles.infoLabel}>{t('home.hubsLabel')}</Text>
          </AppCard>
        </View>
        <Text style={styles.illustrativeNote}>{t('home.illustrativeNote')}</Text>
      </View>

      <StationPickerModal
        visible={pickerTarget !== null}
        title={pickerTarget === 'from' ? t('home.selectDeparture') : t('home.selectArrival')}
        stations={stations}
        selectedCode={pickerTarget === 'from' ? fromCode : toCode}
        disabledCode={pickerTarget === 'from' ? toCode : fromCode}
        onSelect={(st) => {
          setValidationError(null);
          if (pickerTarget === 'from') setFromCode(st.code);
          if (pickerTarget === 'to') setToCode(st.code);
        }}
        onClose={() => setPickerTarget(null)}
      />
    </ScreenContainer>
  );
};

const styles = StyleSheet.create({
  flex: { flex: 1 },
  homeScrollContent: {
    paddingHorizontal: SPACING.lg,
    paddingTop: SPACING.sm + 2,
    paddingBottom: SPACING.xxl,
    gap: SPACING.md,
  },
  brandHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: 40,
  },
  topActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACING.sm,
  },
  syncPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: SPACING.sm + 2,
    paddingVertical: 6,
    borderRadius: RADII.pill,
    borderWidth: 1,
  },
  syncPillLive: {
    backgroundColor: COLORS.successBackground,
    borderColor: '#BBF7D0',
  },
  syncPillWarn: {
    backgroundColor: COLORS.warningBackground,
    borderColor: '#FDE68A',
  },
  syncDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  syncText: {
    fontFamily: FONT_FAMILIES.bodyBold,
    fontSize: 11,
  },
  bellBtn: {
    width: 44,
    height: 44,
    borderRadius: RADII.pill,
    backgroundColor: COLORS.surfaceSecondary,
    borderWidth: 1,
    borderColor: COLORS.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  bellBtnPressed: {
    backgroundColor: COLORS.surfaceTint,
    borderColor: COLORS.primary,
  },
  bellBadge: {
    position: 'absolute',
    top: -2,
    right: -2,
    minWidth: 18,
    height: 18,
    borderRadius: 9,
    backgroundColor: COLORS.primary,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 4,
    borderWidth: 1.5,
    borderColor: COLORS.background,
  },
  bellBadgeText: {
    fontFamily: FONT_FAMILIES.bodyBold,
    fontSize: 10,
    color: COLORS.white,
  },
  greetingBlock: {
    gap: 1,
  },
  greetingLabel: {
    ...TYPOGRAPHY.captionMedium,
    color: COLORS.primary,
    fontWeight: '700',
  },
  greetingTitle: {
    ...TYPOGRAPHY.pageHeading,
    color: COLORS.textPrimary,
  },
  plannerCard: {
    padding: 0,
    overflow: 'hidden',
  },
  plannerBody: {
    paddingHorizontal: SPACING.md + 2,
    paddingTop: SPACING.md,
    paddingBottom: SPACING.md + 2,
    gap: SPACING.md,
  },
  cardTopAccent: {
    width: '100%',
  },
  plannerHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: SPACING.sm,
  },
  plannerTitle: {
    ...TYPOGRAPHY.sectionHeading,
    color: COLORS.textPrimary,
    flexShrink: 1,
  },
  stationBoxGroup: {
    gap: SPACING.xs + 2,
    position: 'relative',
  },
  stationSelector: {
    backgroundColor: COLORS.surfaceSecondary,
    borderRadius: RADII.md,
    borderWidth: 1,
    borderColor: COLORS.border,
    paddingHorizontal: SPACING.md,
    paddingVertical: SPACING.sm + 2,
    gap: 3,
  },
  stationSelectorPressed: {
    backgroundColor: COLORS.surfaceTint,
    borderColor: COLORS.primary,
  },
  stationLabelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  originDot: {
    width: 10,
    height: 10,
    borderRadius: 5,
    borderWidth: 2.5,
    borderColor: COLORS.primary,
    backgroundColor: COLORS.background,
  },
  selectorTag: {
    ...TYPOGRAPHY.captionMedium,
    color: COLORS.textSecondary,
    fontWeight: '600',
    letterSpacing: 0.4,
  },
  selectorMain: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: SPACING.sm,
  },
  selectorName: {
    ...TYPOGRAPHY.cardTitle,
    color: COLORS.textPrimary,
    flex: 1,
  },
  codePill: {
    backgroundColor: COLORS.background,
    borderRadius: RADII.sm,
    borderWidth: 1,
    borderColor: COLORS.border,
    paddingHorizontal: SPACING.sm,
    paddingVertical: 3,
  },
  selectorCode: {
    ...TYPOGRAPHY.label,
    color: COLORS.primary,
  },
  swapBtn: {
    position: 'absolute',
    right: 12,
    top: '50%',
    marginTop: -20,
    zIndex: 4,
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: COLORS.primary,
    alignItems: 'center',
    justifyContent: 'center',
    borderWidth: 3,
    borderColor: COLORS.background,
  },
  swapBtnPressed: {
    backgroundColor: COLORS.primaryHover,
  },
  subSection: {
    gap: SPACING.xs + 2,
  },
  dateRow: {
    gap: SPACING.xs + 2,
  },
  dateChip: {
    width: 59,
    paddingVertical: SPACING.sm,
    paddingHorizontal: SPACING.xs,
    borderRadius: RADII.md,
    backgroundColor: COLORS.surfaceSecondary,
    borderWidth: 1,
    borderColor: COLORS.border,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 2,
  },
  dateChipActive: {
    backgroundColor: COLORS.surfaceTint,
    borderColor: COLORS.primary,
    borderWidth: 1.5,
  },
  dateDay: {
    fontFamily: FONT_FAMILIES.bodyMedium,
    fontSize: 11,
    color: COLORS.textSecondary,
  },
  dateNum: {
    fontFamily: FONT_FAMILIES.headingBold,
    fontSize: 16,
    color: COLORS.textPrimary,
  },
  dateMonth: {
    fontFamily: FONT_FAMILIES.bodyRegular,
    fontSize: 11,
    color: COLORS.textSecondary,
  },
  dateTextActive: {
    color: COLORS.primary,
  },
  paxRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    backgroundColor: COLORS.surfaceSecondary,
    borderRadius: RADII.md,
    borderWidth: 1,
    borderColor: COLORS.border,
    paddingHorizontal: SPACING.md,
    paddingVertical: SPACING.sm + 1,
    gap: SPACING.sm,
  },
  paxSubtitle: {
    ...TYPOGRAPHY.bodyMedium,
    color: COLORS.textPrimary,
    marginTop: 1,
  },
  counterWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACING.sm,
  },
  counterBtn: {
    width: 40,
    height: 40,
    borderRadius: 20,
    backgroundColor: COLORS.background,
    borderWidth: 1,
    borderColor: COLORS.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  counterBtnPressed: {
    backgroundColor: COLORS.surfaceTint,
    borderColor: COLORS.primary,
  },
  counterValue: {
    ...TYPOGRAPHY.sectionHeading,
    color: COLORS.primary,
    minWidth: 26,
    textAlign: 'center',
  },
  errorBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACING.sm,
    backgroundColor: COLORS.errorBackground,
    borderRadius: RADII.sm,
    padding: SPACING.md,
  },
  errorText: {
    ...TYPOGRAPHY.caption,
    color: COLORS.error,
    flex: 1,
  },
  sectionBlock: {
    gap: SPACING.sm + 2,
  },
  activeTop: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    gap: SPACING.sm,
  },
  trainMeta: {
    ...TYPOGRAPHY.caption,
    color: COLORS.textSecondary,
  },
  routeLine: {
    ...TYPOGRAPHY.pageHeading,
    color: COLORS.textPrimary,
    marginTop: 2,
  },
  activeInfoRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: SPACING.xs,
    marginTop: SPACING.md,
    paddingTop: SPACING.md,
    borderTopWidth: 1,
    borderTopColor: COLORS.border,
  },
  activeInfoText: {
    ...TYPOGRAPHY.caption,
    color: COLORS.textSecondary,
  },
  activeInfoAccent: {
    ...TYPOGRAPHY.captionMedium,
    color: COLORS.primary,
    fontWeight: '600',
  },
  quickBtnRow: {
    flexDirection: 'row',
    gap: SPACING.sm,
    marginTop: SPACING.xs,
  },
  upcomingSwitcherRow: {
    gap: SPACING.sm,
  },
  upcomingPill: {
    backgroundColor: COLORS.surfaceSecondary,
    borderRadius: RADII.md,
    borderWidth: 1,
    borderColor: COLORS.border,
    paddingHorizontal: SPACING.md,
    paddingVertical: SPACING.sm,
    minWidth: 132,
  },
  upcomingPillActive: {
    backgroundColor: COLORS.surfaceTint,
    borderColor: COLORS.primary,
    borderWidth: 1.5,
  },
  upcomingPillRoute: {
    ...TYPOGRAPHY.label,
    color: COLORS.textPrimary,
  },
  upcomingPillRouteActive: {
    color: COLORS.primary,
  },
  upcomingPillMeta: {
    ...TYPOGRAPHY.caption,
    color: COLORS.textSecondary,
    marginTop: 2,
  },
  badgeCluster: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: SPACING.xs,
    alignItems: 'center',
  },
  trainRefRow: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: SPACING.sm,
  },
  refPill: {
    backgroundColor: COLORS.surfaceSecondary,
    borderRadius: RADII.sm,
    borderWidth: 1,
    borderColor: COLORS.border,
    paddingHorizontal: SPACING.sm,
    paddingVertical: 4,
    alignItems: 'flex-end',
  },
  refPillLabel: {
    fontFamily: FONT_FAMILIES.bodyMedium,
    fontSize: 10,
    color: COLORS.textSecondary,
  },
  refPillCode: {
    fontFamily: FONT_FAMILIES.bodyBold,
    fontSize: 12,
    color: COLORS.primary,
  },
  companionRouteBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACING.sm,
    backgroundColor: COLORS.surfaceSecondary,
    borderRadius: RADII.md,
    borderWidth: 1,
    borderColor: COLORS.border,
    paddingHorizontal: SPACING.md,
    paddingVertical: SPACING.md,
  },
  companionCode: {
    ...TYPOGRAPHY.pageHeading,
    color: COLORS.textPrimary,
  },
  companionStation: {
    ...TYPOGRAPHY.caption,
    color: COLORS.textSecondary,
    marginTop: 1,
  },
  companionTime: {
    ...TYPOGRAPHY.captionMedium,
    color: COLORS.primary,
    marginTop: 3,
    fontWeight: '600',
  },
  routeCenterCol: {
    alignItems: 'center',
    justifyContent: 'center',
    gap: 2,
    paddingHorizontal: SPACING.xs,
  },
  durationText: {
    ...TYPOGRAPHY.caption,
    color: COLORS.textSecondary,
  },
  travelDateText: {
    fontFamily: FONT_FAMILIES.bodyMedium,
    fontSize: 11,
    color: COLORS.textSecondary,
  },
  alignRight: {
    alignItems: 'flex-end',
  },
  textRight: {
    textAlign: 'right',
  },
  companionMetaGrid: {
    flexDirection: 'row',
    gap: SPACING.sm,
  },
  companionMetaTile: {
    flex: 1,
    backgroundColor: COLORS.surfaceSecondary,
    borderRadius: RADII.md,
    borderWidth: 1,
    borderColor: COLORS.border,
    paddingHorizontal: SPACING.md,
    paddingVertical: SPACING.sm,
    gap: 2,
  },
  metaTileLabel: {
    fontFamily: FONT_FAMILIES.bodyMedium,
    fontSize: 11,
    color: COLORS.textSecondary,
  },
  metaTileValue: {
    ...TYPOGRAPHY.bodyMedium,
    color: COLORS.textPrimary,
  },
  metaTileValueAccent: {
    ...TYPOGRAPHY.bodyMedium,
    color: COLORS.primary,
    fontWeight: '700',
  },
  nextStepBox: {
    backgroundColor: COLORS.surfaceTint,
    borderRadius: RADII.md,
    borderWidth: 1,
    borderColor: '#DDD6FE',
    paddingHorizontal: SPACING.md,
    paddingVertical: SPACING.sm + 2,
    gap: 4,
  },
  nextStepHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  nextStepLabel: {
    ...TYPOGRAPHY.label,
    color: COLORS.primary,
  },
  nextStepText: {
    ...TYPOGRAPHY.caption,
    color: COLORS.textPrimary,
    lineHeight: 19,
  },
  recentRow: {
    gap: SPACING.sm,
  },
  recentChip: {
    backgroundColor: COLORS.background,
    borderRadius: RADII.md,
    borderWidth: 1,
    borderColor: COLORS.border,
    paddingHorizontal: SPACING.md,
    paddingVertical: SPACING.sm + 2,
    minHeight: 52,
    justifyContent: 'center',
  },
  recentChipPressed: {
    backgroundColor: COLORS.surfaceTint,
    borderColor: COLORS.primary,
  },
  recentRoute: {
    ...TYPOGRAPHY.label,
    color: COLORS.textPrimary,
  },
  recentMeta: {
    ...TYPOGRAPHY.caption,
    color: COLORS.textSecondary,
    marginTop: 2,
  },
  infoGrid: {
    flexDirection: 'row',
    gap: SPACING.md,
  },
  infoCard: {
    flex: 1,
    gap: SPACING.xs,
  },
  infoIconBadge: {
    width: 36,
    height: 36,
    borderRadius: RADII.sm,
    backgroundColor: COLORS.surfaceTint,
    alignItems: 'center',
    justifyContent: 'center',
  },
  infoValue: {
    ...TYPOGRAPHY.sectionHeading,
    color: COLORS.textPrimary,
    marginTop: SPACING.xs,
  },
  infoLabel: {
    ...TYPOGRAPHY.caption,
    color: COLORS.textSecondary,
  },
  illustrativeNote: {
    ...TYPOGRAPHY.caption,
    color: COLORS.textSecondary,
  },
});
