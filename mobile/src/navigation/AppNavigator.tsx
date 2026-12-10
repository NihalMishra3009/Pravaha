import { createBottomTabNavigator } from '@react-navigation/bottom-tabs';
import {
  DefaultTheme,
  NavigationContainer,
  useNavigation,
  useNavigationContainerRef,
} from '@react-navigation/native';
import { createNativeStackNavigator, NativeStackNavigationProp } from '@react-navigation/native-stack';
import * as Haptics from 'expo-haptics';
import React, { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AppIcon, AppIconName } from '../components/AppIcon';
import { InAppAlertBanner } from '../components/InAppAlertBanner';
import { useApp } from '../context/AppContext';
import { BookingConfirmationScreen } from '../screens/BookingConfirmationScreen';
import { CoachSeatSelectionScreen } from '../screens/CoachSeatSelectionScreen';
import { HomePlannerScreen } from '../screens/HomePlannerScreen';
import { LiveJourneyScreen } from '../screens/LiveJourneyScreen';
import { MyTicketsScreen } from '../screens/MyTicketsScreen';
import { NotificationCentreScreen } from '../screens/NotificationCentreScreen';
import { PlatformBoardingScreen } from '../screens/PlatformBoardingScreen';
import { ProfileSettingsScreen } from '../screens/ProfileSettingsScreen';
import { QrTicketScreen } from '../screens/QrTicketScreen';
import { SplashOnboardingScreen } from '../screens/SplashOnboardingScreen';
import { StationNavigationScreen } from '../screens/StationNavigationScreen';
import { TrainDetailsScreen } from '../screens/TrainDetailsScreen';
import { TrainSearchResultsScreen } from '../screens/TrainSearchResultsScreen';
import { COLORS, FONT_FAMILIES, RADII } from '../theme/tokens';
import { logAuthStage } from '../services/authDiagnostics';
import { resolvePushTapDestination } from '../services/notificationDeepLink';
import { MainTabParamList, RootStackParamList } from './types';

const Stack = createNativeStackNavigator<RootStackParamList>();
const Tab = createBottomTabNavigator<MainTabParamList>();

const PravahaLightTheme = {
  ...DefaultTheme,
  colors: {
    ...DefaultTheme.colors,
    background: COLORS.background,
    card: COLORS.background,
    text: COLORS.textPrimary,
    border: COLORS.border,
    primary: COLORS.primary,
  },
};

const MainTabsNavigator: React.FC = () => {
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const bottomPad = Math.max(insets.bottom, 10);

  return (
    <Tab.Navigator
      screenOptions={({ route }) => ({
        headerShown: false,
        tabBarStyle: {
          backgroundColor: COLORS.background,
          borderTopColor: COLORS.border,
          borderTopWidth: 1,
          height: 62 + bottomPad,
          paddingBottom: bottomPad,
          paddingTop: 8,
          elevation: 8,
          shadowColor: '#101035',
          shadowOffset: { width: 0, height: -2 },
          shadowOpacity: 0.05,
          shadowRadius: 8,
        },
        tabBarActiveTintColor: COLORS.primary,
        tabBarInactiveTintColor: COLORS.textSecondary,
        tabBarLabelStyle: {
          fontFamily: FONT_FAMILIES.bodySemiBold,
          fontSize: 11,
          marginTop: 2,
        },
        tabBarIconStyle: {
          width: 56,
          height: 32,
          marginBottom: 2,
        },
        tabBarIcon: ({ color, size, focused }) => {
          let iconName: AppIconName = 'compass';
          if (route.name === 'HomeTab') iconName = 'compass';
          if (route.name === 'TicketsTab') iconName = 'ticket';
          if (route.name === 'StationTab') iconName = 'map';
          if (route.name === 'JourneyTab') iconName = 'zap';
          if (route.name === 'ProfileTab') iconName = 'user';
          return (
            <View style={[styles.tabIconPill, focused && styles.tabIconPillActive]}>
              <AppIcon name={iconName} size={Math.min(size, 20)} color={color} />
            </View>
          );
        },
      })}
    >
      <Tab.Screen name="HomeTab" component={HomePlannerScreen} options={{ title: t('tabs.plan') }} />
      <Tab.Screen name="TicketsTab" component={MyTicketsScreen} options={{ title: t('tabs.tickets') }} />
      <Tab.Screen name="StationTab" component={StationNavigationScreen} options={{ title: t('tabs.station') }} />
      <Tab.Screen name="JourneyTab" component={LiveJourneyScreen} options={{ title: t('tabs.live') }} />
      <Tab.Screen name="ProfileTab" component={ProfileSettingsScreen} options={{ title: t('tabs.profile') }} />
    </Tab.Navigator>
  );
};

const BannerOverlay: React.FC<{
  navigationRef: ReturnType<typeof useNavigationContainerRef<RootStackParamList>>;
}> = ({ navigationRef }) => {
  const navigation = useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  return (
    <InAppAlertBanner
      onPress={() => {
        if (!navigationRef.isReady()) return;
        const current = navigationRef.getCurrentRoute()?.name;
        if (current !== 'NotificationCentre') {
          navigation.navigate('NotificationCentre');
        }
      }}
    />
  );
};

export const AppNavigator: React.FC<{ onReady?: () => void }> = ({ onReady }) => {
  const { t } = useTranslation();
  const {
    token,
    user,
    isHydrating,
    justBoardedBookingId,
    clearJustBoarded,
    pendingPushTap,
    clearPendingPushTap,
    bookings,
    stations,
    setSelectedBookingId,
    markNotificationRead,
  } = useApp();
  const navigationRef = useNavigationContainerRef<RootStackParamList>();

  useEffect(() => {
    if (token && user?.id && !isHydrating) {
      logAuthStage('navigation_completed', user.isGuest ? 'guest' : 'session', {
        screen: 'MainTabs',
        isGuest: user.isGuest,
      });
    }
  }, [token, user?.id, user?.isGuest, isHydrating]);

  // Handle native Android push notification taps cleanly once authenticated & navigation ready
  useEffect(() => {
    if (!token || isHydrating || !pendingPushTap || !navigationRef.isReady()) return;

    const tap = pendingPushTap;
    clearPendingPushTap();
    const target = resolvePushTapDestination(tap, { bookings, stations });
    if (target.notificationId) {
      void markNotificationRead(target.notificationId);
    }

    const currentRoute = navigationRef.getCurrentRoute();
    const currentBookingParam =
      currentRoute?.params &&
      typeof currentRoute.params === 'object' &&
      'bookingId' in currentRoute.params
        ? String((currentRoute.params as { bookingId?: unknown }).bookingId ?? '')
        : '';

    switch (target.kind) {
      case 'BOOKING_CONFIRMATION':
        setSelectedBookingId(target.bookingId);
        if (currentRoute?.name !== 'BookingConfirmation' || currentBookingParam !== target.bookingId) {
          navigationRef.navigate('BookingConfirmation', { bookingId: target.bookingId });
        }
        break;
      case 'PLATFORM_BOARDING':
        setSelectedBookingId(target.bookingId);
        if (currentRoute?.name !== 'PlatformBoarding' || currentBookingParam !== target.bookingId) {
          navigationRef.navigate('PlatformBoarding', { bookingId: target.bookingId });
        }
        break;
      case 'QR_TICKET':
        setSelectedBookingId(target.bookingId);
        if (currentRoute?.name !== 'QrTicket' || currentBookingParam !== target.bookingId) {
          navigationRef.navigate('QrTicket', { bookingId: target.bookingId });
        }
        break;
      case 'LIVE_JOURNEY':
        if (target.bookingId) setSelectedBookingId(target.bookingId);
        navigationRef.navigate('MainTabs', { screen: 'JourneyTab' });
        break;
      case 'STATION_NAV':
        navigationRef.navigate('MainTabs', {
          screen: 'StationTab',
          params: target.stationCode ? { stationCode: target.stationCode } : undefined,
        });
        break;
      case 'UNAVAILABLE':
        Alert.alert(t('notifications.title'), t('notifications.destinationUnavailable'));
        if (currentRoute?.name !== 'NotificationCentre') {
          navigationRef.navigate('NotificationCentre');
        }
        break;
      case 'NOTIFICATION_CENTRE':
      default:
        if (currentRoute?.name !== 'NotificationCentre') {
          navigationRef.navigate('NotificationCentre');
        }
        break;
    }
  }, [
    token,
    isHydrating,
    pendingPushTap,
    clearPendingPushTap,
    bookings,
    stations,
    setSelectedBookingId,
    markNotificationRead,
    navigationRef,
    t,
  ]);

  // Automatically activate Live Journey Mode when operator QR scan transitions passenger to ONBOARD
  useEffect(() => {
    if (!token || isHydrating || !justBoardedBookingId) return;
    if (navigationRef.isReady()) {
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      navigationRef.navigate('MainTabs', { screen: 'JourneyTab' });
      clearJustBoarded();
    }
  }, [token, isHydrating, justBoardedBookingId, clearJustBoarded, navigationRef]);

  return (
    <NavigationContainer ref={navigationRef} theme={PravahaLightTheme} onReady={onReady}>
      <View style={{ flex: 1, backgroundColor: COLORS.background }}>
        <Stack.Navigator
          screenOptions={{
            headerShown: false,
            animation: 'slide_from_right',
            contentStyle: { backgroundColor: COLORS.background },
          }}
        >
          {!token || isHydrating ? (
            <Stack.Screen
              name="SplashOnboarding"
              component={SplashOnboardingScreen}
              options={{ animation: 'fade' }}
            />
          ) : (
            <>
              <Stack.Screen name="MainTabs" component={MainTabsNavigator} />
              <Stack.Screen name="TrainSearchResults" component={TrainSearchResultsScreen} />
              <Stack.Screen name="TrainDetails" component={TrainDetailsScreen} />
              <Stack.Screen name="CoachSeatSelection" component={CoachSeatSelectionScreen} />
              <Stack.Screen name="BookingConfirmation" component={BookingConfirmationScreen} />
              <Stack.Screen name="QrTicket" component={QrTicketScreen} />
              <Stack.Screen name="PlatformBoarding" component={PlatformBoardingScreen} />
              <Stack.Screen name="NotificationCentre" component={NotificationCentreScreen} />
            </>
          )}
        </Stack.Navigator>
        {token ? <BannerOverlay navigationRef={navigationRef} /> : null}
      </View>
    </NavigationContainer>
  );
};

const styles = StyleSheet.create({
  tabIconPill: {
    minWidth: 52,
    height: 30,
    paddingHorizontal: 14,
    borderRadius: RADII.pill,
    alignItems: 'center',
    justifyContent: 'center',
  },
  tabIconPillActive: {
    backgroundColor: COLORS.surfaceTint,
  },
});
