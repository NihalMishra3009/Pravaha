import { BottomTabNavigationProp } from '@react-navigation/bottom-tabs';
import { CompositeNavigationProp, useNavigation } from '@react-navigation/native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import React, { useCallback, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, Pressable, RefreshControl, StyleSheet, Text, View } from 'react-native';
import { AppButton } from '../components/AppButton';
import { AppCard } from '../components/AppCard';
import { AppIcon } from '../components/AppIcon';
import { ScreenContainer } from '../components/ScreenContainer';
import { SegmentedControl } from '../components/SegmentedControl';
import { EmptyStateCard } from '../components/StateFeedbackCard';
import { StatusBadge } from '../components/StatusBadge';
import { getLocalizedJourneyStateMeta } from '../constants/journeyStates';
import { formatCurrencyInr } from '../constants/stations';
import { useApp } from '../context/AppContext';
import {
  formatLocaleDate,
  formatLocaleNumber,
  formatLocaleTime,
  localizeDigits,
} from '../i18n/localeFormat';
import { MainTabParamList, RootStackParamList } from '../navigation/types';
import { apiClient } from '../services/apiClient';
import { COLORS, RADII, SPACING, TYPOGRAPHY } from '../theme/tokens';

type TicketsNav = CompositeNavigationProp<
  BottomTabNavigationProp<MainTabParamList, 'TicketsTab'>,
  NativeStackNavigationProp<RootStackParamList>
>;

type TicketTab = 'UPCOMING' | 'COMPLETED' | 'CANCELLED';

export const MyTicketsScreen: React.FC = () => {
  const { t } = useTranslation();
  const navigation = useNavigation<TicketsNav>();
  const { language, bookings, refreshBookings, setSelectedBookingId } = useApp();
  const [tab, setTab] = useState<TicketTab>('UPCOMING');
  const [busyId, setBusyId] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const handleRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      await refreshBookings();
    } finally {
      setRefreshing(false);
    }
  }, [refreshBookings]);

  const filtered = useMemo(() => {
    return bookings.filter((b) => {
      if (tab === 'CANCELLED') return b.journeyState === 'CANCELLED';
      if (tab === 'COMPLETED') return b.journeyState === 'COMPLETED';
      return b.journeyState !== 'CANCELLED' && b.journeyState !== 'COMPLETED';
    });
  }, [bookings, tab]);

  const handleCancel = (bookingId: string, refCode: string) => {
    Alert.alert(
      t('myTickets.cancelDialogTitle'),
      t('myTickets.cancelDialogBody', { ref: refCode }),
      [
        { text: t('myTickets.keepTicket'), style: 'cancel' },
        {
          text: t('myTickets.confirmCancel'),
          style: 'destructive',
          onPress: async () => {
            setBusyId(bookingId);
            try {
              await apiClient.cancelBooking(bookingId);
              await refreshBookings();
            } catch (e) {
              Alert.alert(t('myTickets.cancelFailed'), (e as Error).message);
            } finally {
              setBusyId(null);
            }
          },
        },
      ]
    );
  };

  return (
    <ScreenContainer
      title={t('myTickets.title')}
      subtitle={t('myTickets.subtitle')}
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          onRefresh={() => void handleRefresh()}
          tintColor={COLORS.primary}
          colors={[COLORS.primary]}
        />
      }
      rightAction={
        <Pressable
          onPress={() => void refreshBookings()}
          style={({ pressed }) => [styles.refreshBtn, pressed && styles.refreshBtnPressed]}
          hitSlop={8}
          accessibilityRole="button"
          accessibilityLabel={t('common.retry')}
        >
          <AppIcon name="refresh" size={18} color={COLORS.primary} />
        </Pressable>
      }
    >
      <SegmentedControl
        value={tab}
        onChange={setTab}
        options={[
          { key: 'UPCOMING', label: t('myTickets.tabs.UPCOMING') },
          { key: 'COMPLETED', label: t('myTickets.tabs.COMPLETED') },
          { key: 'CANCELLED', label: t('myTickets.tabs.CANCELLED') },
        ]}
      />

      {filtered.length === 0 ? (
        <EmptyStateCard
          icon="ticket"
          showIllustration={tab === 'UPCOMING'}
          title={t('myTickets.emptyTitle', { tab: t(`myTickets.tabs.${tab}`) })}
          body={t('myTickets.emptySub')}
          actionLabel={tab === 'UPCOMING' ? t('myTickets.planJourneyBtn') : undefined}
          onAction={tab === 'UPCOMING' ? () => navigation.navigate('HomeTab') : undefined}
        />
      ) : (
        <View style={styles.list}>
          {filtered.map((b) => {
            const meta = getLocalizedJourneyStateMeta(b.journeyState, t);
            const canCancel =
              b.journeyState === 'BOOKED' ||
              b.journeyState === 'AT_STATION' ||
              b.journeyState === 'BOARDING';

            return (
              <AppCard
                key={b.id}
                elevated={b.journeyState !== 'CANCELLED'}
                onPress={() => {
                  setSelectedBookingId(b.id);
                  navigation.navigate('QrTicket', { bookingId: b.id });
                }}
              >
                <View style={styles.cardTop}>
                  <View style={styles.flex}>
                    <Text style={styles.refText}>
                      {t('common.refShort')} {b.bookingRef}
                    </Text>
                    <Text style={styles.routeText}>
                      {b.origin.code} → {b.destination.code}
                    </Text>
                  </View>
                  <StatusBadge
                    label={meta.label}
                    color={meta.color}
                    backgroundColor={meta.bg}
                  />
                </View>

                <Text style={styles.trainLine}>
                  {t('home.trainPrefix', { number: localizeDigits(b.trainNumber, language) })} •{' '}
                  {b.trainName} • {formatLocaleDate(b.travelDate, language)}
                </Text>
                <Text style={styles.detailLine}>
                  {t('common.dep')} {formatLocaleTime(b.origin.departureTime, language)} •{' '}
                  {t('common.platformShort')} {formatLocaleNumber(b.assignedPlatform, language)} •{' '}
                  {b.passengers
                    .map((p) => `${p.coachCode}-${localizeDigits(p.seatNumber, language)}`)
                    .join(', ')}{' '}
                  • {formatCurrencyInr(b.totalFareInr, language)}
                </Text>

                <View style={styles.actionsRow}>
                  <AppButton
                    title={t('myTickets.qrPassBtn')}
                    compact
                    style={styles.flex}
                    onPress={() => {
                      setSelectedBookingId(b.id);
                      navigation.navigate('QrTicket', { bookingId: b.id });
                    }}
                  />
                  {b.journeyState !== 'CANCELLED' ? (
                    <AppButton
                      title={
                        b.journeyState === 'ONBOARD' || b.journeyState === 'ARRIVING'
                          ? t('myTickets.liveModeBtn')
                          : t('myTickets.boardingBtn')
                      }
                      variant="secondary"
                      compact
                      style={styles.flex}
                      onPress={() => {
                        setSelectedBookingId(b.id);
                        if (b.journeyState === 'ONBOARD' || b.journeyState === 'ARRIVING') {
                          navigation.navigate('JourneyTab', { bookingId: b.id });
                        } else {
                          navigation.navigate('PlatformBoarding', { bookingId: b.id });
                        }
                      }}
                    />
                  ) : null}
                  {canCancel ? (
                    <AppButton
                      title={t('myTickets.cancelBtn')}
                      variant="danger"
                      compact
                      loading={busyId === b.id}
                      onPress={() => handleCancel(b.id, b.bookingRef)}
                    />
                  ) : null}
                </View>
              </AppCard>
            );
          })}
        </View>
      )}
    </ScreenContainer>
  );
};

const styles = StyleSheet.create({
  flex: { flex: 1 },
  refreshBtn: {
    width: 44,
    height: 44,
    borderRadius: RADII.pill,
    backgroundColor: COLORS.surfaceSecondary,
    borderWidth: 1,
    borderColor: COLORS.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  refreshBtnPressed: {
    backgroundColor: COLORS.surfaceTint,
    borderColor: COLORS.primary,
  },
  list: {
    gap: SPACING.md,
  },
  cardTop: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    gap: SPACING.sm,
  },
  refText: {
    ...TYPOGRAPHY.captionMedium,
    color: COLORS.primary,
    fontWeight: '700',
  },
  routeText: {
    ...TYPOGRAPHY.pageHeading,
    color: COLORS.textPrimary,
    marginTop: 2,
  },
  trainLine: {
    ...TYPOGRAPHY.bodyMedium,
    color: COLORS.textPrimary,
    marginTop: SPACING.sm,
  },
  detailLine: {
    ...TYPOGRAPHY.caption,
    color: COLORS.textSecondary,
    marginTop: 4,
  },
  actionsRow: {
    flexDirection: 'row',
    gap: SPACING.sm,
    marginTop: SPACING.md,
  },
});
