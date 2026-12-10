import { COACH_ORDER } from '@pravaha/contracts';
import { RouteProp, useNavigation, useRoute } from '@react-navigation/native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import * as Haptics from 'expo-haptics';
import { Image } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';
import React, { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, StyleSheet, Text, View } from 'react-native';
import { AppButton } from '../components/AppButton';
import { AppCard } from '../components/AppCard';
import { AppIcon } from '../components/AppIcon';
import { ScreenContainer } from '../components/ScreenContainer';
import { LoadingStateView } from '../components/StateFeedbackCard';
import { StatusBadge } from '../components/StatusBadge';
import { getLocalizedJourneyStateMeta } from '../constants/journeyStates';
import { useApp } from '../context/AppContext';
import { formatLocaleNumber, formatLocaleTime, localizeDigits } from '../i18n/localeFormat';
import { RootStackParamList } from '../navigation/types';
import { apiClient } from '../services/apiClient';
import { COLORS, FONT_FAMILIES, RADII, SHADOWS, SPACING, TYPOGRAPHY } from '../theme/tokens';
import { BookingDetail } from '../types/models';

type BoardingRoute = RouteProp<RootStackParamList, 'PlatformBoarding'>;
type BoardingNav = NativeStackNavigationProp<RootStackParamList, 'PlatformBoarding'>;

export const PlatformBoardingScreen: React.FC = () => {
  const { t } = useTranslation();
  const route = useRoute<BoardingRoute>();
  const navigation = useNavigation<BoardingNav>();
  const { bookingId } = route.params;
  const {
    language,
    bookings,
    simulationBySchedule,
    simulationByRun,
    refreshBookings,
    setSelectedBookingId,
  } = useApp();

  const [booking, setBooking] = useState<BookingDetail | null>(
    () => bookings.find((b) => b.id === bookingId) ?? null
  );
  const [loading, setLoading] = useState(!booking);
  const [busy, setBusy] = useState(false);

  const loadBooking = useCallback(async () => {
    try {
      const res = await apiClient.getBooking(bookingId);
      setBooking(res.booking);
    } finally {
      setLoading(false);
    }
  }, [bookingId]);

  useEffect(() => {
    const updated = bookings.find((b) => b.id === bookingId);
    if (updated) setBooking(updated);
  }, [bookingId, bookings]);

  useEffect(() => {
    setSelectedBookingId(bookingId);
    void loadBooking();
  }, [bookingId, loadBooking, setSelectedBookingId]);

  if (loading || !booking) {
    return (
      <ScreenContainer title={t('platformBoarding.title')} onBack={() => navigation.goBack()}>
        <LoadingStateView />
      </ScreenContainer>
    );
  }

  const runIdNum = booking.trainRunId != null ? Number(booking.trainRunId) : undefined;
  const sim =
    (runIdNum ? simulationByRun[runIdNum] : undefined) ??
    simulationBySchedule[booking.scheduleId] ??
    booking.simulation;
  const boardingStatus = sim?.boardingStatus ?? booking.boardingStatus;
  const stateMeta = getLocalizedJourneyStateMeta(booking.journeyState, t);
  const passengerCoach = booking.passengers[0]?.coachCode;

  const boardingColor =
    boardingStatus === 'OPEN'
      ? COLORS.success
      : boardingStatus === 'COMPLETED'
      ? COLORS.info
      : COLORS.warning;

  const boardingBg =
    boardingStatus === 'OPEN'
      ? COLORS.successBackground
      : boardingStatus === 'COMPLETED'
      ? COLORS.infoBackground
      : COLORS.warningBackground;

  const handleArriveStation = async () => {
    setBusy(true);
    try {
      await apiClient.arriveAtStation(booking.id);
      await refreshBookings();
      await loadBooking();
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    } catch (e) {
      Alert.alert(t('platformBoarding.statusUpdateTitle'), (e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const localizedBoardingStatus = t(`platformBoarding.boardingStatus.${boardingStatus}`, {
    defaultValue: boardingStatus.replace('_', ' '),
  });

  const localPlatform = formatLocaleNumber(booking.assignedPlatform, language);
  const localTrainNumber = localizeDigits(booking.trainNumber, language);

  return (
    <ScreenContainer
      title={t('platformBoarding.title')}
      subtitle={`${t('home.trainPrefix', { number: localTrainNumber })} • ${booking.origin.code} → ${booking.destination.code}`}
      onBack={() => navigation.goBack()}
    >
      {/* Concourse Header */}
      <View style={styles.heroWrap}>
        <Image
          source={require('../../assets/images/station-concourse.jpg')}
          style={styles.heroImg}
          contentFit="cover"
        />
        <LinearGradient
          colors={['rgba(16, 16, 53, 0.12)', 'rgba(16, 16, 53, 0.9)']}
          style={styles.heroGrad}
        />
        <View style={styles.heroContent}>
          <StatusBadge
            label={t('platformBoarding.boardingLabel', { status: localizedBoardingStatus })}
            color={boardingColor}
            backgroundColor={boardingBg}
            pulse={boardingStatus === 'OPEN'}
          />
          <Text style={styles.heroPlat}>
            {t('platformBoarding.platformTitle', { platform: localPlatform })}
          </Text>
          <Text style={styles.heroGate}>
            {t('platformBoarding.gateSubtitle', {
              gate: booking.boardingGate,
              time: formatLocaleTime(booking.origin.departureTime, language),
            })}
          </Text>
        </View>
      </View>

      {/* Journey State Card */}
      <AppCard elevated>
        <View style={styles.rowBetween}>
          <View style={styles.flex}>
            <Text style={styles.label}>{t('platformBoarding.lifecycleLabel')}</Text>
            <Text style={styles.stateTitle}>{stateMeta.label}</Text>
          </View>
          <StatusBadge
            label={booking.bookingRef}
            color={COLORS.primary}
            backgroundColor={COLORS.surfaceTint}
          />
        </View>
        <Text style={styles.stateDesc}>{stateMeta.description}</Text>

        {/* Coach Position Along Platform */}
        <Text style={[styles.label, { marginTop: SPACING.lg }]}>
          {t('platformBoarding.coachPositionLabel', { platform: localPlatform })}
        </Text>
        <View style={styles.coachStrip}>
          {COACH_ORDER.map((code) => {
            const isMine = code === passengerCoach;
            return (
              <View
                key={code}
                style={[styles.coachCell, isMine && styles.coachCellActive]}
              >
                <Text style={[styles.coachCellText, isMine && styles.coachCellTextActive]}>
                  {code}
                </Text>
                {isMine ? <Text style={styles.youTag}>{t('common.you')}</Text> : null}
              </View>
            );
          })}
        </View>
      </AppCard>

      {/* Primary Passenger Boarding Actions */}
      <View style={styles.actionsWrap}>
        {booking.journeyState === 'BOOKED' ? (
          <AppButton
            title={t('platformBoarding.checkInBtn')}
            variant="secondary"
            onPress={() => void handleArriveStation()}
            loading={busy}
            icon={<AppIcon name="map-pin" size={18} color={COLORS.primary} />}
          />
        ) : null}

        {booking.journeyState === 'ONBOARD' ||
        booking.journeyState === 'ARRIVING' ||
        booking.journeyState === 'COMPLETED' ? (
          <AppButton
            title={t('platformBoarding.openLiveBtn')}
            onPress={() => navigation.navigate('MainTabs', { screen: 'JourneyTab' })}
            icon={<AppIcon name="navigation" size={18} color={COLORS.white} />}
          />
        ) : (
          <>
            <AppCard variant="secondary" style={styles.gateInfoCard}>
              <View style={styles.gateInfoRow}>
                <View style={[styles.gateIconBadge, { backgroundColor: boardingBg }]}>
                  <AppIcon
                    name={boardingStatus === 'OPEN' ? 'qr-code' : 'clock'}
                    size={18}
                    color={boardingColor}
                  />
                </View>
                <Text style={styles.gateInfoTitle}>
                  {boardingStatus === 'OPEN'
                    ? t('platformBoarding.gateOpenTitle', { gate: booking.boardingGate })
                    : boardingStatus === 'COMPLETED'
                    ? t('platformBoarding.gateClosedTitle')
                    : t('platformBoarding.gateWaitTitle', { gate: booking.boardingGate })}
                </Text>
              </View>
              <Text style={styles.gateInfoBody}>
                {boardingStatus === 'OPEN'
                  ? t('platformBoarding.gateOpenBody')
                  : boardingStatus === 'COMPLETED'
                  ? t('platformBoarding.gateClosedBody')
                  : t('platformBoarding.gateWaitBody')}
              </Text>
            </AppCard>
            <AppButton
              title={
                boardingStatus === 'OPEN'
                  ? t('platformBoarding.showQrGateBtn')
                  : t('platformBoarding.viewQrBtn')
              }
              onPress={() => navigation.navigate('QrTicket', { bookingId: booking.id })}
              icon={<AppIcon name="qr-code" size={18} color={COLORS.white} />}
            />
          </>
        )}

        <AppButton
          title={t('platformBoarding.stationNavBtn')}
          variant="ghost"
          compact
          onPress={() =>
            navigation.navigate('MainTabs', {
              screen: 'StationTab',
            })
          }
        />
      </View>
    </ScreenContainer>
  );
};

const styles = StyleSheet.create({
  flex: { flex: 1 },
  heroWrap: {
    height: 196,
    borderRadius: RADII.lg,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: COLORS.border,
    justifyContent: 'flex-end',
    ...SHADOWS.card,
  },
  heroImg: { ...StyleSheet.absoluteFill },
  heroGrad: { ...StyleSheet.absoluteFill },
  heroContent: { padding: SPACING.lg, gap: 4 },
  heroPlat: {
    ...TYPOGRAPHY.pageHeading,
    color: COLORS.white,
    marginTop: 4,
  },
  heroGate: {
    ...TYPOGRAPHY.bodyMedium,
    color: '#E5E7EF',
  },
  rowBetween: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    gap: SPACING.sm,
  },
  label: {
    ...TYPOGRAPHY.captionMedium,
    color: COLORS.textSecondary,
    fontWeight: '600',
  },
  stateTitle: {
    ...TYPOGRAPHY.sectionHeading,
    color: COLORS.textPrimary,
    marginTop: 2,
  },
  stateDesc: {
    ...TYPOGRAPHY.body,
    color: COLORS.textSecondary,
    marginTop: SPACING.sm,
  },
  coachStrip: {
    flexDirection: 'row',
    gap: 6,
    marginTop: SPACING.sm,
  },
  coachCell: {
    flex: 1,
    minHeight: 48,
    paddingVertical: SPACING.sm,
    borderRadius: RADII.sm,
    backgroundColor: COLORS.surfaceSecondary,
    borderWidth: 1,
    borderColor: COLORS.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  coachCellActive: {
    backgroundColor: COLORS.primary,
    borderColor: COLORS.primary,
  },
  coachCellText: {
    ...TYPOGRAPHY.captionMedium,
    color: COLORS.textPrimary,
    fontFamily: FONT_FAMILIES.bodyBold,
  },
  coachCellTextActive: {
    color: COLORS.white,
  },
  youTag: {
    fontFamily: FONT_FAMILIES.bodyBold,
    fontSize: 9,
    color: COLORS.mint,
    marginTop: 2,
  },
  actionsWrap: { gap: SPACING.sm },
  gateInfoCard: { gap: SPACING.sm },
  gateInfoRow: { flexDirection: 'row', alignItems: 'center', gap: SPACING.sm },
  gateIconBadge: {
    width: 34,
    height: 34,
    borderRadius: 17,
    alignItems: 'center',
    justifyContent: 'center',
  },
  gateInfoTitle: {
    ...TYPOGRAPHY.label,
    color: COLORS.textPrimary,
    flex: 1,
  },
  gateInfoBody: {
    ...TYPOGRAPHY.caption,
    color: COLORS.textSecondary,
  },
});
