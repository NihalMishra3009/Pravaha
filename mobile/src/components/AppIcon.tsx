import { Feather } from '@expo/vector-icons';
import React from 'react';
import Svg, { Circle, Path, Rect } from 'react-native-svg';
import { COLORS } from '../theme/tokens';

export type AppIconName =
  | 'compass'
  | 'ticket'
  | 'map'
  | 'zap'
  | 'user'
  | 'bell'
  | 'bell-off'
  | 'chevron-left'
  | 'chevron-right'
  | 'chevron-down'
  | 'arrow-right'
  | 'arrow-up'
  | 'search'
  | 'swap-vertical'
  | 'swap-horizontal'
  | 'plus'
  | 'minus'
  | 'x'
  | 'x-circle'
  | 'check'
  | 'check-circle'
  | 'alert-circle'
  | 'info'
  | 'clock'
  | 'shield-check'
  | 'qr-code'
  | 'train'
  | 'accessibility'
  | 'navigation'
  | 'map-pin'
  | 'lock'
  | 'share'
  | 'refresh'
  | 'log-out'
  | 'help-circle'
  | 'phone'
  | 'mail'
  | 'message-circle'
  | 'git-branch'
  | 'wifi-off'
  | 'gauge'
  | 'car'
  | 'grid'
  | 'log-in'
  | 'google'
  | 'sliders';

interface AppIconProps {
  name: AppIconName;
  size?: number;
  color?: string;
}

const FEATHER_MAP: Partial<Record<AppIconName, keyof typeof Feather.glyphMap>> = {
  compass: 'compass',
  map: 'map',
  zap: 'zap',
  user: 'user',
  bell: 'bell',
  'bell-off': 'bell-off',
  'chevron-left': 'chevron-left',
  'chevron-right': 'chevron-right',
  'chevron-down': 'chevron-down',
  'arrow-right': 'arrow-right',
  'arrow-up': 'arrow-up',
  search: 'search',
  plus: 'plus',
  minus: 'minus',
  x: 'x',
  'x-circle': 'x-circle',
  check: 'check',
  'check-circle': 'check-circle',
  'alert-circle': 'alert-circle',
  info: 'info',
  clock: 'clock',
  navigation: 'navigation',
  'map-pin': 'map-pin',
  lock: 'lock',
  share: 'share-2',
  refresh: 'refresh-cw',
  'log-out': 'log-out',
  'help-circle': 'help-circle',
  phone: 'phone',
  mail: 'mail',
  'message-circle': 'message-circle',
  'git-branch': 'git-branch',
  'wifi-off': 'wifi-off',
  grid: 'grid',
  'log-in': 'log-in',
  sliders: 'sliders',
};

/**
 * Consistent rounded-outline icon component (2px stroke on 24x24 grid, Lucide/Feather aligned).
 */
export const AppIcon: React.FC<AppIconProps> = ({
  name,
  size = 20,
  color = COLORS.textPrimary,
}) => {
  const featherName = FEATHER_MAP[name];
  if (featherName) {
    return <Feather name={featherName} size={size} color={color} />;
  }

  const common = {
    stroke: color,
    strokeWidth: 2,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    fill: 'none',
  };

  switch (name) {
    case 'google':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Path
            d="M21.805 10.023H12v3.955h5.617c-.242 1.3-.977 2.402-2.082 3.14v2.606h3.367c1.973-1.816 3.106-4.492 3.106-7.668 0-.684-.062-1.352-.183-2.033h-.02Z"
            fill="#4285F4"
          />
          <Path
            d="M12 22c2.754 0 5.063-.91 6.75-2.465l-3.367-2.606c-.914.613-2.082.976-3.383.976-2.602 0-4.805-1.758-5.594-4.121H2.93v2.687C4.609 19.805 8.039 22 12 22Z"
            fill="#34A853"
          />
          <Path
            d="M6.406 13.784A5.996 5.996 0 0 1 6.094 12c0-.621.109-1.227.312-1.784V7.529H2.93A9.996 9.996 0 0 0 2 12c0 1.613.387 3.141 1.07 4.471l3.336-2.687Z"
            fill="#FBBC05"
          />
          <Path
            d="M12 6.095c1.496 0 2.84.516 3.898 1.527l2.926-2.926C17.059 3.051 14.75 2 12 2 8.039 2 4.609 4.195 2.93 7.529l3.476 2.687C7.195 7.853 9.398 6.095 12 6.095Z"
            fill="#EA4335"
          />
        </Svg>
      );
    case 'train':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Rect x={4} y={3} width={16} height={16} rx={2} {...common} />
          <Path d="M4 11h16" {...common} />
          <Path d="M12 3v8" {...common} />
          <Path d="m8 19-2 3" {...common} />
          <Path d="m18 22-2-3" {...common} />
          <Circle cx={8} cy={15} r={1} fill={color} />
          <Circle cx={16} cy={15} r={1} fill={color} />
        </Svg>
      );
    case 'ticket':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Path
            d="M2 9a3 3 0 0 1 0 6v2a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2v-2a3 3 0 0 1 0-6V7a2 2 0 0 0-2-2H4a2 2 0 0 0-2 2Z"
            {...common}
          />
          <Path d="M13 5v2M13 17v2M13 11v2" {...common} />
        </Svg>
      );
    case 'qr-code':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Rect x={3} y={3} width={5} height={5} rx={1} {...common} />
          <Rect x={16} y={3} width={5} height={5} rx={1} {...common} />
          <Rect x={3} y={16} width={5} height={5} rx={1} {...common} />
          <Path d="M21 16h-3a2 2 0 0 0-2 2v3" {...common} />
          <Path d="M21 21v.01M12 7v3a2 2 0 0 1-2 2H7M3 12h.01M12 3h.01M12 16v.01M16 12h1M21 12v.01M12 21v-1" {...common} />
        </Svg>
      );
    case 'shield-check':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Path
            d="M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"
            {...common}
          />
          <Path d="m9 12 2 2 4-4" {...common} />
        </Svg>
      );
    case 'accessibility':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Circle cx={16} cy={4} r={1.5} {...common} />
          <Path d="m18 19 1-7-6 1" {...common} />
          <Path d="m5 8 3-3 5.5 3-2.36 3.5" {...common} />
          <Path d="M4.24 14.5a5 5 0 0 0 6.88 6" {...common} />
          <Path d="M13.76 17.5a5 5 0 0 0-6.88-6" {...common} />
        </Svg>
      );
    case 'gauge':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Path d="m12 14 4-4" {...common} />
          <Path d="M3.34 19a10 10 0 1 1 17.32 0" {...common} />
        </Svg>
      );
    case 'car':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Path
            d="M19 17h2c.6 0 1-.4 1-1v-3c0-.9-.7-1.7-1.5-1.9C18.7 10.6 16 10 16 10s-1.3-1.4-2.2-2.3c-.5-.4-1.1-.7-1.8-.7H5c-.6 0-1.1.4-1.4.9l-1.4 2.9A3.7 3.7 0 0 0 2 12v4c0 .6.4 1 1 1h2"
            {...common}
          />
          <Circle cx={7} cy={17} r={2} {...common} />
          <Path d="M9 17h6" {...common} />
          <Circle cx={17} cy={17} r={2} {...common} />
        </Svg>
      );
    case 'swap-vertical':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Path d="m21 16-4 4-4-4" {...common} />
          <Path d="M17 20V4" {...common} />
          <Path d="m3 8 4-4 4 4" {...common} />
          <Path d="M7 4v16" {...common} />
        </Svg>
      );
    case 'swap-horizontal':
      return (
        <Svg width={size} height={size} viewBox="0 0 24 24">
          <Path d="m16 3 4 4-4 4" {...common} />
          <Path d="M20 7H4" {...common} />
          <Path d="m8 21-4-4 4-4" {...common} />
          <Path d="M4 17h16" {...common} />
        </Svg>
      );
    default:
      return <Feather name="circle" size={size} color={color} />;
  }
};
