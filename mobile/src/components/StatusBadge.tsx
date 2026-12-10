import React from 'react';
import { StyleSheet, Text, View, ViewStyle } from 'react-native';
import { COLORS, RADII, SPACING, TYPOGRAPHY } from '../theme/tokens';

interface StatusBadgeProps {
  label: string;
  color?: string;
  backgroundColor?: string;
  pulse?: boolean;
  style?: ViewStyle;
}

export const StatusBadge: React.FC<StatusBadgeProps> = ({
  label,
  color = COLORS.primary,
  backgroundColor = COLORS.surfaceTint,
  pulse = false,
  style,
}) => {
  return (
    <View
      style={[
        styles.badge,
        { backgroundColor, borderColor: `${color}33` },
        style,
      ]}
      accessibilityRole="text"
      accessibilityLabel={label}
    >
      {pulse ? <View style={[styles.dot, { backgroundColor: color }]} /> : null}
      <Text style={[styles.text, { color }]} numberOfLines={1}>
        {label}
      </Text>
    </View>
  );
};

const styles = StyleSheet.create({
  badge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    paddingHorizontal: SPACING.sm + 2,
    paddingVertical: 5,
    borderRadius: RADII.pill,
    borderWidth: 1,
    alignSelf: 'flex-start',
  },
  dot: {
    width: 6,
    height: 6,
    borderRadius: 3,
  },
  text: {
    ...TYPOGRAPHY.captionMedium,
    fontWeight: '600',
  },
});
