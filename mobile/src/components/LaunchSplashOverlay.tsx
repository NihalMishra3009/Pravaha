import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { StyleSheet, Text, View } from 'react-native';
import Animated, {
  Easing,
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useApp } from '../context/AppContext';
import { COLORS, MOTION, RADII, SPACING, TYPOGRAPHY } from '../theme/tokens';
import { BrandGradientBar } from './BrandGradientBar';
import { PravahaLogo } from './PravahaLogo';

/**
 * Clean light-surface PRAVAHA launch transition shown strictly while
 * hydrating the persisted session, fading smoothly once ready.
 */
export const LaunchSplashOverlay: React.FC = () => {
  const { isHydrating } = useApp();
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const reducedMotion = useReducedMotion();
  const [visible, setVisible] = useState(true);

  const overlayOpacity = useSharedValue(1);

  // Absolute fail-safe so the splash overlay can never permanently block user interaction
  useEffect(() => {
    const hardTimeout = setTimeout(() => {
      setVisible(false);
    }, 4500);
    return () => clearTimeout(hardTimeout);
  }, []);

  useEffect(() => {
    if (isHydrating) return;

    if (reducedMotion) {
      setVisible(false);
      return;
    }

    overlayOpacity.value = withTiming(0, {
      duration: MOTION.standard,
      easing: Easing.out(Easing.cubic),
    });

    const hideTimer = setTimeout(() => {
      setVisible(false);
    }, MOTION.standard + 30);

    return () => clearTimeout(hideTimer);
  }, [isHydrating, overlayOpacity, reducedMotion]);

  const containerStyle = useAnimatedStyle(() => ({
    opacity: overlayOpacity.value,
  }));

  if (!visible) return null;

  return (
    <Animated.View
      pointerEvents={isHydrating ? 'auto' : 'none'}
      style={[
        styles.overlay,
        { paddingTop: insets.top, paddingBottom: Math.max(insets.bottom, SPACING.xl) },
        containerStyle,
      ]}
    >
      <View style={styles.centerBrand}>
        <PravahaLogo symbolHeight={56} showWordmark wordmarkSize={30} />
        <Text style={styles.brandSubtitle}>{t('splash.subtitle')}</Text>
        <View style={styles.gradientTrack}>
          <BrandGradientBar height={4} />
        </View>
      </View>

      <View style={styles.footerBadge}>
        <View style={styles.corridorPill}>
          <View style={styles.corridorDot} />
          <Text style={styles.corridorText}>{t('splash.corridorBadge')}</Text>
        </View>
      </View>
    </Animated.View>
  );
};

const styles = StyleSheet.create({
  overlay: {
    ...StyleSheet.absoluteFill,
    backgroundColor: COLORS.background,
    zIndex: 999,
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: SPACING.xl,
  },
  centerBrand: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    gap: SPACING.md,
  },
  brandSubtitle: {
    ...TYPOGRAPHY.body,
    color: COLORS.textSecondary,
    textAlign: 'center',
  },
  gradientTrack: {
    width: 140,
    marginTop: SPACING.xs,
  },
  footerBadge: {
    paddingBottom: SPACING.md,
  },
  corridorPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACING.sm,
    paddingHorizontal: SPACING.md,
    paddingVertical: SPACING.xs + 2,
    borderRadius: RADII.pill,
    backgroundColor: COLORS.surfaceTint,
    borderWidth: 1,
    borderColor: '#D6CCF9',
  },
  corridorDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: COLORS.primary,
  },
  corridorText: {
    ...TYPOGRAPHY.captionMedium,
    color: COLORS.primary,
    fontWeight: '600',
  },
});
