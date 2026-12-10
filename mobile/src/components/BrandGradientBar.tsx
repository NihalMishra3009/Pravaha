import { LinearGradient } from 'expo-linear-gradient';
import React from 'react';
import { StyleSheet, ViewStyle } from 'react-native';
import { BRAND_GRADIENT, RADII } from '../theme/tokens';

interface BrandGradientBarProps {
  height?: number;
  rounded?: boolean;
  style?: ViewStyle;
}

/**
 * Restrained PRAVAHA signature gradient accent bar (#7000F5 -> #3045EE -> #00CFE8).
 * Used selectively for brand moments, never as a generic button/card fill.
 */
export const BrandGradientBar: React.FC<BrandGradientBarProps> = ({
  height = 4,
  rounded = true,
  style,
}) => {
  return (
    <LinearGradient
      colors={[...BRAND_GRADIENT.colors]}
      locations={[...BRAND_GRADIENT.locations]}
      start={BRAND_GRADIENT.start}
      end={BRAND_GRADIENT.end}
      style={[
        styles.bar,
        { height, borderRadius: rounded ? RADII.pill : 0 },
        style,
      ]}
    />
  );
};

const styles = StyleSheet.create({
  bar: {
    width: '100%',
  },
});
