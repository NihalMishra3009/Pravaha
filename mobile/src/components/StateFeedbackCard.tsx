import { Image } from 'expo-image';
import React from 'react';
import { ActivityIndicator, StyleSheet, Text, View, ViewStyle } from 'react-native';
import { COLORS, RADII, SPACING, TYPOGRAPHY } from '../theme/tokens';
import { AppButton } from './AppButton';
import { AppCard } from './AppCard';
import { AppIcon, AppIconName } from './AppIcon';

interface EmptyStateProps {
  icon?: AppIconName;
  title: string;
  body: string;
  actionLabel?: string;
  onAction?: () => void;
  showIllustration?: boolean;
  style?: ViewStyle;
}

export const EmptyStateCard: React.FC<EmptyStateProps> = ({
  icon = 'train',
  title,
  body,
  actionLabel,
  onAction,
  showIllustration = false,
  style,
}) => {
  return (
    <AppCard style={[styles.centerCard, style]}>
      {showIllustration ? (
        <Image
          source={require('../../assets/brand/pravaha-isometric-hero.png')}
          style={styles.illustration}
          contentFit="contain"
        />
      ) : (
        <View style={styles.iconCircle}>
          <AppIcon name={icon} size={26} color={COLORS.primary} />
        </View>
      )}
      <Text style={styles.title}>{title}</Text>
      <Text style={styles.body}>{body}</Text>
      {actionLabel && onAction ? (
        <AppButton title={actionLabel} onPress={onAction} compact />
      ) : null}
    </AppCard>
  );
};

export const LoadingStateView: React.FC<{ message?: string }> = ({ message }) => (
  <View style={styles.loadingWrap}>
    <ActivityIndicator size="large" color={COLORS.primary} />
    {message ? <Text style={styles.body}>{message}</Text> : null}
  </View>
);

export const ErrorStateCard: React.FC<{
  message: string;
  retryLabel?: string;
  onRetry?: () => void;
}> = ({ message, retryLabel, onRetry }) => (
  <AppCard style={styles.errorCard}>
    <View style={styles.errorIconCircle}>
      <AppIcon name="alert-circle" size={24} color={COLORS.error} />
    </View>
    <Text style={styles.errorText}>{message}</Text>
    {retryLabel && onRetry ? (
      <AppButton title={retryLabel} onPress={onRetry} compact variant="secondary" />
    ) : null}
  </AppCard>
);

export const OfflineBannerCard: React.FC<{
  text: string;
  tone?: 'warning' | 'info';
}> = ({ text, tone = 'warning' }) => {
  const isInfo = tone === 'info';
  return (
    <View style={[styles.banner, isInfo ? styles.bannerInfo : styles.bannerWarning]}>
      <AppIcon
        name={isInfo ? 'info' : 'wifi-off'}
        size={18}
        color={isInfo ? COLORS.info : COLORS.warning}
      />
      <Text style={[styles.bannerText, { color: isInfo ? COLORS.info : COLORS.warning }]}>
        {text}
      </Text>
    </View>
  );
};

const styles = StyleSheet.create({
  centerCard: {
    alignItems: 'center',
    paddingVertical: SPACING.xxl,
    paddingHorizontal: SPACING.xl,
    gap: SPACING.md,
  },
  illustration: {
    width: 220,
    height: 140,
  },
  iconCircle: {
    width: 56,
    height: 56,
    borderRadius: 28,
    backgroundColor: COLORS.surfaceTint,
    alignItems: 'center',
    justifyContent: 'center',
  },
  errorIconCircle: {
    width: 52,
    height: 52,
    borderRadius: 26,
    backgroundColor: COLORS.errorBackground,
    alignItems: 'center',
    justifyContent: 'center',
  },
  title: {
    ...TYPOGRAPHY.sectionHeading,
    color: COLORS.textPrimary,
    textAlign: 'center',
  },
  body: {
    ...TYPOGRAPHY.body,
    color: COLORS.textSecondary,
    textAlign: 'center',
  },
  loadingWrap: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: SPACING.xxxl,
    gap: SPACING.md,
  },
  errorCard: {
    alignItems: 'center',
    paddingVertical: SPACING.xl,
    gap: SPACING.md,
    borderColor: '#FECACA',
    backgroundColor: '#FFFBFB',
  },
  errorText: {
    ...TYPOGRAPHY.body,
    color: COLORS.error,
    textAlign: 'center',
  },
  banner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACING.sm,
    padding: SPACING.md,
    borderRadius: RADII.md,
    borderWidth: 1,
  },
  bannerWarning: {
    backgroundColor: COLORS.warningBackground,
    borderColor: '#FDE68A',
  },
  bannerInfo: {
    backgroundColor: COLORS.infoBackground,
    borderColor: '#BFDBFE',
  },
  bannerText: {
    flex: 1,
    ...TYPOGRAPHY.captionMedium,
    fontSize: 13,
    lineHeight: 18,
  },
});
