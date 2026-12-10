import React from 'react';
import { Pressable, StyleProp, StyleSheet, View, ViewStyle } from 'react-native';
import Animated, {
  useAnimatedStyle,
  useReducedMotion,
  useSharedValue,
  withTiming,
} from 'react-native-reanimated';
import { COLORS, MOTION, RADII, SHADOWS, SPACING } from '../theme/tokens';

interface AppCardProps {
  children: React.ReactNode;
  style?: StyleProp<ViewStyle>;
  elevated?: boolean;
  onPress?: () => void;
  highlighted?: boolean;
  variant?: 'default' | 'secondary' | 'tinted';
  accessibilityLabel?: string;
}

const AnimatedPressable = Animated.createAnimatedComponent(Pressable);

export const AppCard: React.FC<AppCardProps> = ({
  children,
  style,
  elevated = false,
  onPress,
  highlighted = false,
  variant = 'default',
  accessibilityLabel,
}) => {
  const reducedMotion = useReducedMotion();
  const scale = useSharedValue(1);
  const animStyle = useAnimatedStyle(() => ({
    transform: [{ scale: reducedMotion ? 1 : scale.value }],
  }));

  const surfaceStyle =
    variant === 'tinted'
      ? styles.tinted
      : variant === 'secondary'
      ? styles.secondary
      : styles.standard;

  const cardStyles = [
    styles.card,
    surfaceStyle,
    elevated && SHADOWS.elevated,
    highlighted && styles.highlighted,
    style,
  ];

  if (!onPress) {
    return <View style={cardStyles}>{children}</View>;
  }

  return (
    <AnimatedPressable
      onPress={onPress}
      onPressIn={() => {
        if (!reducedMotion) {
          scale.value = withTiming(0.985, { duration: MOTION.fast });
        }
      }}
      onPressOut={() => {
        if (!reducedMotion) {
          scale.value = withTiming(1, { duration: MOTION.fast });
        }
      }}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      style={[cardStyles, animStyle]}
    >
      {children}
    </AnimatedPressable>
  );
};

const styles = StyleSheet.create({
  card: {
    borderRadius: RADII.lg,
    padding: SPACING.lg,
    borderWidth: 1,
    ...SHADOWS.card,
  },
  standard: {
    backgroundColor: COLORS.background,
    borderColor: COLORS.border,
  },
  secondary: {
    backgroundColor: COLORS.surfaceSecondary,
    borderColor: COLORS.border,
  },
  tinted: {
    backgroundColor: COLORS.surfaceTint,
    borderColor: '#D6CCF9',
  },
  highlighted: {
    borderColor: COLORS.primary,
    borderWidth: 1.5,
  },
});
