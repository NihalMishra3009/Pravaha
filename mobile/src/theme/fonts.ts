import { useFonts } from 'expo-font';
import { useEffect } from 'react';

/**
 * Loads bundled Manrope (headings) and Inter (body/UI) static TTF font files.
 * Resolves to true on load OR font-load failure so startup splash never blocks indefinitely.
 */
export function usePravahaFonts(): boolean {
  const [loaded, error] = useFonts({
    'Manrope-600': require('../../assets/fonts/Manrope-600.ttf'),
    'Manrope-700': require('../../assets/fonts/Manrope-700.ttf'),
    'Manrope-800': require('../../assets/fonts/Manrope-800.ttf'),
    'Inter-400': require('../../assets/fonts/Inter-400.ttf'),
    'Inter-500': require('../../assets/fonts/Inter-500.ttf'),
    'Inter-600': require('../../assets/fonts/Inter-600.ttf'),
    'Inter-700': require('../../assets/fonts/Inter-700.ttf'),
  });

  useEffect(() => {
    if (error) {
      console.warn('[PravahaFonts] Failed to load custom fonts, using system fallback.', error);
    }
  }, [error]);

  return loaded || Boolean(error);
}
