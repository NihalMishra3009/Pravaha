import { RouteProp, useNavigation, useRoute } from '@react-navigation/native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import * as Haptics from 'expo-haptics';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { AppCard } from '../components/AppCard';
import { AppIcon } from '../components/AppIcon';
import { ScreenContainer } from '../components/ScreenContainer';
import {
  EmptyStateCard,
  ErrorStateCard,
  LoadingStateView,
} from '../components/StateFeedbackCard';
import { StatusBadge } from '../components/StatusBadge';
import { formatCurrencyInr, formatDurationMinutes } from '../constants/stations';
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
import { TrainSearchResult } from '../types/models';

type ResultsRoute = RouteProp<RootStackParamList, 'TrainSearchResults'>;
type ResultsNav = NativeStackNavigationProp<RootStackParamList, 'TrainSearchResults'>;

type SortMode = 'EARLIEST' | 'FASTEST' | 'CHEAPEST';
type FilterMode = 'ALL' | 'LIMITED_STOP' | 'ALL_STOP' | 'EXPRESS_SHUTTLE';

export const TrainSearchResultsScreen: React.FC = () => {
  const { t } = useTranslation();
  const { language } = useApp();
  const route = useRoute<ResultsRoute>();
  const navigation = useNavigation<ResultsNav>();
  const { fromCode, toCode, date, passengers } = route.params;

  const [trains, setTrains] = useState<TrainSearchResult[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sortMode, setSortMode] = useState<SortMode>('EARLIEST');
  const [filterMode, setFilterMode] = useState<FilterMode>('ALL');

  const fetchResults = useCallback(
    async (isRefresh = false) => {
      if (isRefresh) setRefreshing(true);
      else setLoading(true);
      setError(null);
      try {
        const res = await apiClient.searchTrains({
          from: fromCode,
          to: toCode,
          date,
          passengers,
        });
        setTrains(res.trains);
      } catch (e) {
        setError((e as Error).message);
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [fromCode, toCode, date, passengers]
  );

  useEffect(() => {
    void fetchResults();
  }, [fetchResults]);

  const displayedTrains = useMemo(() => {
    const filtered =
      filterMode === 'ALL'
        ? trains
        : trains.filter((train) => train.serviceType === filterMode);

    return [...filtered].sort((a, b) => {
      if (sortMode === 'FASTEST') return a.durationMinutes - b.durationMinutes;
      if (sortMode === 'CHEAPEST') {
        return a.classes.STANDARD.fareInr - b.classes.STANDARD.fareInr;
      }
      return a.origin.departureTime.localeCompare(b.origin.departureTime);
    });
  }, [trains, sortMode, filterMode]);

  const paxLabel = passengers === 1 ? t('common.passenger') : t('common.passengers');

  return (
    <ScreenContainer
      title={`${fromCode} → ${toCode}`}
      subtitle={t('searchResults.subtitle', {
        date: formatLocaleDate(date, language),
        count: formatLocaleNumber(passengers, language),
        label: paxLabel,
      })}
      onBack={() => navigation.goBack()}
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          onRefresh={() => void fetchResults(true)}
          tintColor={COLORS.primary}
          colors={[COLORS.primary]}
        />
      }
    >
      {/* Sort & Service Filters */}
      <View style={styles.controlsWrap}>
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chipRow}>
          {(['EARLIEST', 'FASTEST', 'CHEAPEST'] as SortMode[]).map((s) => {
            const active = sortMode === s;
            return (
              <Pressable
                key={s}
                onPress={() => {
                  void Haptics.selectionAsync();
                  setSortMode(s);
                }}
                accessibilityRole="button"
                accessibilityState={{ selected: active }}
                style={[styles.chip, active && styles.chipActive]}
              >
                {active ? <AppIcon name="check" size={14} color={COLORS.primary} /> : null}
                <Text style={[styles.chipText, active && styles.chipTextActive]}>
                  {s === 'EARLIEST'
                    ? t('searchResults.sortDeparture')
                    : s === 'FASTEST'
                    ? t('searchResults.sortDuration')
                    : t('searchResults.sortFare')}
                </Text>
              </Pressable>
            );
          })}
        </ScrollView>

        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chipRow}>
          {(
            [
              { key: 'ALL', label: t('searchResults.filterAll') },
              { key: 'LIMITED_STOP', label: t('searchResults.filterLimited') },
              { key: 'EXPRESS_SHUTTLE', label: t('searchResults.filterExpress') },
              { key: 'ALL_STOP', label: t('searchResults.filterAllStops') },
            ] as Array<{ key: FilterMode; label: string }>
          ).map((f) => {
            const active = filterMode === f.key;
            return (
              <Pressable
                key={f.key}
                onPress={() => {
                  void Haptics.selectionAsync();
                  setFilterMode(f.key);
                }}
                accessibilityRole="button"
                accessibilityState={{ selected: active }}
                style={[styles.chip, active && styles.chipActive]}
              >
                {active ? <AppIcon name="check" size={14} color={COLORS.primary} /> : null}
                <Text style={[styles.chipText, active && styles.chipTextActive]}>
                  {f.label}
                </Text>
              </Pressable>
            );
          })}
        </ScrollView>
      </View>

      {loading ? (
        <LoadingStateView message={t('searchResults.searching')} />
      ) : error ? (
        <ErrorStateCard
          message={error}
          retryLabel={t('searchResults.retrySearch')}
          onRetry={() => void fetchResults()}
        />
      ) : displayedTrains.length === 0 ? (
        <EmptyStateCard
          icon="train"
          title={`${fromCode} → ${toCode}`}
          body={t('searchResults.emptyFilter', { from: fromCode, to: toCode })}
          actionLabel={t('searchResults.showAllServices')}
          onAction={() => setFilterMode('ALL')}
        />
      ) : (
        <View style={styles.list}>
          {displayedTrains.map((train) => {
            const isExpress = train.serviceType !== 'ALL_STOP';
            return (
              <AppCard
                key={train.scheduleId}
                elevated={isExpress}
                onPress={() => navigation.navigate('TrainDetails', { train, passengers })}
                accessibilityLabel={t('searchResults.cardA11y', {
                  number: localizeDigits(train.trainNumber, language),
                  name: train.trainName,
                  time: formatLocaleTime(train.origin.departureTime, language),
                })}
              >
                <View style={styles.cardHeader}>
                  <View style={styles.flex}>
                    <Text style={styles.trainNumber}>
                      #{localizeDigits(train.trainNumber, language)} • {train.trainName}
                    </Text>
                    <Text style={styles.directionText}>
                      {t(`directions.${train.direction}`, { defaultValue: train.direction })} •{' '}
                      {formatLocaleNumber(train.distanceKm, language)} {t('common.km')}
                    </Text>
                  </View>
                  <StatusBadge
                    label={t(`serviceTypes.${train.serviceType}`, {
                      defaultValue: train.serviceType.replace('_', ' '),
                    })}
                    color={isExpress ? COLORS.primary : COLORS.info}
                    backgroundColor={isExpress ? COLORS.surfaceTint : COLORS.infoBackground}
                  />
                </View>

                <View style={styles.timingRow}>
                  <View>
                    <Text style={styles.timeText}>
                      {formatLocaleTime(train.origin.departureTime, language)}
                    </Text>
                    <Text style={styles.stationCode}>{train.origin.code}</Text>
                  </View>

                  <View style={styles.durationWrap}>
                    <Text style={styles.durationText}>
                      {formatDurationMinutes(train.durationMinutes, t, language)}
                    </Text>
                    <View style={styles.lineBar}>
                      <View style={styles.dot} />
                      <View style={styles.line} />
                      <AppIcon name="zap" size={14} color={COLORS.primary} />
                      <View style={styles.line} />
                      <View style={styles.dot} />
                    </View>
                    <Text style={styles.stopsCount}>
                      {train.intermediateStopsCount === 0
                        ? t('searchResults.nonStop')
                        : train.intermediateStopsCount === 1
                        ? t('searchResults.intermediateOne')
                        : t('searchResults.intermediateMany', {
                            count: formatLocaleNumber(train.intermediateStopsCount, language),
                          })}
                    </Text>
                  </View>

                  <View style={styles.rightAlign}>
                    <Text style={styles.timeText}>
                      {formatLocaleTime(train.destination.arrivalTime, language)}
                    </Text>
                    <Text style={styles.stationCode}>{train.destination.code}</Text>
                  </View>
                </View>

                <View style={styles.classStrip}>
                  {(['STANDARD', 'EXECUTIVE', 'BUSINESS'] as const).map((cls) => {
                    const info = train.classes[cls];
                    const low = info.availableSeats < passengers;
                    return (
                      <View key={cls} style={styles.classPill}>
                        <Text style={styles.classLabel}>
                          {t(`trainDetails.classes.${cls}.short`)}
                        </Text>
                        <Text style={styles.classFare}>
                          {formatCurrencyInr(info.fareInr, language)}
                        </Text>
                        <Text style={[styles.classAvail, low && styles.classSoldOut]}>
                          {t('searchResults.seatsCount', {
                            count: formatLocaleNumber(info.availableSeats, language),
                          })}
                        </Text>
                      </View>
                    );
                  })}
                </View>
              </AppCard>
            );
          })}
          <Text style={styles.disclaimer}>{t('searchResults.disclaimer')}</Text>
        </View>
      )}
    </ScreenContainer>
  );
};

const styles = StyleSheet.create({
  flex: { flex: 1 },
  controlsWrap: {
    gap: SPACING.sm,
  },
  chipRow: {
    gap: SPACING.sm,
  },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    minHeight: 40,
    paddingHorizontal: SPACING.md,
    paddingVertical: SPACING.sm,
    borderRadius: RADII.pill,
    backgroundColor: COLORS.surfaceSecondary,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  chipActive: {
    backgroundColor: COLORS.surfaceTint,
    borderColor: COLORS.primary,
    borderWidth: 1.5,
  },
  chipText: {
    ...TYPOGRAPHY.captionMedium,
    color: COLORS.textSecondary,
    fontSize: 13,
  },
  chipTextActive: {
    color: COLORS.primary,
    fontFamily: FONT_FAMILIES.bodySemiBold,
  },
  list: {
    gap: SPACING.md,
  },
  cardHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'flex-start',
    gap: SPACING.sm,
  },
  trainNumber: {
    ...TYPOGRAPHY.cardTitle,
    color: COLORS.textPrimary,
  },
  directionText: {
    ...TYPOGRAPHY.caption,
    color: COLORS.textSecondary,
    marginTop: 2,
  },
  timingRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginTop: SPACING.lg,
  },
  timeText: {
    fontFamily: FONT_FAMILIES.headingBold,
    fontSize: 22,
    color: COLORS.textPrimary,
  },
  stationCode: {
    ...TYPOGRAPHY.label,
    color: COLORS.primary,
    marginTop: 2,
  },
  rightAlign: {
    alignItems: 'flex-end',
  },
  durationWrap: {
    flex: 1,
    alignItems: 'center',
    paddingHorizontal: SPACING.md,
    gap: 4,
  },
  durationText: {
    ...TYPOGRAPHY.captionMedium,
    color: COLORS.textPrimary,
    fontFamily: FONT_FAMILIES.bodySemiBold,
  },
  lineBar: {
    flexDirection: 'row',
    alignItems: 'center',
    width: '100%',
    gap: 4,
  },
  dot: {
    width: 7,
    height: 7,
    borderRadius: 3.5,
    backgroundColor: COLORS.primary,
  },
  line: {
    flex: 1,
    height: 1.5,
    backgroundColor: COLORS.border,
  },
  stopsCount: {
    ...TYPOGRAPHY.caption,
    color: COLORS.textSecondary,
    fontSize: 12,
  },
  classStrip: {
    flexDirection: 'row',
    gap: SPACING.sm,
    marginTop: SPACING.lg,
  },
  classPill: {
    flex: 1,
    backgroundColor: COLORS.surfaceSecondary,
    borderRadius: RADII.md,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: SPACING.sm,
    alignItems: 'center',
    gap: 2,
  },
  classLabel: {
    ...TYPOGRAPHY.captionMedium,
    color: COLORS.textSecondary,
    fontWeight: '600',
  },
  classFare: {
    ...TYPOGRAPHY.label,
    color: COLORS.textPrimary,
    fontSize: 15,
  },
  classAvail: {
    ...TYPOGRAPHY.captionMedium,
    fontSize: 11,
    color: COLORS.success,
  },
  classSoldOut: {
    color: COLORS.error,
  },
  disclaimer: {
    ...TYPOGRAPHY.caption,
    color: COLORS.textSecondary,
    textAlign: 'center',
    marginTop: SPACING.sm,
  },
});
