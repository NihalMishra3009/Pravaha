import { RouteProp, useNavigation, useRoute } from '@react-navigation/native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import * as Haptics from 'expo-haptics';
import { Image } from 'expo-image';
import { LinearGradient } from 'expo-linear-gradient';
import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { AppButton } from '../components/AppButton';
import { AppCard } from '../components/AppCard';
import { AppIcon } from '../components/AppIcon';
import { ScreenContainer } from '../components/ScreenContainer';
import { SectionHeader } from '../components/SectionHeader';
import { StatusBadge } from '../components/StatusBadge';
import {
  formatCurrencyInr,
  formatDurationMinutes,
  getStationLocalizedName,
} from '../constants/stations';
import { useApp } from '../context/AppContext';
import {
  formatLocaleNumber,
  formatLocaleTime,
  localizeDigits,
} from '../i18n/localeFormat';
import { RootStackParamList } from '../navigation/types';
import { COLORS, FONT_FAMILIES, RADII, SHADOWS, SPACING, TYPOGRAPHY } from '../theme/tokens';
import { CoachClass } from '../types/models';

type DetailsRoute = RouteProp<RootStackParamList, 'TrainDetails'>;
type DetailsNav = NativeStackNavigationProp<RootStackParamList, 'TrainDetails'>;

const CLASS_KEYS: CoachClass[] = ['STANDARD', 'EXECUTIVE', 'BUSINESS'];

export const TrainDetailsScreen: React.FC = () => {
  const { t } = useTranslation();
  const { language } = useApp();
  const route = useRoute<DetailsRoute>();
  const navigation = useNavigation<DetailsNav>();
  const { train, passengers } = route.params;

  const [selectedClass, setSelectedClass] = useState<CoachClass>('STANDARD');
  const originDisplay = getStationLocalizedName(t, train.origin.code, train.origin.name);
  const destDisplay = getStationLocalizedName(t, train.destination.code, train.destination.name);
  const serviceBadgeLabel = t(`serviceTypes.${train.serviceType}`, {
    defaultValue: train.serviceType.replace('_', ' '),
  });

  return (
    <ScreenContainer
      title={`${t('home.trainPrefix', { number: localizeDigits(train.trainNumber, language) })}`}
      subtitle={train.trainName}
      onBack={() => navigation.goBack()}
    >
      {/* Cabin Visual Header */}
      <View style={styles.heroBanner}>
        <Image
          source={require('../../assets/images/coach-interior.jpg')}
          style={styles.heroImg}
          contentFit="cover"
        />
        <LinearGradient
          colors={['rgba(16, 16, 53, 0.15)', 'rgba(16, 16, 53, 0.88)']}
          style={styles.heroGrad}
        />
        <View style={styles.heroBody}>
          <StatusBadge
            label={`${formatLocaleNumber(train.maxSpeedKmh, language)} ${t('common.kmh')} • ${serviceBadgeLabel}`}
            color={COLORS.primary}
            backgroundColor={COLORS.surfaceTint}
          />
          <Text style={styles.heroRoute}>
            {originDisplay} → {destDisplay}
          </Text>
          <Text style={styles.heroMeta}>
            {formatLocaleTime(train.origin.departureTime, language)} –{' '}
            {formatLocaleTime(train.destination.arrivalTime, language)} •{' '}
            {formatDurationMinutes(train.durationMinutes, t, language)} •{' '}
            {formatLocaleNumber(train.distanceKm, language)} {t('common.km')}
          </Text>
        </View>
      </View>

      {/* Class Selection */}
      <View style={styles.section}>
        <SectionHeader title={t('trainDetails.selectClass')} />
        {CLASS_KEYS.map((clsKey) => {
          const info = train.classes[clsKey];
          const active = selectedClass === clsKey;
          return (
            <Pressable
              key={clsKey}
              onPress={() => {
                void Haptics.selectionAsync();
                setSelectedClass(clsKey);
              }}
              accessibilityRole="button"
              accessibilityState={{ selected: active }}
              style={[styles.classCard, active && styles.classCardActive]}
            >
              <View style={styles.classTop}>
                <View style={styles.classTitleCol}>
                  <View style={styles.classTitleRow}>
                    <Text style={[styles.classTitle, active && styles.classTitleActive]}>
                      {t(`trainDetails.classes.${clsKey}.title`)}
                    </Text>
                    {active ? <AppIcon name="check-circle" size={18} color={COLORS.primary} /> : null}
                  </View>
                  <Text style={styles.classLayout}>
                    {t(`trainDetails.classes.${clsKey}.layout`)}
                  </Text>
                </View>
                <View style={styles.rightAlign}>
                  <Text style={[styles.classPrice, active && styles.classTitleActive]}>
                    {formatCurrencyInr(info.fareInr, language)}
                  </Text>
                  <Text style={styles.classSeats}>
                    {t('trainDetails.seatsLeft', {
                      count: formatLocaleNumber(info.availableSeats, language),
                    })}
                  </Text>
                </View>
              </View>
              <Text style={styles.classPerks}>
                {t(`trainDetails.classes.${clsKey}.perks`)}
              </Text>
            </Pressable>
          );
        })}
      </View>

      {/* Stop-by-stop Timetable */}
      <AppCard>
        <SectionHeader title={t('trainDetails.timetableTitle')} />
        <View style={styles.timeline}>
          {train.stops.map((stop, idx) => {
            const isFirst = idx === 0;
            const isLast = idx === train.stops.length - 1;
            const stopDisplay = getStationLocalizedName(t, stop.code, stop.name);
            return (
              <View key={stop.code} style={styles.stopRow}>
                <View style={styles.railCol}>
                  <View
                    style={[
                      styles.stopDot,
                      (isFirst || isLast) && styles.stopDotTerminal,
                    ]}
                  />
                  {!isLast ? <View style={styles.railLine} /> : null}
                </View>
                <View style={styles.stopInfo}>
                  <View style={styles.stopHeader}>
                    <Text style={styles.stopName}>
                      {stopDisplay} ({stop.code})
                    </Text>
                    <Text style={styles.stopTime}>
                      {isFirst
                        ? `${t('common.dep')} ${formatLocaleTime(stop.departureTime ?? '', language)}`
                        : isLast
                        ? `${t('common.arr')} ${formatLocaleTime(stop.arrivalTime ?? '', language)}`
                        : `${formatLocaleTime(stop.arrivalTime ?? '', language)} – ${formatLocaleTime(
                            stop.departureTime ?? '',
                            language
                          )}`}
                    </Text>
                  </View>
                  <Text style={styles.stopSub}>
                    {t('common.platform')} {formatLocaleNumber(stop.platform, language)}
                    {stop.haltMinutes > 0
                      ? ` • ${t('trainDetails.haltMin', {
                          count: formatLocaleNumber(stop.haltMinutes, language),
                        })}`
                      : ` • ${t('trainDetails.terminus')}`}
                  </Text>
                </View>
              </View>
            );
          })}
        </View>
      </AppCard>

      <Text style={styles.disclaimer}>{t('searchResults.disclaimer')}</Text>

      <AppButton
        title={t('trainDetails.selectSeatsBtn', {
          class: t(`trainDetails.classes.${selectedClass}.title`),
        })}
        onPress={() =>
          navigation.navigate('CoachSeatSelection', {
            train,
            passengers,
            initialClass: selectedClass,
          })
        }
        icon={<AppIcon name="grid" size={18} color={COLORS.white} />}
      />
    </ScreenContainer>
  );
};

const styles = StyleSheet.create({
  heroBanner: {
    height: 192,
    borderRadius: RADII.lg,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: COLORS.border,
    justifyContent: 'flex-end',
    ...SHADOWS.card,
  },
  heroImg: {
    ...StyleSheet.absoluteFill,
  },
  heroGrad: {
    ...StyleSheet.absoluteFill,
  },
  heroBody: {
    padding: SPACING.lg,
    gap: 6,
  },
  heroRoute: {
    ...TYPOGRAPHY.sectionHeading,
    color: COLORS.white,
  },
  heroMeta: {
    ...TYPOGRAPHY.caption,
    color: '#E5E7EF',
  },
  section: {
    gap: SPACING.sm,
  },
  classCard: {
    backgroundColor: COLORS.background,
    borderRadius: RADII.lg,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: SPACING.lg,
    gap: SPACING.xs,
    ...SHADOWS.card,
  },
  classCardActive: {
    borderColor: COLORS.primary,
    borderWidth: 1.5,
    backgroundColor: COLORS.surfaceTint,
  },
  classTop: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
  },
  classTitleCol: {
    flex: 1,
    paddingRight: SPACING.sm,
    gap: 2,
  },
  classTitleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACING.sm,
  },
  classTitle: {
    ...TYPOGRAPHY.cardTitle,
    color: COLORS.textPrimary,
  },
  classTitleActive: {
    color: COLORS.primary,
  },
  classLayout: {
    ...TYPOGRAPHY.captionMedium,
    color: COLORS.primary,
  },
  rightAlign: {
    alignItems: 'flex-end',
  },
  classPrice: {
    ...TYPOGRAPHY.sectionHeading,
    color: COLORS.textPrimary,
  },
  classSeats: {
    ...TYPOGRAPHY.caption,
    color: COLORS.textSecondary,
  },
  classPerks: {
    ...TYPOGRAPHY.caption,
    color: COLORS.textSecondary,
    marginTop: SPACING.xs,
  },
  timeline: {
    marginTop: SPACING.md,
  },
  stopRow: {
    flexDirection: 'row',
    gap: SPACING.md,
    minHeight: 54,
  },
  railCol: {
    alignItems: 'center',
    width: 16,
  },
  stopDot: {
    width: 10,
    height: 10,
    borderRadius: 5,
    backgroundColor: COLORS.controlBorder,
    marginTop: 5,
  },
  stopDotTerminal: {
    width: 12,
    height: 12,
    borderRadius: 6,
    backgroundColor: COLORS.primary,
  },
  railLine: {
    flex: 1,
    width: 2,
    backgroundColor: COLORS.border,
    marginVertical: 2,
  },
  stopInfo: {
    flex: 1,
    paddingBottom: SPACING.md,
  },
  stopHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    gap: SPACING.sm,
  },
  stopName: {
    ...TYPOGRAPHY.bodyMedium,
    color: COLORS.textPrimary,
    flex: 1,
  },
  stopTime: {
    ...TYPOGRAPHY.label,
    color: COLORS.primary,
    fontFamily: FONT_FAMILIES.bodySemiBold,
  },
  stopSub: {
    ...TYPOGRAPHY.caption,
    color: COLORS.textSecondary,
    marginTop: 2,
  },
  disclaimer: {
    ...TYPOGRAPHY.caption,
    color: COLORS.textSecondary,
    textAlign: 'center',
  },
});
