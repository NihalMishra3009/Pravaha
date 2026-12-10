import type { JourneyShareLinkDto } from '@pravaha/contracts';
import { RouteProp, useNavigation, useRoute } from '@react-navigation/native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, Pressable, Share, StyleSheet, Text, View } from 'react-native';
import { AppButton } from '../components/AppButton';
import { AppCard } from '../components/AppCard';
import { AppIcon } from '../components/AppIcon';
import { BrandGradientBar } from '../components/BrandGradientBar';
import { PravahaLogo } from '../components/PravahaLogo';
import { QrCodeMatrix } from '../components/QrCodeMatrix';
import { ScreenContainer } from '../components/ScreenContainer';
import { LoadingStateView, OfflineBannerCard } from '../components/StateFeedbackCard';
import { StatusBadge } from '../components/StatusBadge';
import { getLocalizedJourneyStateMeta } from '../constants/journeyStates';
import { getStationLocalizedName } from '../constants/stations';
import { useApp } from '../context/AppContext';
import {
  formatLocaleDate,
  formatLocaleNumber,
  formatLocaleTime,
  localizeDigits,
} from '../i18n/localeFormat';
import { RootStackParamList } from '../navigation/types';
import { apiClient } from '../services/apiClient';
import { COLORS, FONT_FAMILIES, RADII, SPACING, TYPOGRAPHY } from '../theme/tokens';
import { BookingDetail } from '../types/models';

type QrRoute = RouteProp<RootStackParamList, 'QrTicket'>;
type QrNav = NativeStackNavigationProp<RootStackParamList, 'QrTicket'>;

export const QrTicketScreen: React.FC = () => {
  const { t } = useTranslation();
  const route = useRoute<QrRoute>();
  const navigation = useNavigation<QrNav>();
  const { bookingId } = route.params;
  const {
    language,
    bookings,
    isOnline,
    dataFreshnessLabel,
    createShareLink,
    listShareLinks,
    revokeShareLink,
  } = useApp();

  const [booking, setBooking] = useState<BookingDetail | null>(
    () => bookings.find((b) => b.id === bookingId) ?? null
  );
  const [loading, setLoading] = useState(!booking);
  const [validating, setValidating] = useState(false);
  const [sharing, setSharing] = useState(false);
  const [shareLinks, setShareLinks] = useState<JourneyShareLinkDto[]>([]);
  const [shareNote, setShareNote] = useState<string | null>(null);
  const [validationResult, setValidationResult] = useState<{
    valid: boolean;
    message: string;
  } | null>(null);

  useEffect(() => {
    const fromContext = bookings.find((b) => b.id === bookingId);
    if (fromContext) {
      setBooking(fromContext);
    }
  }, [bookingId, bookings]);

  useEffect(() => {
    apiClient
      .getBooking(bookingId)
      .then((res) => setBooking(res.booking))
      .catch(() => {
        // Keep context cached booking if network request fails
      })
      .finally(() => setLoading(false));

    listShareLinks(bookingId)
      .then(setShareLinks)
      .catch(() => {
        // Offline or cancelled
      });
  }, [bookingId, listShareLinks]);

  const handleVerifyQr = async () => {
    if (!booking?.ticket?.qrPayload) return;
    if (!isOnline) {
      setValidationResult({
        valid: false,
        message: t('qrTicket.offlineVerifyBlocked'),
      });
      return;
    }
    setValidating(true);
    try {
      const res = await apiClient.validateQrTicket(booking.ticket.qrPayload);
      const localState = getLocalizedJourneyStateMeta(booking.journeyState, t).label;
      setValidationResult({
        valid: res.valid,
        message: res.valid
          ? t('qrTicket.verifiedMsg', {
              code: booking.ticket.ticketCode,
              state: localState,
            })
          : res.reason || t('qrTicket.validationFailed'),
      });
    } catch (e) {
      setValidationResult({
        valid: false,
        message: (e as Error).message,
      });
    } finally {
      setValidating(false);
    }
  };

  if (loading || !booking) {
    return (
      <ScreenContainer title={t('qrTicket.title')} onBack={() => navigation.goBack()}>
        <LoadingStateView />
      </ScreenContainer>
    );
  }

  const stateMeta = getLocalizedJourneyStateMeta(booking.journeyState, t);
  const ticketStatusKey = booking.ticket?.status ?? 'VALID';
  const originDisplay = getStationLocalizedName(t, booking.origin.code, booking.origin.name);
  const destDisplay = getStationLocalizedName(
    t,
    booking.destination.code,
    booking.destination.name
  );

  const handleCreateShareLink = async () => {
    if (!booking) return;
    setSharing(true);
    try {
      const created = await createShareLink(booking.id, 6, t('qrTicket.shareLabel'));
      setShareLinks((prev) => [created.shareLink, ...prev]);
      setShareNote(
        created.urlGuidance || (created.isLocalDevUrl ? t('qrTicket.localDevUrlNote') : null)
      );
      await Share.share({
        message: t('qrTicket.shareMessage', {
          number: localizeDigits(booking.trainNumber, language),
          origin: booking.origin.code,
          dest: booking.destination.code,
          url: created.shareUrl,
        }),
      });
    } catch (e) {
      Alert.alert(t('qrTicket.shareLinkError'), (e as Error).message);
    } finally {
      setSharing(false);
    }
  };

  const handleRevokeShare = async (shareId: string) => {
    try {
      await revokeShareLink(shareId);
      setShareLinks((prev) => prev.map((s) => (s.id === shareId ? { ...s, isActive: false } : s)));
    } catch (e) {
      Alert.alert(t('qrTicket.revokeFailed'), (e as Error).message);
    }
  };

  return (
    <ScreenContainer
      title={t('qrTicket.title')}
      subtitle={t('bookingConfirm.refLabel', { ref: booking.bookingRef })}
      onBack={() => navigation.goBack()}
    >
      {!isOnline ? (
        <OfflineBannerCard text={`${dataFreshnessLabel} • ${t('qrTicket.offlineQrBanner')}`} />
      ) : null}

      <AppCard elevated style={styles.ticketCard}>
        <BrandGradientBar height={4} style={styles.cardTopAccent} />
        <View style={styles.topRow}>
          <View style={styles.brandHeaderCol}>
            <PravahaLogo symbolHeight={24} showWordmark={false} style={{ padding: 0 }} />
            <View style={styles.flex}>
              <Text style={styles.brandTag}>{t('qrTicket.brandTag')}</Text>
              <Text style={styles.trainHeader}>
                #{localizeDigits(booking.trainNumber, language)} • {booking.trainName}
              </Text>
            </View>
          </View>
          <StatusBadge
            label={t(`qrTicket.ticketStatus.${ticketStatusKey}`, {
              defaultValue: ticketStatusKey,
            })}
            color={booking.ticket?.status === 'CANCELLED' ? COLORS.error : COLORS.success}
            backgroundColor={
              booking.ticket?.status === 'CANCELLED'
                ? COLORS.errorBackground
                : COLORS.successBackground
            }
          />
        </View>

        <View style={styles.qrSection}>
          <QrCodeMatrix value={booking.ticket?.qrPayload || booking.bookingRef} size={208} />
          <Text style={styles.ticketCode}>{booking.ticket?.ticketCode}</Text>
          <Text style={styles.payloadHint} numberOfLines={1}>
            {t('qrTicket.signedHint', { ref: booking.bookingRef })}
          </Text>
        </View>

        <View style={styles.dashedDivider} />

        <View style={styles.routeBlock}>
          <View style={styles.flex}>
            <Text style={styles.stationCode}>{booking.origin.code}</Text>
            <Text style={styles.stationName}>{originDisplay}</Text>
            <Text style={styles.timeText}>
              {t('common.dep')} {formatLocaleTime(booking.origin.departureTime, language)}
            </Text>
          </View>
          <AppIcon name="arrow-right" size={20} color={COLORS.primary} />
          <View style={[styles.flex, styles.right]}>
            <Text style={styles.stationCode}>{booking.destination.code}</Text>
            <Text style={styles.stationName}>{destDisplay}</Text>
            <Text style={styles.timeText}>
              {t('common.arr')} {formatLocaleTime(booking.destination.arrivalTime, language)}
            </Text>
          </View>
        </View>

        <View style={styles.metaGrid}>
          <View style={styles.metaCell}>
            <Text style={styles.metaLabel}>{t('qrTicket.dateLabel')}</Text>
            <Text style={styles.metaVal}>{formatLocaleDate(booking.travelDate, language)}</Text>
          </View>
          <View style={styles.metaCell}>
            <Text style={styles.metaLabel}>{t('qrTicket.platformLabel')}</Text>
            <Text style={styles.metaValAccent}>
              {t('common.platformShort')} {formatLocaleNumber(booking.assignedPlatform, language)}
            </Text>
          </View>
          <View style={styles.metaCell}>
            <Text style={styles.metaLabel}>{t('qrTicket.gateLabel')}</Text>
            <Text style={styles.metaVal}>{booking.boardingGate}</Text>
          </View>
          <View style={styles.metaCell}>
            <Text style={styles.metaLabel}>{t('qrTicket.statusLabel')}</Text>
            <Text style={[styles.metaVal, { color: stateMeta.color }]}>{stateMeta.label}</Text>
          </View>
        </View>

        <View style={styles.paxList}>
          {booking.passengers.map((p) => (
            <View key={p.id} style={styles.paxRow}>
              <Text style={styles.paxName}>{p.fullName}</Text>
              <Text style={styles.paxSeat}>
                {t('qrTicket.coachSeat', {
                  coach: p.coachCode,
                  seat: localizeDigits(p.seatNumber, language),
                })}
              </Text>
            </View>
          ))}
        </View>
      </AppCard>

      {validationResult ? (
        <AppCard
          style={{
            borderColor: validationResult.valid ? COLORS.success : COLORS.error,
            backgroundColor: validationResult.valid
              ? COLORS.successBackground
              : COLORS.errorBackground,
          }}
        >
          <View style={styles.valRow}>
            <AppIcon
              name={validationResult.valid ? 'shield-check' : 'alert-circle'}
              size={22}
              color={validationResult.valid ? COLORS.success : COLORS.error}
            />
            <Text
              style={[
                styles.valText,
                { color: validationResult.valid ? COLORS.success : COLORS.error },
              ]}
            >
              {validationResult.message}
            </Text>
          </View>
        </AppCard>
      ) : null}

      <AppButton
        title={t('qrTicket.verifyBtn')}
        variant="secondary"
        onPress={() => void handleVerifyQr()}
        loading={validating}
        icon={<AppIcon name="shield-check" size={18} color={COLORS.primary} />}
      />

      {booking.journeyState === 'ONBOARD' ||
      booking.journeyState === 'ARRIVING' ||
      booking.journeyState === 'COMPLETED' ? (
        <AppButton
          title={t('qrTicket.openLiveBtn')}
          onPress={() => navigation.navigate('MainTabs', { screen: 'JourneyTab' })}
          icon={<AppIcon name="navigation" size={18} color={COLORS.white} />}
        />
      ) : (
        <AppButton
          title={t('qrTicket.goBoardingBtn')}
          onPress={() => navigation.navigate('PlatformBoarding', { bookingId: booking.id })}
          icon={<AppIcon name="log-in" size={18} color={COLORS.white} />}
        />
      )}

      {booking.journeyState !== 'CANCELLED' && booking.journeyState !== 'COMPLETED' ? (
        <AppCard variant="secondary" style={styles.shareCard}>
          <Text style={styles.trainHeader}>{t('qrTicket.shareTitle')}</Text>
          <Text style={styles.shareSub}>{t('qrTicket.shareSubtitle')}</Text>
          <AppButton
            title={t('qrTicket.shareBtn')}
            variant="secondary"
            loading={sharing}
            onPress={() => void handleCreateShareLink()}
            icon={<AppIcon name="share" size={18} color={COLORS.primary} />}
          />
          {shareNote ? <Text style={styles.payloadHint}>{shareNote}</Text> : null}
          {shareLinks.filter((l) => l.isActive).map((l) => (
            <View key={l.id} style={styles.shareLinkRow}>
              <Text style={styles.paxName}>
                {t('qrTicket.activeUntil', { time: formatLocaleTime(l.expiresAt, language) })}
              </Text>
              <Pressable
                onPress={() => void handleRevokeShare(l.id)}
                hitSlop={10}
                accessibilityRole="button"
                accessibilityLabel={t('qrTicket.revokeA11y')}
                style={styles.revokeBtn}
              >
                <Text style={styles.revokeText}>{t('qrTicket.revokeBtn')}</Text>
              </Pressable>
            </View>
          ))}
        </AppCard>
      ) : null}
    </ScreenContainer>
  );
};

const styles = StyleSheet.create({
  flex: { flex: 1 },
  ticketCard: {
    gap: SPACING.lg,
    overflow: 'hidden',
  },
  cardTopAccent: {
    marginTop: -SPACING.lg,
    marginHorizontal: -SPACING.lg,
    width: undefined,
  },
  topRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    gap: SPACING.sm,
  },
  brandHeaderCol: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACING.sm,
  },
  brandTag: {
    ...TYPOGRAPHY.captionMedium,
    color: COLORS.primary,
    fontWeight: '700',
  },
  trainHeader: {
    ...TYPOGRAPHY.cardTitle,
    color: COLORS.textPrimary,
  },
  qrSection: {
    alignItems: 'center',
    gap: SPACING.sm,
  },
  ticketCode: {
    ...TYPOGRAPHY.label,
    color: COLORS.textPrimary,
    letterSpacing: 1,
  },
  payloadHint: {
    ...TYPOGRAPHY.caption,
    color: COLORS.textSecondary,
  },
  dashedDivider: {
    borderBottomWidth: 1,
    borderStyle: 'dashed',
    borderColor: COLORS.controlBorder,
  },
  routeBlock: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: SPACING.sm,
  },
  right: {
    alignItems: 'flex-end',
  },
  stationCode: {
    ...TYPOGRAPHY.pageHeading,
    color: COLORS.textPrimary,
  },
  stationName: {
    ...TYPOGRAPHY.caption,
    color: COLORS.textSecondary,
  },
  timeText: {
    ...TYPOGRAPHY.label,
    color: COLORS.primary,
    marginTop: 2,
  },
  metaGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: SPACING.sm,
    backgroundColor: COLORS.surfaceSecondary,
    borderRadius: RADII.md,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: SPACING.md,
  },
  metaCell: {
    width: '47%',
    gap: 2,
  },
  metaLabel: {
    ...TYPOGRAPHY.captionMedium,
    color: COLORS.textSecondary,
  },
  metaVal: {
    ...TYPOGRAPHY.label,
    color: COLORS.textPrimary,
  },
  metaValAccent: {
    ...TYPOGRAPHY.label,
    color: COLORS.primary,
  },
  paxList: {
    gap: SPACING.xs,
  },
  paxRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingVertical: SPACING.xs,
  },
  paxName: {
    ...TYPOGRAPHY.bodyMedium,
    color: COLORS.textPrimary,
  },
  paxSeat: {
    ...TYPOGRAPHY.label,
    color: COLORS.primary,
  },
  valRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACING.sm,
  },
  valText: {
    flex: 1,
    ...TYPOGRAPHY.bodyMedium,
  },
  shareCard: {
    gap: SPACING.md,
  },
  shareSub: {
    ...TYPOGRAPHY.caption,
    color: COLORS.textSecondary,
  },
  shareLinkRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingTop: SPACING.xs,
  },
  revokeBtn: {
    minHeight: 36,
    justifyContent: 'center',
    paddingHorizontal: SPACING.sm,
  },
  revokeText: {
    ...TYPOGRAPHY.label,
    color: COLORS.error,
    fontFamily: FONT_FAMILIES.bodySemiBold,
  },
});
