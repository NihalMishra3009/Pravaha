import { computeBookingFareBreakdown } from '@pravaha/contracts';
import { CommonActions, RouteProp, useNavigation, useRoute } from '@react-navigation/native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import * as Haptics from 'expo-haptics';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { AppButton } from '../components/AppButton';
import { AppCard } from '../components/AppCard';
import { AppIcon } from '../components/AppIcon';
import { AppInput } from '../components/AppInput';
import { BrandGradientBar } from '../components/BrandGradientBar';
import { ScreenContainer } from '../components/ScreenContainer';
import { SectionHeader } from '../components/SectionHeader';
import { LoadingStateView } from '../components/StateFeedbackCard';
import { formatCurrencyInr } from '../constants/stations';
import { useApp } from '../context/AppContext';
import { formatLocaleNumber, localizeDigits } from '../i18n/localeFormat';
import { RootStackParamList } from '../navigation/types';
import { apiClient } from '../services/apiClient';
import { COLORS, FONT_FAMILIES, RADII, SPACING, TYPOGRAPHY } from '../theme/tokens';
import { CoachLayout, SeatItem } from '../types/models';

type SeatRoute = RouteProp<RootStackParamList, 'CoachSeatSelection'>;
type SeatNav = NativeStackNavigationProp<RootStackParamList, 'CoachSeatSelection'>;

interface PassengerFormItem {
  fullName: string;
  age: string;
  gender: 'MALE' | 'FEMALE' | 'OTHER';
  idLast4: string;
}

export const CoachSeatSelectionScreen: React.FC = () => {
  const { t } = useTranslation();
  const route = useRoute<SeatRoute>();
  const navigation = useNavigation<SeatNav>();
  const { train, passengers: passengerCount, initialClass = 'STANDARD' } = route.params;
  const { user, language, refreshBookings, refreshNotifications, setSelectedBookingId } = useApp();

  const [coaches, setCoaches] = useState<CoachLayout[]>([]);
  const [selectedCoachCode, setSelectedCoachCode] = useState<string>('');
  const [selectedSeatIds, setSelectedSeatIds] = useState<number[]>([]);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [paxForms, setPaxForms] = useState<PassengerFormItem[]>(() =>
    Array.from({ length: passengerCount }, (_, idx) => ({
      fullName: idx === 0 && user?.fullName && !user.isGuest ? user.fullName : '',
      age: '28',
      gender: 'MALE',
      idLast4: '4321',
    }))
  );

  const loadSeatMap = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiClient.getSeatMap(
        train.scheduleId,
        train.travelDate,
        train.origin.code,
        train.destination.code
      );
      setCoaches(res.coaches);
      setSelectedCoachCode((prev) => {
        if (prev && res.coaches.some((c) => c.coachCode === prev)) return prev;
        const preferred = res.coaches.find((c) => c.coachClass === initialClass);
        return preferred?.coachCode ?? res.coaches[0]?.coachCode ?? '';
      });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, [train.scheduleId, train.travelDate, train.origin.code, train.destination.code, initialClass]);

  useEffect(() => {
    void loadSeatMap();
  }, [loadSeatMap]);

  const activeCoach = useMemo(
    () => coaches.find((c) => c.coachCode === selectedCoachCode) ?? coaches[0],
    [coaches, selectedCoachCode]
  );

  const seatLookup = useMemo(() => {
    const map = new Map<number, { seat: SeatItem; coach: CoachLayout }>();
    for (const c of coaches) {
      for (const s of c.seats) {
        map.set(s.id, { seat: s, coach: c });
      }
    }
    return map;
  }, [coaches]);

  const toggleSeat = (seat: SeatItem) => {
    if (seat.status === 'OCCUPIED') return;
    setError(null);
    void Haptics.selectionAsync();

    setSelectedSeatIds((prev) => {
      if (prev.includes(seat.id)) {
        return prev.filter((id) => id !== seat.id);
      }
      if (prev.length >= passengerCount) {
        return [...prev.slice(1), seat.id];
      }
      return [...prev, seat.id];
    });
  };

  const rows = useMemo(() => {
    if (!activeCoach) return [];
    const byRow = new Map<number, SeatItem[]>();
    for (const s of activeCoach.seats) {
      const list = byRow.get(s.rowNum) ?? [];
      list.push(s);
      byRow.set(s.rowNum, list);
    }
    return Array.from(byRow.entries()).sort((a, b) => a[0] - b[0]);
  }, [activeCoach]);

  const fareSummary = useMemo(() => {
    const selectedFares = selectedSeatIds
      .map((sid) => seatLookup.get(sid))
      .filter((entry): entry is NonNullable<typeof entry> => Boolean(entry))
      .map((entry) => train.classes[entry.coach.coachClass].fareInr);

    const perSeatFares =
      selectedFares.length > 0
        ? [
            ...selectedFares,
            ...Array(Math.max(0, passengerCount - selectedFares.length)).fill(0),
          ]
        : activeCoach
          ? Array(passengerCount).fill(train.classes[activeCoach.coachClass].fareInr)
          : Array(passengerCount).fill(0);

    const breakdown = computeBookingFareBreakdown(perSeatFares);
    return {
      base: breakdown.baseFareTotal,
      convenienceFee: breakdown.convenienceFee,
      gst: breakdown.gstInr,
      total: breakdown.totalFareInr,
    };
  }, [selectedSeatIds, seatLookup, train.classes, activeCoach, passengerCount]);

  const handleConfirmBooking = async () => {
    setError(null);
    if (selectedSeatIds.length !== passengerCount) {
      setError(
        t('seatSelection.errors.selectSeats', {
          count: formatLocaleNumber(passengerCount, language),
        })
      );
      return;
    }

    for (let i = 0; i < paxForms.length; i++) {
      const p = paxForms[i];
      if (p.fullName.trim().length < 2) {
        setError(
          t('seatSelection.errors.enterName', { num: formatLocaleNumber(i + 1, language) })
        );
        return;
      }
      const ageNum = parseInt(p.age, 10);
      if (Number.isNaN(ageNum) || ageNum < 1 || ageNum > 120) {
        setError(
          t('seatSelection.errors.invalidAge', { num: formatLocaleNumber(i + 1, language) })
        );
        return;
      }
      if (!/^\d{4}$/.test(p.idLast4)) {
        setError(
          t('seatSelection.errors.invalidId', { num: formatLocaleNumber(i + 1, language) })
        );
        return;
      }
    }

    setSubmitting(true);
    try {
      await apiClient.lockSeats(
        train.scheduleId,
        train.travelDate,
        selectedSeatIds,
        train.origin.code,
        train.destination.code
      );

      const firstEntry = seatLookup.get(selectedSeatIds[0]);
      const coachClass = firstEntry?.coach.coachClass ?? initialClass;

      const idempotencyKey = `mob-${train.scheduleId}-${train.travelDate}-${selectedSeatIds.join('_')}-${Date.now()}`;
      const res = await apiClient.createBooking({
        scheduleId: train.scheduleId,
        originCode: train.origin.code,
        destinationCode: train.destination.code,
        travelDate: train.travelDate,
        coachClass,
        idempotencyKey,
        passengers: paxForms.map((p, idx) => ({
          fullName: p.fullName.trim(),
          age: parseInt(p.age, 10),
          gender: p.gender,
          idType: 'AADHAAR',
          idLast4: p.idLast4,
          seatId: selectedSeatIds[idx],
          accessibilityNeed: user?.accessibilityPrefs.wheelchairAssistance ?? false,
        })),
      });

      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      setSelectedBookingId(res.booking.id);
      await Promise.all([refreshBookings(), refreshNotifications()]);
      navigation.dispatch(
        CommonActions.reset({
          index: 1,
          routes: [
            { name: 'MainTabs', params: { screen: 'HomeTab' } },
            { name: 'BookingConfirmation', params: { bookingId: res.booking.id } },
          ],
        })
      );
    } catch (e) {
      setError((e as Error).message);
      await loadSeatMap();
    } finally {
      setSubmitting(false);
    }
  };

  const aisleAfterColIndex =
    activeCoach?.layoutType === '2+1'
      ? 1
      : activeCoach?.layoutType === '2+2'
      ? 1
      : 2;

  return (
    <ScreenContainer
      title={t('seatSelection.title')}
      subtitle={t('seatSelection.subtitle', {
        from: train.origin.code,
        to: train.destination.code,
        count: formatLocaleNumber(passengerCount, language),
      })}
      onBack={() => navigation.goBack()}
    >
      {loading ? (
        <LoadingStateView message={t('seatSelection.loadingSeats')} />
      ) : (
        <>
          {/* Coach Tabs */}
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.coachTabs}
          >
            {coaches.map((c) => {
              const active = c.coachCode === activeCoach?.coachCode;
              const availCount = c.seats.filter((s) => s.status === 'AVAILABLE').length;
              return (
                <Pressable
                  key={c.id}
                  onPress={() => {
                    void Haptics.selectionAsync();
                    setSelectedCoachCode(c.coachCode);
                  }}
                  accessibilityRole="tab"
                  accessibilityState={{ selected: active }}
                  style={[styles.coachTab, active && styles.coachTabActive]}
                >
                  <Text style={[styles.coachCode, active && styles.coachCodeActive]}>
                    {c.coachCode}
                  </Text>
                  <Text style={[styles.coachClass, active && styles.coachCodeActive]}>
                    {t(`trainDetails.classes.${c.coachClass}.short`)}
                  </Text>
                  <Text style={styles.coachAvail}>
                    {t('seatSelection.freeCount', {
                      count: formatLocaleNumber(availCount, language),
                    })}
                  </Text>
                </Pressable>
              );
            })}
          </ScrollView>

          {/* Seat Legend */}
          <View style={styles.legendRow}>
            <View style={styles.legendItem}>
              <View style={[styles.legendSwatch, styles.seatAvailable]} />
              <Text style={styles.legendText}>{t('seatSelection.available')}</Text>
            </View>
            <View style={styles.legendItem}>
              <View style={[styles.legendSwatch, styles.seatSelected]} />
              <Text style={styles.legendText}>{t('seatSelection.selected')}</Text>
            </View>
            <View style={styles.legendItem}>
              <View style={[styles.legendSwatch, styles.seatOccupied]} />
              <Text style={styles.legendText}>{t('seatSelection.occupied')}</Text>
            </View>
            <View style={styles.legendItem}>
              <AppIcon name="accessibility" size={14} color={COLORS.info} />
              <Text style={styles.legendText}>{t('seatSelection.accessible')}</Text>
            </View>
          </View>

          {/* Interactive Coach Seat Map */}
          {activeCoach ? (
            <AppCard style={styles.coachCard}>
              <View style={styles.coachNose}>
                <AppIcon name="arrow-up" size={15} color={COLORS.primary} />
                <Text style={styles.coachNoseText}>
                  {t('seatSelection.coachHeader', {
                    code: activeCoach.coachCode,
                    className: t(`trainDetails.classes.${activeCoach.coachClass}.title`),
                    layout: localizeDigits(activeCoach.layoutType, language),
                    fare: formatCurrencyInr(
                      train.classes[activeCoach.coachClass].fareInr,
                      language
                    ),
                  })}
                </Text>
              </View>

              <View style={styles.seatGrid}>
                {rows.map(([rowNum, seats]) => (
                  <View key={rowNum} style={styles.seatRow}>
                    <Text style={styles.rowLabel}>{formatLocaleNumber(rowNum, language)}</Text>
                    <View style={styles.rowSeats}>
                      {seats.map((seat, colIdx) => {
                        const isSelected = selectedSeatIds.includes(seat.id);
                        const isOccupied = seat.status === 'OCCUPIED';
                        const localSeat = localizeDigits(seat.seatNumber, language);
                        return (
                          <React.Fragment key={seat.id}>
                            <Pressable
                              disabled={isOccupied}
                              onPress={() => toggleSeat(seat)}
                              accessibilityRole="button"
                              accessibilityState={{ selected: isSelected, disabled: isOccupied }}
                              accessibilityLabel={t('seatSelection.seatA11y', {
                                seat: localSeat,
                              })}
                              style={[
                                styles.seatBox,
                                isOccupied
                                  ? styles.seatOccupied
                                  : isSelected
                                  ? styles.seatSelected
                                  : styles.seatAvailable,
                              ]}
                            >
                              <Text
                                style={[
                                  styles.seatNumText,
                                  isSelected && styles.seatNumSelected,
                                  isOccupied && styles.seatNumOccupied,
                                ]}
                              >
                                {localSeat}
                              </Text>
                              {seat.isAccessible && !isOccupied ? (
                                <AppIcon
                                  name="accessibility"
                                  size={10}
                                  color={isSelected ? COLORS.white : COLORS.info}
                                />
                              ) : null}
                            </Pressable>
                            {colIdx === aisleAfterColIndex ? (
                              <View style={styles.aisleGap} />
                            ) : null}
                          </React.Fragment>
                        );
                      })}
                    </View>
                  </View>
                ))}
              </View>
            </AppCard>
          ) : null}

          {/* Passenger Forms */}
          <View style={styles.formsSection}>
            <SectionHeader title={t('seatSelection.passengerDetails')} />
            {paxForms.map((pax, idx) => {
              const assignedId = selectedSeatIds[idx];
              const assigned = assignedId ? seatLookup.get(assignedId) : undefined;
              return (
                <AppCard key={idx} style={styles.paxCard}>
                  <View style={styles.paxCardHeader}>
                    <Text style={styles.paxCardTitle}>
                      {t('seatSelection.passengerNum', {
                        num: formatLocaleNumber(idx + 1, language),
                      })}
                    </Text>
                    <View style={[styles.seatAssignPill, assigned && styles.seatAssignPillActive]}>
                      <Text
                        style={[
                          styles.assignedSeatPill,
                          assigned && styles.assignedSeatPillActive,
                        ]}
                      >
                        {assigned
                          ? t('seatSelection.coachSeatLabel', {
                              coach: assigned.coach.coachCode,
                              seat: localizeDigits(assigned.seat.seatNumber, language),
                            })
                          : t('seatSelection.selectSeatAbove')}
                      </Text>
                    </View>
                  </View>

                  <AppInput
                    label={t('seatSelection.fullNameLabel')}
                    placeholder={t('seatSelection.fullNamePlaceholder')}
                    value={pax.fullName}
                    onChangeText={(text) =>
                      setPaxForms((prev) =>
                        prev.map((item, i) => (i === idx ? { ...item, fullName: text } : item))
                      )
                    }
                  />

                  <View style={styles.twoCol}>
                    <AppInput
                      label={t('seatSelection.ageLabel')}
                      keyboardType="number-pad"
                      maxLength={3}
                      value={pax.age}
                      containerStyle={styles.flex}
                      onChangeText={(text) =>
                        setPaxForms((prev) =>
                          prev.map((item, i) => (i === idx ? { ...item, age: text } : item))
                        )
                      }
                    />
                    <AppInput
                      label={t('seatSelection.idLast4Label')}
                      keyboardType="number-pad"
                      maxLength={4}
                      value={pax.idLast4}
                      containerStyle={styles.flex}
                      onChangeText={(text) =>
                        setPaxForms((prev) =>
                          prev.map((item, i) => (i === idx ? { ...item, idLast4: text } : item))
                        )
                      }
                    />
                  </View>

                  <View style={styles.genderRow}>
                    {(['MALE', 'FEMALE', 'OTHER'] as const).map((g) => {
                      const active = pax.gender === g;
                      return (
                        <Pressable
                          key={g}
                          onPress={() =>
                            setPaxForms((prev) =>
                              prev.map((item, i) => (i === idx ? { ...item, gender: g } : item))
                            )
                          }
                          accessibilityRole="button"
                          accessibilityState={{ selected: active }}
                          style={[styles.genderChip, active && styles.genderChipActive]}
                        >
                          {active ? <AppIcon name="check" size={14} color={COLORS.primary} /> : null}
                          <Text style={[styles.genderText, active && styles.genderTextActive]}>
                            {t(`seatSelection.gender.${g}`)}
                          </Text>
                        </Pressable>
                      );
                    })}
                  </View>
                </AppCard>
              );
            })}
          </View>

          {/* Fare Breakdown */}
          <AppCard elevated style={styles.fareCard}>
            <BrandGradientBar height={4} style={styles.fareTopAccent} />
            <Text style={styles.fareCardTitle}>{t('seatSelection.fareSummaryTitle')}</Text>
            <View style={styles.fareLine}>
              <Text style={styles.fareLabel}>
                {t('seatSelection.baseFare', {
                  count: formatLocaleNumber(selectedSeatIds.length || passengerCount, language),
                })}
              </Text>
              <Text style={styles.fareVal}>{formatCurrencyInr(fareSummary.base, language)}</Text>
            </View>
            <View style={styles.fareLine}>
              <Text style={styles.fareLabel}>{t('seatSelection.platformFee')}</Text>
              <Text style={styles.fareVal}>
                {formatCurrencyInr(fareSummary.convenienceFee, language)}
              </Text>
            </View>
            <View style={styles.fareLine}>
              <Text style={styles.fareLabel}>{t('seatSelection.gst')}</Text>
              <Text style={styles.fareVal}>{formatCurrencyInr(fareSummary.gst, language)}</Text>
            </View>
            <View style={styles.fareDivider} />
            <View style={styles.fareLine}>
              <Text style={styles.fareTotalLabel}>{t('seatSelection.totalPayable')}</Text>
              <Text style={styles.fareTotalVal}>
                {formatCurrencyInr(fareSummary.total, language)}
              </Text>
            </View>
          </AppCard>

          {error ? (
            <View style={styles.errorBox}>
              <AppIcon name="alert-circle" size={16} color={COLORS.error} />
              <Text style={styles.errorText}>{error}</Text>
            </View>
          ) : null}

          <AppButton
            title={t('seatSelection.confirmBtn', {
              amount: formatCurrencyInr(fareSummary.total, language),
            })}
            onPress={() => void handleConfirmBooking()}
            loading={submitting}
            disabled={selectedSeatIds.length !== passengerCount}
          />
        </>
      )}
    </ScreenContainer>
  );
};

const styles = StyleSheet.create({
  flex: { flex: 1 },
  coachTabs: {
    gap: SPACING.sm,
  },
  coachTab: {
    minWidth: 80,
    minHeight: 62,
    paddingHorizontal: SPACING.md,
    paddingVertical: SPACING.sm,
    borderRadius: RADII.md,
    backgroundColor: COLORS.background,
    borderWidth: 1,
    borderColor: COLORS.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
  coachTabActive: {
    borderColor: COLORS.primary,
    borderWidth: 1.5,
    backgroundColor: COLORS.surfaceTint,
  },
  coachCode: {
    ...TYPOGRAPHY.cardTitle,
    color: COLORS.textPrimary,
  },
  coachCodeActive: {
    color: COLORS.primary,
  },
  coachClass: {
    ...TYPOGRAPHY.captionMedium,
    color: COLORS.textSecondary,
  },
  coachAvail: {
    fontFamily: FONT_FAMILIES.bodyMedium,
    fontSize: 11,
    color: COLORS.success,
    marginTop: 2,
  },
  legendRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    flexWrap: 'wrap',
    gap: SPACING.sm,
    paddingHorizontal: SPACING.xs,
  },
  legendItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  legendSwatch: {
    width: 16,
    height: 16,
    borderRadius: 4,
    borderWidth: 1,
  },
  legendText: {
    ...TYPOGRAPHY.caption,
    color: COLORS.textSecondary,
  },
  coachCard: {
    gap: SPACING.md,
  },
  coachNose: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    paddingBottom: SPACING.sm,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
  },
  coachNoseText: {
    ...TYPOGRAPHY.captionMedium,
    color: COLORS.textSecondary,
    fontWeight: '600',
  },
  seatGrid: {
    gap: SPACING.sm,
  },
  seatRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACING.sm,
  },
  rowLabel: {
    width: 22,
    ...TYPOGRAPHY.captionMedium,
    color: COLORS.textSecondary,
    textAlign: 'center',
  },
  rowSeats: {
    flex: 1,
    flexDirection: 'row',
    justifyContent: 'center',
    gap: SPACING.sm,
  },
  aisleGap: {
    width: 16,
  },
  seatBox: {
    width: 44,
    height: 44,
    borderRadius: RADII.sm,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 1,
  },
  seatAvailable: {
    backgroundColor: COLORS.surfaceSecondary,
    borderColor: COLORS.controlBorder,
  },
  seatSelected: {
    backgroundColor: COLORS.primary,
    borderColor: COLORS.primary,
  },
  seatOccupied: {
    backgroundColor: '#EDEEF3',
    borderColor: COLORS.border,
    opacity: 0.65,
  },
  seatNumText: {
    fontFamily: FONT_FAMILIES.bodySemiBold,
    fontSize: 12,
    color: COLORS.textPrimary,
  },
  seatNumSelected: {
    color: COLORS.white,
  },
  seatNumOccupied: {
    color: COLORS.textSecondary,
    textDecorationLine: 'line-through',
  },
  formsSection: {
    gap: SPACING.md,
  },
  paxCard: {
    gap: SPACING.md,
  },
  paxCardHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  paxCardTitle: {
    ...TYPOGRAPHY.cardTitle,
    color: COLORS.textPrimary,
  },
  seatAssignPill: {
    paddingHorizontal: SPACING.sm + 2,
    paddingVertical: 4,
    borderRadius: RADII.pill,
    backgroundColor: COLORS.surfaceSecondary,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  seatAssignPillActive: {
    backgroundColor: COLORS.surfaceTint,
    borderColor: COLORS.primary,
  },
  assignedSeatPill: {
    ...TYPOGRAPHY.captionMedium,
    color: COLORS.textSecondary,
  },
  assignedSeatPillActive: {
    color: COLORS.primary,
    fontFamily: FONT_FAMILIES.bodySemiBold,
  },
  twoCol: {
    flexDirection: 'row',
    gap: SPACING.md,
  },
  genderRow: {
    flexDirection: 'row',
    gap: SPACING.sm,
  },
  genderChip: {
    flex: 1,
    minHeight: 44,
    flexDirection: 'row',
    gap: 5,
    paddingVertical: SPACING.sm,
    borderRadius: RADII.sm,
    borderWidth: 1,
    borderColor: COLORS.border,
    backgroundColor: COLORS.surfaceSecondary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  genderChipActive: {
    borderColor: COLORS.primary,
    borderWidth: 1.5,
    backgroundColor: COLORS.surfaceTint,
  },
  genderText: {
    ...TYPOGRAPHY.captionMedium,
    color: COLORS.textSecondary,
    fontSize: 13,
  },
  genderTextActive: {
    color: COLORS.primary,
    fontFamily: FONT_FAMILIES.bodySemiBold,
  },
  fareCard: {
    gap: SPACING.sm,
    overflow: 'hidden',
  },
  fareTopAccent: {
    marginTop: -SPACING.lg,
    marginHorizontal: -SPACING.lg,
    width: undefined,
    marginBottom: SPACING.xs,
  },
  fareCardTitle: {
    ...TYPOGRAPHY.sectionHeading,
    color: COLORS.textPrimary,
    marginBottom: SPACING.xs,
  },
  fareLine: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  fareLabel: {
    ...TYPOGRAPHY.body,
    color: COLORS.textSecondary,
    fontSize: 15,
  },
  fareVal: {
    ...TYPOGRAPHY.bodyMedium,
    color: COLORS.textPrimary,
  },
  fareDivider: {
    height: 1,
    backgroundColor: COLORS.border,
    marginVertical: SPACING.xs,
  },
  fareTotalLabel: {
    ...TYPOGRAPHY.cardTitle,
    color: COLORS.textPrimary,
  },
  fareTotalVal: {
    ...TYPOGRAPHY.pageHeading,
    color: COLORS.primary,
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
    flex: 1,
    ...TYPOGRAPHY.caption,
    color: COLORS.error,
  },
});
