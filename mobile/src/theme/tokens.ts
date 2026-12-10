import { Platform } from 'react-native';

/**
 * PRAVAHA Shared Visual Design System Tokens
 * Authoritative source: DESIGN.md
 */
export const COLORS = {
  // Brand & Primary
  brandPurple: '#7000F5',
  brandBlue: '#3045EE',
  brandCyan: '#00CFE8',
  primary: '#30229E',
  primaryHover: '#261A83',

  // Typography
  textPrimary: '#101035',
  textSecondary: '#5F647D',
  textMuted: '#5F647D', // Maintain WCAG AA contrast on light surfaces

  // Accents & Selection
  mint: '#50F5BB',
  peach: '#FFC49E',
  surfaceTint: '#EDE9FE',

  // Surfaces & Borders
  background: '#FFFFFF',
  surfaceSecondary: '#F5F5FA',
  border: '#E5E7EF',
  controlBorder: '#85859C',

  // Semantic States (Text/Icon on Soft Background)
  success: '#166534',
  successBackground: '#DCFCE7',
  warning: '#92400E',
  warningBackground: '#FEF3C7',
  error: '#B91C1C',
  errorBackground: '#FEE2E2',
  info: '#1D4ED8',
  infoBackground: '#DBEAFE',

  // Structural & Compatibility Aliases
  white: '#FFFFFF',
  black: '#000000',
  bg: '#FFFFFF',
  bgSecondary: '#F5F5FA',
  card: '#FFFFFF',
  elevated: '#F5F5FA',
  borderSubtle: '#E5E7EF',
  accent: '#30229E',
  accentMuted: '#EDE9FE',
  accentBorder: '#30229E',
  successMuted: '#DCFCE7',
  warningMuted: '#FEF3C7',
  errorMuted: '#FEE2E2',
  infoMuted: '#DBEAFE',
} as const;

export const BRAND_GRADIENT = {
  colors: ['#7000F5', '#3045EE', '#00CFE8'] as const,
  locations: [0, 0.5, 1] as const,
  // Approximates 110deg CSS linear-gradient in Expo LinearGradient coordinates
  start: { x: 0, y: 0.15 },
  end: { x: 1, y: 0.52 },
};

export const SPACING = {
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 24,
  xxl: 32,
  xxxl: 48,
  huge: 64,
} as const;

export const RADII = {
  sm: 8,
  md: 12,
  lg: 16,
  xl: 16,
  pill: 999,
} as const;

export const MOTION = {
  fast: 150,
  standard: 250,
} as const;

export const FONT_FAMILIES = {
  headingSemiBold: Platform.select({
    web: 'Manrope-600, Manrope, system-ui, sans-serif',
    default: 'Manrope-600',
  }),
  headingBold: Platform.select({
    web: 'Manrope-700, Manrope, system-ui, sans-serif',
    default: 'Manrope-700',
  }),
  headingExtraBold: Platform.select({
    web: 'Manrope-800, Manrope, system-ui, sans-serif',
    default: 'Manrope-800',
  }),
  bodyRegular: Platform.select({
    web: 'Inter-400, Inter, system-ui, sans-serif',
    default: 'Inter-400',
  }),
  bodyMedium: Platform.select({
    web: 'Inter-500, Inter, system-ui, sans-serif',
    default: 'Inter-500',
  }),
  bodySemiBold: Platform.select({
    web: 'Inter-600, Inter, system-ui, sans-serif',
    default: 'Inter-600',
  }),
  bodyBold: Platform.select({
    web: 'Inter-700, Inter, system-ui, sans-serif',
    default: 'Inter-700',
  }),
} as const;

export const TYPOGRAPHY = {
  display: {
    fontFamily: FONT_FAMILIES.headingExtraBold,
    fontSize: 34,
    lineHeight: 41,
    letterSpacing: -0.6,
  },
  pageHeading: {
    fontFamily: FONT_FAMILIES.headingBold,
    fontSize: 26,
    lineHeight: 31,
    letterSpacing: -0.4,
  },
  sectionHeading: {
    fontFamily: FONT_FAMILIES.headingBold,
    fontSize: 20,
    lineHeight: 24,
    letterSpacing: -0.2,
  },
  cardTitle: {
    fontFamily: FONT_FAMILIES.headingSemiBold,
    fontSize: 17,
    lineHeight: 22,
    letterSpacing: -0.1,
  },
  // Legacy scale aliases mapped to DESIGN.md typography roles
  hero: {
    fontFamily: FONT_FAMILIES.headingExtraBold,
    fontSize: 32,
    lineHeight: 38,
    letterSpacing: -0.5,
  },
  h1: {
    fontFamily: FONT_FAMILIES.headingBold,
    fontSize: 24,
    lineHeight: 29,
    letterSpacing: -0.3,
  },
  h2: {
    fontFamily: FONT_FAMILIES.headingBold,
    fontSize: 20,
    lineHeight: 24,
    letterSpacing: -0.2,
  },
  h3: {
    fontFamily: FONT_FAMILIES.bodySemiBold,
    fontSize: 16,
    lineHeight: 22,
  },
  body: {
    fontFamily: FONT_FAMILIES.bodyRegular,
    fontSize: 16,
    lineHeight: 24,
  },
  bodyMedium: {
    fontFamily: FONT_FAMILIES.bodyMedium,
    fontSize: 15,
    lineHeight: 22,
  },
  button: {
    fontFamily: FONT_FAMILIES.bodySemiBold,
    fontSize: 15,
    lineHeight: 20,
  },
  label: {
    fontFamily: FONT_FAMILIES.bodySemiBold,
    fontSize: 14,
    lineHeight: 18,
  },
  caption: {
    fontFamily: FONT_FAMILIES.bodyRegular,
    fontSize: 13,
    lineHeight: 18,
  },
  captionMedium: {
    fontFamily: FONT_FAMILIES.bodyMedium,
    fontSize: 12,
    lineHeight: 16,
  },
  micro: {
    fontFamily: FONT_FAMILIES.bodySemiBold,
    fontSize: 12,
    lineHeight: 16,
    letterSpacing: 0.4,
  },
} as const;

export const SHADOWS = {
  card: {
    shadowColor: '#101035',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.05,
    shadowRadius: 8,
    elevation: 2,
  },
  elevated: {
    shadowColor: '#101035',
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.09,
    shadowRadius: 16,
    elevation: 4,
  },
} as const;
