import { useNavigation } from '@react-navigation/native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import React, { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, Pressable, RefreshControl, StyleSheet, Text, View } from 'react-native';
import { AppCard } from '../components/AppCard';
import { AppIcon, AppIconName } from '../components/AppIcon';
import { ScreenContainer } from '../components/ScreenContainer';
import {
  EmptyStateCard,
  ErrorStateCard,
  LoadingStateView,
  OfflineBannerCard,
} from '../components/StateFeedbackCard';
import { StatusBadge } from '../components/StatusBadge';
import { useApp } from '../context/AppContext';
import { formatLocaleNumber, formatLocaleTime } from '../i18n/localeFormat';
import { formatLocalizedNotification } from '../i18n/notificationFormatter';
import { RootStackParamList } from '../navigation/types';
import { resolveNotificationNavigationTarget } from '../services/notificationUtils';
import { COLORS, FONT_FAMILIES, RADII, SPACING, TYPOGRAPHY } from '../theme/tokens';
import type { AppNotification } from '../types/models';

type NotifNav = NativeStackNavigationProp<RootStackParamList, 'NotificationCentre'>;

function iconForEvent(eventType: string): {
  name: AppIconName;
  color: string;
  bg: string;
} {
  switch (eventType) {
    case 'DEPARTURE_REMINDER':
      return { name: 'clock', color: COLORS.primary, bg: COLORS.surfaceTint };
    case 'BOARDING_STARTED':
      return { name: 'log-in', color: COLORS.primary, bg: COLORS.surfaceTint };
    case 'BOARDING_CLOSING_SOON':
      return { name: 'alert-circle', color: COLORS.warning, bg: COLORS.warningBackground };
    case 'PASSENGER_BOARDED':
      return { name: 'check-circle', color: COLORS.success, bg: COLORS.successBackground };
    case 'PLATFORM_CHANGED':
      return { name: 'swap-horizontal', color: COLORS.warning, bg: COLORS.warningBackground };
    case 'NAVIGATION_REROUTED':
      return { name: 'git-branch', color: COLORS.info, bg: COLORS.infoBackground };
    case 'TRAIN_DELAYED':
      return { name: 'clock', color: COLORS.error, bg: COLORS.errorBackground };
    case 'TRAIN_CANCELLED':
      return { name: 'x-circle', color: COLORS.error, bg: COLORS.errorBackground };
    case 'RECOVERY_OFFERED':
      return { name: 'refresh', color: COLORS.warning, bg: COLORS.warningBackground };
    case 'DESTINATION_APPROACHING':
      return { name: 'navigation', color: COLORS.info, bg: COLORS.infoBackground };
    case 'JOURNEY_COMPLETED':
      return { name: 'shield-check', color: COLORS.success, bg: COLORS.successBackground };
    default:
      return { name: 'ticket', color: COLORS.primary, bg: COLORS.surfaceTint };
  }
}

export const NotificationCentreScreen: React.FC = () => {
  const { t } = useTranslation();
  const navigation = useNavigation<NotifNav>();
  const {
    language,
    notifications,
    unreadCount,
    notificationsLoading,
    notificationsError,
    bookings,
    stations,
    setSelectedBookingId,
    isOnline,
    dataFreshnessLabel,
    refreshNotifications,
    markNotificationRead,
    markAllNotificationsRead,
  } = useApp();

  const [refreshing, setRefreshing] = useState(false);

  useEffect(() => {
    void refreshNotifications({ showLoading: notifications.length === 0 });
    // Fetch fresh notifications once when opening Notification Centre
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleRefresh = useCallback(async () => {
    setRefreshing(true);
    try {
      await refreshNotifications({ showLoading: false });
    } finally {
      setRefreshing(false);
    }
  }, [refreshNotifications]);

  const handlePressNotification = useCallback(
    (n: AppNotification) => {
      if (!n.isRead) {
        void markNotificationRead(n.id);
      }
      const target = resolveNotificationNavigationTarget(n, { bookings, stations });
      switch (target.kind) {
        case 'STATION_NAV':
          navigation.navigate('MainTabs', {
            screen: 'StationTab',
            params: target.stationCode ? { stationCode: target.stationCode } : undefined,
          });
          break;
        case 'LIVE_JOURNEY':
          if (target.bookingId) {
            setSelectedBookingId(target.bookingId);
          }
          navigation.navigate('MainTabs', { screen: 'JourneyTab' });
          break;
        case 'PLATFORM_BOARDING':
          navigation.navigate('PlatformBoarding', { bookingId: target.bookingId });
          break;
        case 'QR_TICKET':
          navigation.navigate('QrTicket', { bookingId: target.bookingId });
          break;
        case 'UNAVAILABLE':
          Alert.alert(t('notifications.title'), t(target.reasonKey));
          break;
        case 'NONE':
        default:
          break;
      }
    },
    [bookings, stations, markNotificationRead, navigation, setSelectedBookingId, t]
  );

  const subtitle =
    unreadCount === 0
      ? t('notifications.unreadZero')
      : unreadCount === 1
      ? t('notifications.unreadOne')
      : t('notifications.unreadMany', { count: formatLocaleNumber(unreadCount, language) });

  return (
    <ScreenContainer
      title={t('notifications.title')}
      subtitle={subtitle}
      onBack={() => navigation.goBack()}
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          onRefresh={() => void handleRefresh()}
          tintColor={COLORS.primary}
          colors={[COLORS.primary]}
        />
      }
      rightAction={
        unreadCount > 0 ? (
          <Pressable
            onPress={() => void markAllNotificationsRead()}
            style={({ pressed }) => [styles.markAllBtn, pressed && styles.markAllBtnPressed]}
            accessibilityRole="button"
            accessibilityLabel={t('notifications.markAllRead')}
            hitSlop={6}
          >
            <Text style={styles.markAll}>{t('notifications.markAllRead')}</Text>
          </Pressable>
        ) : null
      }
    >
      {!isOnline ? (
        <OfflineBannerCard
          text={`${dataFreshnessLabel} • ${t('notifications.offlineQueueNotice')}`}
        />
      ) : null}

      {notificationsLoading && notifications.length === 0 ? (
        <LoadingStateView message={t('notifications.loading')} />
      ) : notificationsError && notifications.length === 0 ? (
        <ErrorStateCard
          message={t('notifications.loadFailed')}
          retryLabel={t('common.retry')}
          onRetry={() => void refreshNotifications({ showLoading: true })}
        />
      ) : notifications.length === 0 ? (
        <EmptyStateCard
          icon="bell-off"
          title={t('notifications.emptyTitle')}
          body={t('notifications.emptyBody')}
        />
      ) : (
        <View style={styles.list}>
          {notifications.map((n) => {
            const icon = iconForEvent(n.eventType);
            const localizedEvent = t(`notifications.eventTypes.${n.eventType}`, {
              defaultValue: n.eventType.replace(/_/g, ' '),
            });
            const formatted = formatLocalizedNotification(n, t, language);
            const priorityLabel =
              n.priority === 'CRITICAL'
                ? t('notifications.priorities.CRITICAL')
                : n.priority === 'HIGH'
                ? t('notifications.priorities.HIGH')
                : null;
            const hasTapAction = Boolean(
              (n.action && n.action.type !== 'NONE') || n.bookingId
            );

            return (
              <AppCard
                key={n.id}
                highlighted={!n.isRead && !n.isStale}
                accessibilityLabel={`${formatted.title}. ${formatted.body}`}
                onPress={() => handlePressNotification(n)}
              >
                <View style={[styles.row, n.isStale && { opacity: 0.6 }]}>
                  <View style={[styles.iconCircle, { backgroundColor: icon.bg }]}>
                    <AppIcon name={icon.name} size={20} color={icon.color} />
                  </View>
                  <View style={styles.body}>
                    <View style={styles.titleRow}>
                      <Text style={styles.title} numberOfLines={2}>
                        {formatted.title}
                      </Text>
                      {priorityLabel ? (
                        <StatusBadge
                          label={priorityLabel}
                          color={n.priority === 'CRITICAL' ? COLORS.error : COLORS.warning}
                          backgroundColor={
                            n.priority === 'CRITICAL'
                              ? COLORS.errorBackground
                              : COLORS.warningBackground
                          }
                        />
                      ) : null}
                      {n.isStale ? (
                        <Text style={styles.staleTag}>{t('notifications.stale')}</Text>
                      ) : null}
                      {!n.isRead && !n.isStale ? <View style={styles.unreadDot} /> : null}
                    </View>
                    <Text style={styles.message}>{formatted.body}</Text>
                    <Text style={styles.timestamp}>
                      {formatLocaleTime(n.createdAt, language)} • {localizedEvent}
                      {hasTapAction ? ` • ${t('notifications.tapToOpen')}` : ''}
                    </Text>
                  </View>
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
  markAllBtn: {
    minHeight: 44,
    justifyContent: 'center',
    paddingHorizontal: SPACING.sm,
    borderRadius: RADII.sm,
  },
  markAllBtnPressed: {
    backgroundColor: COLORS.surfaceTint,
  },
  markAll: {
    ...TYPOGRAPHY.label,
    color: COLORS.primary,
  },
  list: {
    gap: SPACING.md,
  },
  row: {
    flexDirection: 'row',
    gap: SPACING.md,
  },
  iconCircle: {
    width: 42,
    height: 42,
    borderRadius: 21,
    alignItems: 'center',
    justifyContent: 'center',
  },
  body: {
    flex: 1,
    gap: 4,
  },
  titleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: SPACING.sm,
  },
  title: {
    ...TYPOGRAPHY.cardTitle,
    color: COLORS.textPrimary,
    flex: 1,
    fontSize: 15,
  },
  unreadDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: COLORS.primary,
  },
  staleTag: {
    ...TYPOGRAPHY.captionMedium,
    color: COLORS.textSecondary,
    fontFamily: FONT_FAMILIES.bodySemiBold,
  },
  message: {
    ...TYPOGRAPHY.body,
    color: COLORS.textSecondary,
    fontSize: 14,
    lineHeight: 20,
  },
  timestamp: {
    ...TYPOGRAPHY.captionMedium,
    color: COLORS.textSecondary,
    fontFamily: FONT_FAMILIES.bodyMedium,
    marginTop: 2,
  },
});
