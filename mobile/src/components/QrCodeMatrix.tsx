import QRCode from 'qrcode';
import React, { useMemo } from 'react';
import { StyleSheet, View } from 'react-native';
import Svg, { Path, Rect } from 'react-native-svg';
import { COLORS, RADII } from '../theme/tokens';

interface QrCodeMatrixProps {
  value: string;
  size?: number;
}

export const QrCodeMatrix: React.FC<QrCodeMatrixProps> = ({ value, size = 200 }) => {
  const { pathData, count } = useMemo(() => {
    const qr = QRCode.create(value || 'MAHSR-EMPTY', {
      errorCorrectionLevel: 'M',
    });
    const moduleCount = qr.modules.size;
    const cellSize = size / moduleCount;
    const segments: string[] = [];

    for (let r = 0; r < moduleCount; r++) {
      let c = 0;
      while (c < moduleCount) {
        if (!qr.modules.get(r, c)) {
          c++;
          continue;
        }
        const startC = c;
        while (c < moduleCount && qr.modules.get(r, c)) {
          c++;
        }
        const x = (startC * cellSize).toFixed(3);
        const y = (r * cellSize).toFixed(3);
        const w = ((c - startC) * cellSize).toFixed(3);
        const h = (cellSize + 0.04).toFixed(3);
        segments.push(`M${x} ${y}h${w}v${h}h-${w}z`);
      }
    }
    return { pathData: segments.join(''), count: moduleCount };
  }, [value, size]);

  // Enforce >= 4-module white quiet zone around the QR matrix for reliable camera detection
  const quietZone = Math.max(18, Math.ceil((size / count) * 4.5));

  return (
    <View style={[styles.container, { padding: quietZone }]}>
      <Svg width={size} height={size} viewBox={`0 0 ${size} ${size}`}>
        <Rect x={0} y={0} width={size} height={size} fill="#FFFFFF" />
        <Path d={pathData} fill="#101035" />
      </Svg>
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    backgroundColor: COLORS.white,
    borderRadius: RADII.lg,
    borderWidth: 1,
    borderColor: COLORS.border,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
