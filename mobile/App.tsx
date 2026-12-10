import './src/i18n';
import * as SplashScreen from 'expo-splash-screen';
import { StatusBar } from 'expo-status-bar';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { LaunchSplashOverlay } from './src/components/LaunchSplashOverlay';
import { AppProvider } from './src/context/AppContext';
import { ClerkAuthRoot } from './src/context/ClerkBridge';
import { AppNavigator } from './src/navigation/AppNavigator';
import { usePravahaFonts } from './src/theme/fonts';
import { COLORS } from './src/theme/tokens';

void SplashScreen.preventAutoHideAsync().catch(() => {});

export default function App() {
  const fontsSettled = usePravahaFonts();
  const [navigationReady, setNavigationReady] = useState(false);
  const splashHiddenRef = useRef(false);

  const hideNativeSplashOnce = useCallback(() => {
    if (splashHiddenRef.current) return;
    splashHiddenRef.current = true;
    void SplashScreen.hideAsync().catch(() => {});
  }, []);

  useEffect(() => {
    if (fontsSettled && navigationReady) {
      hideNativeSplashOnce();
    }
  }, [fontsSettled, navigationReady, hideNativeSplashOnce]);

  useEffect(() => {
    const fallbackTimer = setTimeout(() => {
      hideNativeSplashOnce();
    }, 1500);
    return () => clearTimeout(fallbackTimer);
  }, [hideNativeSplashOnce]);

  return (
    <GestureHandlerRootView style={{ flex: 1, backgroundColor: COLORS.background }}>
      <SafeAreaProvider>
        <ClerkAuthRoot>
          <AppProvider>
            <StatusBar style="dark" />
            <AppNavigator onReady={() => setNavigationReady(true)} />
            <LaunchSplashOverlay />
          </AppProvider>
        </ClerkAuthRoot>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}
