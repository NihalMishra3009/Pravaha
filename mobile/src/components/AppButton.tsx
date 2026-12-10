import * as Haptics from 'expo-haptics';
import React from 'react';
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  ViewStyle,
} from 'react-native';
import Animated, {
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import { COLORS, MOTION, RADII, SPACING, TYPOGRAPHY } from '../theme/tokens';

interface AppButtonProps {
  title: string;
  onPress: () => void;
  variant?: 'primary' | 'secondary' | 'ghost' | 'danger' | 'text';
  loading?: boolean;
  disabled?: boolean;
  icon?: React.ReactNode;
  style?: ViewStyle;
  compact?: boolean;
  pill?: boolean;
  accessibilityLabel?: string;
}

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);

export const AppButton: React.FC<AppButtonProps> = ({
  title,
  onPress,
  variant = 'primary',
  loading = false,
  disabled = false,
  icon,
  style,
  compact = false,
  pill = false,
  accessibilityLabel,
}) => {
  const reducedMotion = useReducedMotion();
  const scale = useSharedValue(1);
  const pressedOpacity = useSharedValue(1);
  const isDisabled = disabled || loading;

  const animStyle = useAnimatedStyle(() => ({
    transform: [{ scale: reducedMotion ? 1 : scale.value }],
    opacity: isDisabled ? 0.48 : pressedOpacity.value,
  }));

  const handlePressIn = () => {
    if (isDisabled) return;
    pressedOpacity.value = withTiming(0.86, { duration: MOTION.fast });
    if (!reducedMotion) {
      scale.value = withTiming(0.98, { duration: MOTION.fast });
    }
  };

  const handlePressOut = () => {
    pressedOpacity.value = withTiming(1, { duration: MOTION.fast });
    if (!reducedMotion) {
      scale.value = withTiming(1, { duration: MOTION.fast });
    }
  };

  const handlePress = () => {
    if (isDisabled) return;
    void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Light);
    onPress();
  };

  const bgStyle =
    variant === 'primary'
      ? styles.primaryBg
      : variant === 'secondary'
      ? styles.secondaryBg
      : variant === 'danger'
      ? styles.dangerBg
      : variant === 'text'
      ? styles.textBg
      : styles.ghostBg;

  const textStyle =
    variant === 'primary'
      ? styles.primaryText
      : variant === 'danger'
      ? styles.dangerText
      : styles.indigoText;

  return (
    <AnimatedPressable
      onPress={handlePress}
      onPressIn={handlePressIn}
      onPressOut={handlePressOut}
      disabled={isDisabled}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? title}
      accessibilityState={{ disabled: isDisabled, busy: loading }}
      style={[
        styles.base,
        compact ? styles.compact : styles.regular,
        pill ? styles.pill : undefined,
        bgStyle,
        animStyle,
        style,
      ]}
    >
      {loading ? (
        <ActivityIndicator
          size="small"
          color={
            variant === 'primary'
              ? COLORS.white
              : variant === 'danger'
              ? COLORS.error
              : COLORS.primary
          }
        />
      ) : (
        <>
          {icon}
          <Text
            style={[styles.label, compact && styles.labelCompact, textStyle]}
            numberOfLines={1}
            adjustsFontSizeToFit
            minimumFontScale={0.84}
          >
            {title}
          </Text>
        </>
      )}
    </AnimatedPressable>
  );
};

const styles = StyleSheet.create({
  base: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: SPACING.sm,
    borderRadius: RADII.md,
  },
  regular: {
    minHeight: 48,
    paddingHorizontal: SPACING.xl,
    paddingVertical: SPACING.md,
  },
  compact: {
    minHeight: 44,
    paddingHorizontal: SPACING.md,
    paddingVertical: SPACING.sm,
  },
  pill: {
    borderRadius: RADII.pill,
  },
  primaryBg: {
    backgroundColor: COLORS.primary,
  },
  primaryBgPressed: {
    backgroundColor: COLORS.primaryHover,
  },
  secondaryBg: {
    backgroundColor: COLORS.background,
    borderWidth: 1.5,
    borderColor: COLORS.primary,
  },
  secondaryBgPressed: {
    backgroundColor: COLORS.surfaceTint,
    borderWidth: 1.5,
    borderColor: COLORS.primaryHover,
  },
  ghostBg: {
    backgroundColor: COLORS.surfaceSecondary,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  ghostBgPressed: {
    backgroundColor: COLORS.surfaceTint,
    borderWidth: 1,
    borderColor: COLORS.primary,
  },
  textBg: {
    backgroundColor: 'transparent',
    paddingHorizontal: SPACING.sm,
  },
  textBgPressed: {
    backgroundColor: COLORS.surfaceTint,
    paddingHorizontal: SPACING.sm,
  },
  dangerBg: {
    backgroundColor: COLORS.errorBackground,
    borderWidth: 1,
    borderColor: '#FCA5A5',
  },
  dangerBgPressed: {
    backgroundColor: '#FECACA',
    borderWidth: 1,
    borderColor: COLORS.error,
  },
  disabled: {
    opacity: 0.48,
  },
  label: {
    ...TYPOGRAPHY.button,
  },
  labelCompact: {
    fontSize: 14,
  },
  primaryText: {
    color: COLORS.white,
  },
  indigoText: {
    color: COLORS.primary,
  },
  dangerText: {
    color: COLORS.error,
  },
});
