import { Image } from 'expo-image';
import React from 'react';
import { StyleSheet, Text, View, ViewStyle } from 'react-native';
import { COLORS, FONT_FAMILIES, SPACING } from '../theme/tokens';

interface PravahaLogoProps {
  /** Target symbol height in logical units (DESIGN.md recommends 28-40 in mobile headers) */
  symbolHeight?: number;
  showWordmark?: boolean;
  wordmarkSize?: number;
  style?: ViewStyle;
}

// Approved PRAVAHA logo natural aspect ratio (~1191 x 654 from pravaha-logo.jpg)
const LOGO_ASPECT_RATIO = 1.82;

/**
 * Approved PRAVAHA brand mark + optional uppercase deep-indigo wordmark.
 * Renders the original unmodified logo artwork on a clean white/neutral surface
 * while preserving >= 1/4 symbol height clear space.
 */
export const PravahaLogo: React.FC<PravahaLogoProps> = ({
  symbolHeight = 32,
  showWordmark = true,
  wordmarkSize,
  style,
}) => {
  const symbolWidth = Math.round(symbolHeight * LOGO_ASPECT_RATIO);
  const clearSpace = Math.round(symbolHeight * 0.25);
  const resolvedWordmarkSize = wordmarkSize ?? Math.round(symbolHeight * 0.62);

  return (
    <View
      style={[styles.container, { padding: clearSpace, gap: SPACING.sm }, style]}
      accessibilityLabel="PRAVAHA"
      accessibilityRole="image"
    >
      <Image
        source={require('../../assets/brand/pravaha-logo.jpg')}
        style={{ width: symbolWidth, height: symbolHeight }}
        contentFit="contain"
      />
      {showWordmark ? (
        <Text
          style={[
            styles.wordmark,
            {
              fontSize: resolvedWordmarkSize,
              lineHeight: Math.round(resolvedWordmarkSize * 1.15),
            },
          ]}
          allowFontScaling={false}
        >
          PRAVAHA
        </Text>
      ) : null}
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: 'transparent',
  },
  wordmark: {
    fontFamily: FONT_FAMILIES.headingExtraBold,
    color: COLORS.primary,
    letterSpacing: 0.8,
  },
});
