import { BottomTabNavigationProp } from '@react-navigation/bottom-tabs';
import { CompositeNavigationProp, useNavigation } from '@react-navigation/native';
import { NativeStackNavigationProp } from '@react-navigation/native-stack';
import * as Haptics from 'expo-haptics';
import React, { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Alert, Pressable, StyleSheet, Switch, Text, View } from 'react-native';
import { AppButton } from '../components/AppButton';
import { AppCard } from '../components/AppCard';
import { AppIcon } from '../components/AppIcon';
import { BrandGradientBar } from '../components/BrandGradientBar';
import { PravahaLogo } from '../components/PravahaLogo';
import { ScreenContainer } from '../components/ScreenContainer';
import { StatusBadge } from '../components/StatusBadge';
import { useApp } from '../context/AppContext';
import { LANGUAGE_META } from '../i18n';
import { formatLocaleNumber } from '../i18n/localeFormat';
import { MainTabParamList, RootStackParamList } from '../navigation/types';
import {
  openSystemAppSettings,
  openSystemNotificationSettings,
} from '../services/devicePermissions';
import { COLORS, FONT_FAMILIES, RADII, SPACING, TYPOGRAPHY } from '../theme/tokens';
import { AccessibilityPrefs, NotificationPrefs } from '../types/models';

type ProfileNav = CompositeNavigationProp<
  BottomTabNavigationProp<MainTabParamList, 'ProfileTab'>,
  NativeStackNavigationProp<RootStackParamList>
>;

export const ProfileSettingsScreen: React.FC = () => {
  const { t } = useTranslation();
  const navigation = useNavigation<ProfileNav>();
  const {
    user,
    language,
    setLanguage,
    updatePreferences,
    signOut,
    unreadCount,
    notificationPermission,
    locationPermission,
    pushDeviceSynced,
    pushServerStatus,
    requestDeviceNotificationPermission,
    requestDeviceLocationPermission,
  } = useApp();
  const [saving, setSaving] = useState(false);

  const toggleNotif = async (key: keyof NotificationPrefs, val: boolean) => {
    setSaving(true);
    try {
      await updatePreferences({ notificationPrefs: { [key]: val } });
    } catch (e) {
      Alert.alert(t('profile.saveFailed'), (e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const toggleAccess = async (key: keyof AccessibilityPrefs, val: boolean) => {
    setSaving(true);
    try {
      await updatePreferences({ accessibilityPrefs: { [key]: val } });
    } catch (e) {
      Alert.alert(t('profile.saveFailed'), (e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const identityName =
    user?.isGuest || !user?.fullName ? t('common.passenger') : user.fullName;
  const contactDetails = [user?.email, user?.phone].filter(Boolean).join(' • ');
  const identitySub =
    contactDetails ||
    (user?.isGuest ? t('profile.guestSession') : t('profile.mahsrPassenger'));

  return (
    <ScreenContainer
      title={t('profile.title')}
      subtitle={t('profile.subtitle')}
      rightAction={<PravahaLogo symbolHeight={26} showWordmark={false} style={{ padding: 0 }} />}
    >
      {/* Profile Identity */}
      <AppCard elevated style={styles.profileCard}>
        <BrandGradientBar height={4} style={styles.cardTopAccent} />
        <View style={styles.profileRow}>
          <View style={styles.avatar}>
            <Text style={styles.avatarText}>
              {identityName.charAt(0).toUpperCase()}
            </Text>
          </View>
          <View style={styles.flex}>
            <Text style={styles.name}>{identityName}</Text>
            <Text style={styles.email}>{identitySub}</Text>
          </View>
          <StatusBadge
            label={user?.isGuest ? t('common.guest') : t('common.verified')}
            color={user?.isGuest ? COLORS.warning : COLORS.success}
            backgroundColor={user?.isGuest ? COLORS.warningBackground : COLORS.successBackground}
          />
        </View>

        <View style={styles.quickLinks}>
          <AppButton
            title={t('profile.myTicketsBtn')}
            variant="secondary"
            compact
            style={styles.flex}
            onPress={() => navigation.navigate('TicketsTab')}
          />
          <AppButton
            title={t('profile.alertsBtn', { count: formatLocaleNumber(unreadCount, language) })}
            variant="ghost"
            compact
            style={styles.flex}
            onPress={() => navigation.navigate('NotificationCentre')}
          />
        </View>
      </AppCard>

      {/* Language Preference */}
      <AppCard>
        <Text style={styles.cardHeading}>{t('profile.languageHeading')}</Text>
        <View style={styles.langRow}>
          {LANGUAGE_META.map((l) => {
            const active = language === l.code;
            return (
              <Pressable
                key={l.code}
                onPress={() => {
                  void Haptics.selectionAsync();
                  void setLanguage(l.code);
                }}
                accessibilityRole="button"
                accessibilityState={{ selected: active }}
                style={[styles.langChip, active && styles.langChipActive]}
              >
                {active ? <AppIcon name="check" size={14} color={COLORS.primary} /> : null}
                <Text style={[styles.langText, active && styles.langTextActive]}>
                  {l.nativeLabel}
                </Text>
              </Pressable>
            );
          })}
        </View>
      </AppCard>

      {/* Notification Preferences */}
      <AppCard>
        <Text style={styles.cardHeading}>{t('profile.notifHeading')}</Text>
        {(
          [
            { key: 'departureReminder', label: t('profile.notifOptions.departureReminder') },
            { key: 'boardingAlerts', label: t('profile.notifOptions.boardingAlerts') },
            { key: 'platformChanges', label: t('profile.notifOptions.platformChanges') },
            { key: 'delayAlerts', label: t('profile.notifOptions.delayAlerts') },
            { key: 'arrivalAlerts', label: t('profile.notifOptions.arrivalAlerts') },
          ] as Array<{ key: keyof NotificationPrefs; label: string }>
        ).map((item, idx, arr) => {
          const val = Boolean(user?.notificationPrefs?.[item.key]);
          return (
            <View
              key={item.key}
              style={[styles.switchRow, idx === arr.length - 1 && styles.rowLast]}
            >
              <Text style={styles.switchLabel}>{item.label}</Text>
              <Switch
                disabled={saving}
                value={val}
                onValueChange={(v) => void toggleNotif(item.key, v)}
                trackColor={{ false: COLORS.border, true: COLORS.surfaceTint }}
                thumbColor={val ? COLORS.primary : COLORS.controlBorder}
              />
            </View>
          );
        })}
      </AppCard>

      {/* Accessibility Preferences */}
      <AppCard>
        <Text style={styles.cardHeading}>{t('profile.accessHeading')}</Text>
        {(
          [
            { key: 'wheelchairAssistance', label: t('profile.accessOptions.wheelchairAssistance') },
            { key: 'stepFreeRouteOnly', label: t('profile.accessOptions.stepFreeRouteOnly') },
            { key: 'visualHighContrast', label: t('profile.accessOptions.visualHighContrast') },
            { key: 'audioGuidance', label: t('profile.accessOptions.audioGuidance') },
          ] as Array<{ key: keyof AccessibilityPrefs; label: string }>
        ).map((item, idx, arr) => {
          const val = Boolean(user?.accessibilityPrefs?.[item.key]);
          return (
            <View
              key={item.key}
              style={[styles.switchRow, idx === arr.length - 1 && styles.rowLast]}
            >
              <Text style={styles.switchLabel}>{item.label}</Text>
              <Switch
                disabled={saving}
                value={val}
                onValueChange={(v) => void toggleAccess(item.key, v)}
                trackColor={{ false: COLORS.border, true: COLORS.surfaceTint }}
                thumbColor={val ? COLORS.primary : COLORS.controlBorder}
              />
            </View>
          );
        })}
      </AppCard>

      {/* Device Permissions */}
      <AppCard>
        <Text style={styles.cardHeading}>Device Permissions</Text>

        <View style={styles.switchRow}>
          <View style={styles.flex}>
            <Text style={styles.switchLabel}>Android Notifications</Text>
            <Text style={styles.email}>
              {notificationPermission.status === 'granted'
                ? pushDeviceSynced
                  ? pushServerStatus?.fcmConfigured === false
                    ? 'OS Allowed · FCM device registered (server FCM credentials pending)'
                    : 'OS Allowed · FCM push active'
                  : 'OS Allowed · Registering device for FCM...'
                : notificationPermission.status === 'denied'
                ? 'Denied in Android settings — enable to receive system tray notifications'
                : 'Not enabled yet'}
            </Text>
          </View>
          <StatusBadge
            label={
              notificationPermission.status === 'granted'
                ? 'ALLOWED'
                : notificationPermission.status === 'denied'
                ? 'DENIED'
                : 'OFF'
            }
            color={notificationPermission.status === 'granted' ? COLORS.success : COLORS.warning}
            backgroundColor={
              notificationPermission.status === 'granted'
                ? COLORS.successBackground
                : COLORS.warningBackground
            }
          />
        </View>
        {notificationPermission.status !== 'granted' ? (
          <View style={{ marginTop: SPACING.sm, marginBottom: SPACING.sm }}>
            <AppButton
              title={
                notificationPermission.canAskAgain
                  ? 'Enable Notifications'
                  : 'Open Notification Settings'
              }
              variant="secondary"
              compact
              onPress={() => {
                if (notificationPermission.canAskAgain) {
                  void requestDeviceNotificationPermission();
                } else {
                  void openSystemNotificationSettings();
                }
              }}
            />
          </View>
        ) : null}

        <View style={[styles.switchRow, styles.rowLast]}>
          <View style={styles.flex}>
            <Text style={styles.switchLabel}>Station Location</Text>
            <Text style={styles.email}>
              {locationPermission.status === 'granted'
                ? 'Foreground location allowed for nearby station hints'
                : locationPermission.status === 'denied'
                ? 'Denied — booking remains available; tap below to allow'
                : 'Optional for nearby station info'}
            </Text>
          </View>
          <StatusBadge
            label={
              locationPermission.status === 'granted'
                ? 'ALLOWED'
                : locationPermission.status === 'denied'
                ? 'DENIED'
                : 'OFF'
            }
            color={locationPermission.status === 'granted' ? COLORS.success : COLORS.textSecondary}
            backgroundColor={
              locationPermission.status === 'granted'
                ? COLORS.successBackground
                : COLORS.surfaceSecondary
            }
          />
        </View>
        {locationPermission.status !== 'granted' ? (
          <View style={{ marginTop: SPACING.sm }}>
            <AppButton
              title={
                locationPermission.canAskAgain ? 'Allow Location' : 'Open Android Settings'
              }
              variant="ghost"
              compact
              onPress={() => {
                if (locationPermission.canAskAgain) {
                  void requestDeviceLocationPermission();
                } else {
                  void openSystemAppSettings();
                }
              }}
            />
          </View>
        ) : null}
        <Text style={[styles.email, { marginTop: SPACING.sm }]}>
          Note: If you Force Stop PRAVAHA in Android settings, background push alerts remain paused until you reopen the app.
        </Text>
      </AppCard>

      {/* Help & About */}
      <AppCard>
        <Pressable
          onPress={() =>
            Alert.alert(t('profile.helpTitle'), t('profile.helpBody'))
          }
          accessibilityRole="button"
          accessibilityLabel={t('profile.helpAssistance')}
          style={({ pressed }) => [styles.menuRow, pressed && styles.menuRowPressed]}
        >
          <View style={styles.menuIconWrap}>
            <AppIcon name="help-circle" size={18} color={COLORS.primary} />
          </View>
          <Text style={styles.menuLabel}>{t('profile.helpAssistance')}</Text>
          <AppIcon name="chevron-right" size={18} color={COLORS.controlBorder} />
        </Pressable>

        <Pressable
          onPress={() =>
            Alert.alert(t('profile.aboutTitle'), t('profile.aboutBody'))
          }
          accessibilityRole="button"
          accessibilityLabel={t('profile.aboutApp')}
          style={({ pressed }) => [styles.menuRow, styles.rowLast, pressed && styles.menuRowPressed]}
        >
          <View style={[styles.menuIconWrap, { backgroundColor: COLORS.infoBackground }]}>
            <AppIcon name="info" size={18} color={COLORS.info} />
          </View>
          <Text style={styles.menuLabel}>{t('profile.aboutApp')}</Text>
          <AppIcon name="chevron-right" size={18} color={COLORS.controlBorder} />
        </Pressable>
      </AppCard>

      <AppButton
        title={t('profile.signOutBtn')}
        variant="danger"
        onPress={() => void signOut()}
        icon={<AppIcon name="log-out" size={18} color={COLORS.error} />}
      />
    </ScreenContainer>
  );
};

const styles = StyleSheet.create({
  flex: { flex: 1 },
  profileCard: {
    overflow: 'hidden',
  },
  cardTopAccent: {
    marginTop: -SPACING.lg,
    marginHorizontal: -SPACING.lg,
    width: undefined,
    marginBottom: SPACING.md,
  },
  profileRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACING.md,
  },
  avatar: {
    width: 52,
    height: 52,
    borderRadius: 26,
    backgroundColor: COLORS.primary,
    alignItems: 'center',
    justifyContent: 'center',
  },
  avatarText: {
    fontFamily: FONT_FAMILIES.headingExtraBold,
    fontSize: 20,
    color: COLORS.white,
  },
  name: {
    ...TYPOGRAPHY.sectionHeading,
    color: COLORS.textPrimary,
  },
  email: {
    ...TYPOGRAPHY.caption,
    color: COLORS.textSecondary,
    marginTop: 2,
  },
  quickLinks: {
    flexDirection: 'row',
    gap: SPACING.sm,
    marginTop: SPACING.lg,
  },
  cardHeading: {
    ...TYPOGRAPHY.sectionHeading,
    color: COLORS.textPrimary,
    marginBottom: SPACING.md,
  },
  langRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: SPACING.sm,
  },
  langChip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    minHeight: 44,
    paddingHorizontal: SPACING.md,
    paddingVertical: SPACING.sm,
    borderRadius: RADII.md,
    backgroundColor: COLORS.surfaceSecondary,
    borderWidth: 1,
    borderColor: COLORS.border,
  },
  langChipActive: {
    borderColor: COLORS.primary,
    borderWidth: 1.5,
    backgroundColor: COLORS.surfaceTint,
  },
  langText: {
    ...TYPOGRAPHY.label,
    color: COLORS.textSecondary,
  },
  langTextActive: {
    color: COLORS.primary,
  },
  switchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: 48,
    paddingVertical: SPACING.sm,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
  },
  rowLast: {
    borderBottomWidth: 0,
    paddingBottom: 0,
  },
  switchLabel: {
    ...TYPOGRAPHY.body,
    color: COLORS.textPrimary,
    fontSize: 15,
    flex: 1,
    paddingRight: SPACING.md,
  },
  menuRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACING.md,
    minHeight: 52,
    paddingVertical: SPACING.sm,
    borderBottomWidth: 1,
    borderBottomColor: COLORS.border,
  },
  menuRowPressed: {
    backgroundColor: COLORS.surfaceSecondary,
  },
  menuIconWrap: {
    width: 36,
    height: 36,
    borderRadius: RADII.sm,
    backgroundColor: COLORS.surfaceTint,
    alignItems: 'center',
    justifyContent: 'center',
  },
  menuLabel: {
    ...TYPOGRAPHY.bodyMedium,
    color: COLORS.textPrimary,
    flex: 1,
  },
});
