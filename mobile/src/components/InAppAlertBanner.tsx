import React, { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import Animated, { FadeInUp, FadeOutUp, useReducedMotion } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useApp } from '../context/AppContext';
import { formatLocalizedNotification } from '../i18n/notificationFormatter';
import { COLORS, MOTION, RADII, SHADOWS, SPACING, TYPOGRAPHY } from '../theme/tokens';
import { AppIcon } from './AppIcon';

export const InAppAlertBanner: React.FC<{ onPress?: () => void }> = ({ onPress }) => {
  const { t } = useTranslation();
  const { language, bannerNotification, dismissBanner } = useApp();
  const insets = useSafeAreaInsets();
  const reducedMotion = useReducedMotion();

  useEffect(() => {
    if (!bannerNotification) return;
    const timer = setTimeout(dismissBanner, 4500);
    return () => clearTimeout(timer);
  }, [bannerNotification, dismissBanner]);

  if (!bannerNotification) return null;

  const formatted = formatLocalizedNotification(bannerNotification, t, language);

  return (
    <Animated.View
      entering={reducedMotion ? undefined : FadeInUp.duration(MOTION.standard)}
      exiting={reducedMotion ? undefined : FadeOutUp.duration(MOTION.fast)}
      style={[styles.wrapper, { top: insets.top + SPACING.sm }]}
    >
      <Pressable
        onPress={() => {
          dismissBanner();
          onPress?.();
        }}
        accessibilityRole="button"
        accessibilityLabel={`${formatted.title}. ${formatted.body}`}
        style={({ pressed }) => [styles.banner, pressed && styles.bannerPressed]}
      >
        <View style={styles.iconWrap}>
          <AppIcon name="bell" size={18} color={COLORS.white} />
        </View>
        <View style={styles.body}>
          <Text style={styles.title} numberOfLines={1}>
            {formatted.title}
          </Text>
          <Text style={styles.message} numberOfLines={2}>
            {formatted.body}
          </Text>
        </View>
        <Pressable
          onPress={(e) => {
            e.stopPropagation();
            dismissBanner();
          }}
          hitSlop={12}
          style={styles.closeBtn}
          accessibilityRole="button"
          accessibilityLabel={t('common.close')}
        >
          <AppIcon name="x" size={18} color={COLORS.textSecondary} />
        </Pressable>
      </Pressable>
    </Animated.View>
  );
};

const styles = StyleSheet.create({
  wrapper: {
    position: 'absolute',
    left: SPACING.lg,
    right: SPACING.lg,
    zIndex: 999,
  },
  banner: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACING.md,
    backgroundColor: COLORS.background,
    borderRadius: RADII.lg,
    borderWidth: 1.5,
    borderColor: COLORS.primary,
    padding: SPACING.md,
    ...SHADOWS.elevated,
  },
  bannerPressed: {
    backgroundColor: COLORS.surfaceTint,
  },
  iconWrap: {
    width: 38,
    height: 38,
    borderRadius: 19,
    backgroundColor: COLORS.primary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  body: {
    flex: 1,
    gap: 2,
  },
  title: {
    ...TYPOGRAPHY.label,
    color: COLORS.textPrimary,
  },
  message: {
    ...TYPOGRAPHY.caption,
    color: COLORS.textSecondary,
  },
  closeBtn: {
    width: 32,
    height: 32,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
