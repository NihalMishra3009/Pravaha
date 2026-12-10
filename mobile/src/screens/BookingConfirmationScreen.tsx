import { RouteProp, useNavigation, useRoute } from '@react-navigation/native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { StyleSheet, Text, View } from 'react-native';
import Animated, { FadeInDown, ZoomIn, useReducedMotion } from 'react-native-reanimated';
import { AppButton } from '../components/AppButton';
import { AppCard } from '../components/AppCard';
import { AppIcon } from '../components/AppIcon';
import { BrandGradientBar } from '../components/BrandGradientBar';
import { ScreenContainer } from '../components/ScreenContainer';
import { LoadingStateView } from '../components/StateFeedbackCard';
import { StatusBadge } from '../components/StatusBadge';
import {
  formatCurrencyInr,
  formatDurationMinutes,
  getStationLocalizedName,
} from '../constants/stations';
import { useApp } from '../context/AppContext';
import {
  formatLocaleDate,
  formatLocaleNumber,
  formatLocaleTime,
  localizeDigits,
} from '../i18n/localeFormat';
import { RootStackParamList } from '../navigation/types';
import { apiClient } from '../services/apiClient';
import { COLORS, FONT_FAMILIES, MOTION, RADII, SPACING, TYPOGRAPHY } from '../theme/tokens';
import { BookingDetail } from '../types/models';

type ConfirmRoute = RouteProp<RootStackParamList, 'BookingConfirmation'>;
type ConfirmNav = NativeStackNavigationProp<RootStackParamList, 'BookingConfirmation'>;

export const BookingConfirmationScreen: React.FC = () => {
  const { t } = useTranslation();
  const route = useRoute<ConfirmRoute>();
  const navigation = useNavigation<ConfirmNav>();
  const { bookingId } = route.params;
  const { language, setSelectedBookingId } = useApp();
  const reducedMotion = useReducedMotion();

  const [booking, setBooking] = useState<BookingDetail | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    setSelectedBookingId(bookingId);
    apiClient
      .getBooking(bookingId)
      .then((res) => setBooking(res.booking))
      .catch(() => {
        // Ignore offline/network error so loading state settles cleanly
      })
      .finally(() => setLoading(false));
  }, [bookingId, setSelectedBookingId]);

  if (loading || !booking) {
    return (
      <ScreenContainer title={t('bookingConfirm.loadingTitle')}>
        <LoadingStateView />
      </ScreenContainer>
    );
  }

  const originDisplay = getStationLocalizedName(t, booking.origin.code, booking.origin.name);
  const destDisplay = getStationLocalizedName(
    t,
    booking.destination.code,
    booking.destination.name
  );

  return (
    <ScreenContainer
      title={t('bookingConfirm.title')}
      subtitle={t('bookingConfirm.refLabel', { ref: booking.bookingRef })}
      onBack={() =>
        navigation.canGoBack()
          ? navigation.goBack()
          : navigation.navigate('MainTabs', { screen: 'HomeTab' })
      }
    >
      <Animated.View
        entering={reducedMotion ? undefined : ZoomIn.duration(MOTION.standard)}
        style={styles.heroCenter}
      >
        <View style={styles.checkRing}>
          <AppIcon name="check" size={32} color={COLORS.success} />
        </View>
        <Text style={styles.heroTitle}>{t('bookingConfirm.heroTitle')}</Text>
        <Text style={styles.heroSub}>
          {t('bookingConfirm.heroSub')} <Text style={styles.refCode}>{booking.bookingRef}</Text>
        </Text>
        <StatusBadge
          label={t('bookingConfirm.badge')}
          color={COLORS.success}
          backgroundColor={COLORS.successBackground}
        />
      </Animated.View>

      <Animated.View
        entering={reducedMotion ? undefined : FadeInDown.delay(80).duration(MOTION.standard)}
        style={styles.gap}
      >
        <AppCard elevated style={styles.summaryCard}>
          <BrandGradientBar height={4} style={styles.cardTopAccent} />
          <Text style={styles.trainTitle}>
            {t('home.trainPrefix', { number: localizeDigits(booking.trainNumber, language) })} •{' '}
            {booking.trainName}
          </Text>
          <Text style={styles.dateText}>
            {formatLocaleDate(booking.travelDate, language)} •{' '}
            {t(`trainDetails.classes.${booking.coachClass}.title`)}
          </Text>

          <View style={styles.routeRow}>
            <View style={styles.flex}>
              <Text style={styles.time}>
                {formatLocaleTime(booking.origin.departureTime, language)}
              </Text>
              <Text style={styles.code}>{originDisplay}</Text>
            </View>
            <View style={styles.midCol}>
              <Text style={styles.dur}>
                {formatDurationMinutes(booking.durationMinutes, t, language)}
              </Text>
              <AppIcon name="arrow-right" size={18} color={COLORS.primary} />
            </View>
            <View style={[styles.flex, styles.right]}>
              <Text style={styles.time}>
                {formatLocaleTime(booking.destination.arrivalTime, language)}
              </Text>
              <Text style={styles.code}>{destDisplay}</Text>
            </View>
          </View>

          <View style={styles.platRow}>
            <Text style={styles.platInfo}>
              {t('common.platform')} {formatLocaleNumber(booking.assignedPlatform, language)}
            </Text>
            <Text style={styles.platInfo}>
              {t('common.gate')} {booking.boardingGate}
            </Text>
          </View>
        </AppCard>

        <AppCard>
          <Text style={styles.cardHeading}>{t('bookingConfirm.passengersSeats')}</Text>
          {booking.passengers.map((p, idx) => (
            <View
              key={p.id}
              style={[
                styles.paxRow,
                idx === booking.passengers.length - 1 && styles.paxRowLast,
              ]}
            >
              <View style={styles.flex}>
                <Text style={styles.paxName}>{p.fullName}</Text>
                <Text style={styles.paxSub}>
                  {t('bookingConfirm.paxMeta', {
                    age: formatLocaleNumber(p.age, language),
                    gender: t(`seatSelection.gender.${p.gender}`),
                    idLast4: localizeDigits(p.idLast4, language),
                  })}
                </Text>
              </View>
              <View style={styles.seatBadge}>
                <Text style={styles.seatBadgeText}>
                  {p.coachCode} / {localizeDigits(p.seatNumber, language)}
                </Text>
              </View>
            </View>
          ))}
        </AppCard>

        <AppCard variant="secondary">
          <Text style={styles.cardHeading}>{t('bookingConfirm.fareBreakdown')}</Text>
          <View style={styles.fareRow}>
            <Text style={styles.fareLabel}>{t('bookingConfirm.baseFare')}</Text>
            <Text style={styles.fareValue}>
              {formatCurrencyInr(booking.fareBreakdown.baseFareTotal, language)}
            </Text>
          </View>
          <View style={styles.fareRow}>
            <Text style={styles.fareLabel}>{t('bookingConfirm.platformFee')}</Text>
            <Text style={styles.fareValue}>
              {formatCurrencyInr(booking.fareBreakdown.convenienceFee, language)}
            </Text>
          </View>
          <View style={styles.fareRow}>
            <Text style={styles.fareLabel}>{t('bookingConfirm.gst')}</Text>
            <Text style={styles.fareValue}>
              {formatCurrencyInr(booking.fareBreakdown.gstInr, language)}
            </Text>
          </View>
          <View style={styles.divider} />
          <View style={styles.fareRow}>
            <Text style={styles.totalLabel}>{t('bookingConfirm.totalPaid')}</Text>
            <Text style={styles.totalVal}>
              {formatCurrencyInr(booking.totalFareInr, language)}
            </Text>
          </View>
        </AppCard>

        <AppButton
          title={t('bookingConfirm.viewQrBtn')}
          onPress={() => navigation.navigate('QrTicket', { bookingId: booking.id })}
          icon={<AppIcon name="qr-code" size={18} color={COLORS.white} />}
        />

        <View style={styles.btnSplit}>
          <AppButton
            title={t('bookingConfirm.stationNavBtn')}
            variant="secondary"
            style={styles.flex}
            onPress={() =>
              navigation.navigate('MainTabs', {
                screen: 'StationTab',
                params: {
                  stationCode: booking.origin.code,
                  bookingId: booking.id,
                },
              })
            }
          />
          <AppButton
            title={t('bookingConfirm.myTicketsBtn')}
            variant="ghost"
            style={styles.flex}
            onPress={() =>
              navigation.navigate('MainTabs', {
                screen: 'TicketsTab',
              })
            }
          />
        </View>
      </Animated.View>
    </ScreenContainer>
  );
};

const styles = StyleSheet.create({
  flex: { flex: 1 },
  gap: { gap: SPACING.md },
  heroCenter: {
    alignItems: 'center',
    gap: SPACING.sm,
    paddingVertical: SPACING.md,
  },
  checkRing: {
    width: 68,
    height: 68,
    borderRadius: 34,
    backgroundColor: COLORS.successBackground,
    borderWidth: 2,
    borderColor: '#86EFAC',
    alignItems: 'center',
    justifyContent: 'center',
  },
  heroTitle: {
    ...TYPOGRAPHY.pageHeading,
    color: COLORS.textPrimary,
    textAlign: 'center',
  },
  heroSub: {
    ...TYPOGRAPHY.body,
    color: COLORS.textSecondary,
  },
  refCode: {
    color: COLORS.primary,
    fontFamily: FONT_FAMILIES.bodyBold,
  },
  summaryCard: {
    overflow: 'hidden',
  },
  cardTopAccent: {
    marginTop: -SPACING.lg,
    marginHorizontal: -SPACING.lg,
    width: undefined,
    marginBottom: SPACING.md,
  },
  trainTitle: {
    ...TYPOGRAPHY.cardTitle,
    color: COLORS.textPrimary,
  },
  dateText: {
    ...TYPOGRAPHY.caption,
    color: COLORS.textSecondary,
    marginTop: 2,
  },
  routeRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginTop: SPACING.lg,
    gap: SPACING.sm,
  },
  time: {
    fontFamily: FONT_FAMILIES.headingBold,
    fontSize: 20,
    color: COLORS.textPrimary,
  },
  code: {
    ...TYPOGRAPHY.caption,
    color: COLORS.textSecondary,
    marginTop: 2,
  },
  midCol: {
    alignItems: 'center',
    gap: 2,
  },
  dur: {
    ...TYPOGRAPHY.captionMedium,
    color: COLORS.primary,
    fontWeight: '600',
  },
  right: {
    alignItems: 'flex-end',
  },
  platRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    marginTop: SPACING.md,
    paddingTop: SPACING.md,
    borderTopWidth: 1,
    borderTopColor: COLORS.border,
  },
  platInfo: {
    ...TYPOGRAPHY.label,
    color: COLORS.primary,
  },
  cardHeading: {
    ...TYPOGRAPHY.sectionHeading,
    color: COLORS.textPrimary,
    marginBottom: SPACING.sm,
  },
  paxRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: SPACING.sm,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
  },
  paxRowLast: {
    borderBottomWidth: 0,
    paddingBottom: 0,
  },
  paxName: {
    ...TYPOGRAPHY.bodyMedium,
    color: COLORS.textPrimary,
  },
  paxSub: {
    ...TYPOGRAPHY.caption,
    color: COLORS.textSecondary,
  },
  seatBadge: {
    backgroundColor: COLORS.surfaceTint,
    paddingHorizontal: SPACING.md,
    paddingVertical: 5,
    borderRadius: RADII.sm,
    borderWidth: 1,
    borderColor: '#D6CCF9',
  },
  seatBadgeText: {
    ...TYPOGRAPHY.label,
    color: COLORS.primary,
  },
  fareRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingVertical: 4,
  },
  fareLabel: {
    ...TYPOGRAPHY.body,
    color: COLORS.textSecondary,
    fontSize: 15,
  },
  fareValue: {
    ...TYPOGRAPHY.bodyMedium,
    color: COLORS.textPrimary,
  },
  divider: {
    height: 1,
    backgroundColor: COLORS.border,
    marginVertical: SPACING.sm,
  },
  totalLabel: {
    ...TYPOGRAPHY.cardTitle,
    color: COLORS.textPrimary,
  },
  totalVal: {
    ...TYPOGRAPHY.sectionHeading,
    color: COLORS.primary,
  },
  btnSplit: {
    flexDirection: 'row',
    gap: SPACING.md,
  },
});
