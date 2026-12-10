import * as Haptics from 'expo-haptics';
import { Image } from 'expo-image';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  BackHandler,
  KeyboardAvoidingView,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import Animated, { FadeIn, FadeInDown, useReducedMotion } from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AppButton } from '../components/AppButton';
import { AppIcon } from '../components/AppIcon';
import { AppInput } from '../components/AppInput';
import { BrandGradientBar } from '../components/BrandGradientBar';
import { PravahaLogo } from '../components/PravahaLogo';
import { useApp } from '../context/AppContext';
import { LANGUAGE_META } from '../i18n';
import { formatLocaleNumber } from '../i18n/localeFormat';
import { ApiError } from '../services/apiClient';
import { classifyAuthFailure, logAuthStage } from '../services/authDiagnostics';
import { mapClerkErrorMessage } from '../services/clerkConfig';
import { GoogleSignInClientError, requestGoogleIdToken } from '../services/googleAuth';
import {
  COLORS,
  FONT_FAMILIES,
  MOTION,
  RADII,
  SHADOWS,
  SPACING,
  TYPOGRAPHY,
} from '../theme/tokens';

type AuthMode = 'welcome' | 'email-entry' | 'email-otp';
type BusyAction = 'email-otp' | 'google' | 'guest' | null;

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export const SplashOnboardingScreen: React.FC = () => {
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const reducedMotion = useReducedMotion();
  const {
    language,
    setLanguage,
    hydrationError,
    retryHydration,
    clerkEnabled,
    requestClerkEmailOtp,
    verifyClerkEmailOtp,
    signInWithClerkGoogle,
    requestEmailOtp,
    verifyEmailOtp,
    authenticateWithGoogleToken,
    continueAsGuest,
  } = useApp();

  const [mode, setMode] = useState<AuthMode>('welcome');
  const [email, setEmail] = useState('');
  const [fullName, setFullName] = useState('');
  const [otpDigits, setOtpDigits] = useState<string[]>(['', '', '', '', '', '']);
  const [resendSeconds, setResendSeconds] = useState(0);
  const [emailNotConfigured, setEmailNotConfigured] = useState(false);

  const [error, setError] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<BusyAction>(null);

  const otpInputsRef = useRef<Array<React.ComponentRef<typeof TextInput> | null>>([]);
  const submitLockRef = useRef(false);

  const isBusy = busyAction !== null;

  useEffect(() => {
    if (resendSeconds <= 0) return;
    const timer = setInterval(() => {
      setResendSeconds((prev) => (prev > 0 ? prev - 1 : 0));
    }, 1000);
    return () => clearInterval(timer);
  }, [resendSeconds]);

  const handleGoBack = useCallback(() => {
    setError(null);
    setEmailNotConfigured(false);
    if (mode === 'email-otp') {
      setOtpDigits(['', '', '', '', '', '']);
      setMode('email-entry');
      return true;
    }
    if (mode === 'email-entry') {
      setMode('welcome');
      return true;
    }
    return false;
  }, [mode]);

  useEffect(() => {
    if (Platform.OS !== 'android') return;
    const sub = BackHandler.addEventListener('hardwareBackPress', handleGoBack);
    return () => sub.remove();
  }, [handleGoBack]);

  const trimmedEmail = email.trim().toLowerCase();

  const mapBackendOtpError = (err: ApiError): string => {
    switch (err.code) {
      case 'INVALID_EMAIL_ADDRESS':
        return t('auth.errors.invalidEmail');
      case 'OTP_EXPIRED':
        return t('auth.errors.otpExpired');
      case 'OTP_MAX_ATTEMPTS':
        return t('auth.errors.otpMaxAttempts');
      case 'OTP_ALREADY_USED':
      case 'OTP_NOT_FOUND':
        return t('auth.errors.otpAlreadyUsed');
      case 'OTP_RATE_LIMITED':
        return t('auth.errors.otpRateLimited');
      case 'OTP_INVALID': {
        const base = t('auth.errors.firebaseInvalidCode');
        if (typeof err.remainingAttempts === 'number') {
          return `${base} ${t('auth.errors.attemptsLeft', {
            count: formatLocaleNumber(err.remainingAttempts, language),
          })}`;
        }
        return base;
      }
      default:
        return err.message || t('auth.errors.genericAuthFailed');
    }
  };

  const handleGuest = async () => {
    if (submitLockRef.current) return;
    submitLockRef.current = true;
    setError(null);
    setBusyAction('guest');
    try {
      await continueAsGuest(undefined, language);
    } catch (e) {
      setError((e as Error).message || t('auth.errors.genericAuthFailed'));
    } finally {
      submitLockRef.current = false;
      setBusyAction(null);
    }
  };

  const handleGoogleSignIn = async () => {
    if (submitLockRef.current) return;
    submitLockRef.current = true;
    setError(null);
    setBusyAction('google');
    try {
      if (clerkEnabled) {
        const res = await signInWithClerkGoogle();
        if (res.cancelled) {
          setError(t('auth.errors.googleCancelled'));
          return;
        }
        void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
        return;
      }

      const idToken = await requestGoogleIdToken();
      await authenticateWithGoogleToken(idToken);
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    } catch (e) {
      const diag = classifyAuthFailure(e);
      logAuthStage('auth_failed', clerkEnabled ? 'clerk_google' : 'session', {
        category: diag.category,
        code: diag.code,
      });
      if (clerkEnabled) {
        setError(mapClerkErrorMessage(e, t));
      } else if (e instanceof GoogleSignInClientError) {
        if (e.errorKey === 'googleCancelled') {
          setError(t('auth.errors.googleCancelled'));
        } else {
          setError(t(`auth.errors.${e.errorKey}`));
        }
      } else if (e instanceof ApiError) {
        setError(e.message || t('auth.errors.googleFailed'));
      } else {
        setError((e as Error).message || t('auth.errors.googleFailed'));
      }
    } finally {
      submitLockRef.current = false;
      setBusyAction(null);
    }
  };

  const handleRequestEmailOtp = async () => {
    if (submitLockRef.current) return;
    setError(null);
    setEmailNotConfigured(false);

    if (!EMAIL_REGEX.test(trimmedEmail)) {
      setError(t('auth.errors.invalidEmail'));
      return;
    }
    if (mode === 'email-otp' && resendSeconds > 0) {
      return;
    }

    submitLockRef.current = true;
    setBusyAction('email-otp');
    try {
      if (clerkEnabled) {
        await requestClerkEmailOtp(trimmedEmail);
        setOtpDigits(['', '', '', '', '', '']);
        setResendSeconds(60);
        setMode('email-otp');
        void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
        return;
      }

      const res = await requestEmailOtp(trimmedEmail);
      setOtpDigits(['', '', '', '', '', '']);
      setResendSeconds(res.resendCooldownSeconds || 60);
      setMode('email-otp');
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    } catch (e) {
      const diag = classifyAuthFailure(e);
      logAuthStage('auth_failed', clerkEnabled ? 'clerk_email_otp' : 'session', {
        category: diag.category,
        code: diag.code,
      });
      if (clerkEnabled) {
        setError(mapClerkErrorMessage(e, t));
      } else if (e instanceof ApiError) {
        if (e.code === 'EMAIL_PROVIDER_NOT_CONFIGURED') {
          setEmailNotConfigured(true);
        } else {
          if (e.code === 'OTP_RESEND_COOLDOWN' && e.retryAfterSeconds) {
            setResendSeconds(e.retryAfterSeconds);
          }
          setError(mapBackendOtpError(e));
        }
      } else {
        setError((e as Error).message || t('auth.errors.genericAuthFailed'));
      }
    } finally {
      submitLockRef.current = false;
      setBusyAction(null);
    }
  };

  const handleOtpChange = (index: number, value: string) => {
    const onlyDigits = value.replace(/\D/g, '');
    if (onlyDigits.length > 1) {
      const chars = onlyDigits.slice(0, 6).split('');
      const next = ['', '', '', '', '', ''];
      chars.forEach((c, i) => {
        next[i] = c;
      });
      setOtpDigits(next);
      const focusIdx = Math.min(chars.length, 5);
      otpInputsRef.current[focusIdx]?.focus();
      return;
    }

    const next = [...otpDigits];
    next[index] = onlyDigits;
    setOtpDigits(next);
    if (onlyDigits && index < 5) {
      otpInputsRef.current[index + 1]?.focus();
    }
  };

  const handleOtpKeyPress = (index: number, key: string) => {
    if (key === 'Backspace' && !otpDigits[index] && index > 0) {
      const next = [...otpDigits];
      next[index - 1] = '';
      setOtpDigits(next);
      otpInputsRef.current[index - 1]?.focus();
    }
  };

  const handleVerifyEmailOtp = async () => {
    if (submitLockRef.current) return;
    setError(null);
    const code = otpDigits.join('');
    if (!/^\d{6}$/.test(code)) {
      setError(t('auth.errors.invalidOtp'));
      return;
    }

    const cleanedName = fullName.trim();
    if (cleanedName.length > 0 && cleanedName.length < 2) {
      setError(t('auth.errors.shortName'));
      return;
    }

    submitLockRef.current = true;
    setBusyAction('email-otp');
    try {
      if (clerkEnabled) {
        await verifyClerkEmailOtp({
          code,
          fullName: cleanedName.length >= 2 ? cleanedName : undefined,
        });
        void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
        return;
      }

      await verifyEmailOtp({
        email: trimmedEmail,
        otp: code,
        fullName: cleanedName.length >= 2 ? cleanedName : undefined,
      });
      void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
    } catch (e) {
      const diag = classifyAuthFailure(e);
      logAuthStage('auth_failed', clerkEnabled ? 'clerk_email_otp' : 'session', {
        category: diag.category,
        code: diag.code,
      });
      if (clerkEnabled) {
        setError(mapClerkErrorMessage(e, t));
      } else if (e instanceof ApiError) {
        setError(mapBackendOtpError(e));
      } else {
        setError((e as Error).message || t('auth.errors.genericAuthFailed'));
      }
    } finally {
      submitLockRef.current = false;
      setBusyAction(null);
    }
  };

  const renderLanguageSelector = () => (
    <View style={styles.langSection}>
      <Text style={styles.langLabel}>{t('welcome.preferredLanguage')}</Text>
      <View style={styles.langRow}>
        {LANGUAGE_META.map((item) => {
          const active = language === item.code;
          return (
            <Pressable
              key={item.code}
              onPress={() => {
                void Haptics.selectionAsync();
                void setLanguage(item.code);
              }}
              accessibilityRole="button"
              accessibilityState={{ selected: active }}
              accessibilityLabel={`${item.nativeLabel} (${item.englishLabel})`}
              style={({ pressed }) => [
                styles.langChip,
                active && styles.langChipActive,
                pressed && !active && styles.langChipPressed,
              ]}
            >
              <Text
                style={[styles.langNative, active && styles.langTextActive]}
                numberOfLines={1}
                adjustsFontSizeToFit
                minimumFontScale={0.85}
              >
                {item.nativeLabel}
              </Text>
              <Text
                style={[styles.langSub, active && styles.langSubActive]}
                numberOfLines={1}
                adjustsFontSizeToFit
                minimumFontScale={0.85}
              >
                {item.englishLabel}
              </Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );

  const renderErrorBox = (msg: string) => (
    <View style={styles.errorBox}>
      <AppIcon name="alert-circle" size={16} color={COLORS.error} />
      <Text style={styles.errorText}>{msg}</Text>
    </View>
  );

  return (
    <View style={styles.root}>
      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
      >
        <ScrollView
          style={styles.flex}
          contentContainerStyle={[
            styles.scrollContent,
            {
              paddingTop: Math.max(insets.top, SPACING.sm) + SPACING.xs,
              paddingBottom: Math.max(insets.bottom, SPACING.md) + SPACING.md,
            },
          ]}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
        >
          {/* Top Brand Bar */}
          <Animated.View
            entering={reducedMotion ? undefined : FadeIn.duration(MOTION.standard)}
            style={styles.topHeader}
          >
            {mode !== 'welcome' ? (
              <Pressable
                onPress={() => void handleGoBack()}
                style={({ pressed }) => [styles.backPill, pressed && styles.backPillPressed]}
                accessibilityRole="button"
                accessibilityLabel={t('common.goBack')}
              >
                <AppIcon name="chevron-left" size={18} color={COLORS.textPrimary} />
                <Text style={styles.backPillText}>{t('common.back')}</Text>
              </Pressable>
            ) : (
              <PravahaLogo symbolHeight={30} showWordmark style={{ padding: 0 }} />
            )}

            <View style={styles.corridorPill}>
              <View style={styles.corridorDot} />
              <Text style={styles.corridorPillText} numberOfLines={1} allowFontScaling={false}>
                {formatLocaleNumber(508, language)} KM
              </Text>
            </View>
          </Animated.View>

          {mode === 'welcome' ? (
            <Animated.View
              entering={reducedMotion ? undefined : FadeInDown.duration(MOTION.standard)}
              style={styles.welcomeBody}
            >
              {/* Selective 2.5D Isometric Railway Illustration */}
              <View style={styles.illustrationStage}>
                <Image
                  source={require('../../assets/brand/pravaha-isometric-hero.png')}
                  style={styles.heroIllustration}
                  contentFit="contain"
                  transition={reducedMotion ? 0 : 200}
                />
              </View>

              <View style={styles.brandBlock}>
                <Text style={styles.corridorCaption}>{t('welcome.corridorBadge')}</Text>
                <Text style={styles.heroTitle}>{t('welcome.subtitle')}</Text>
                <Text style={styles.heroDesc}>{t('welcome.supportingText')}</Text>
              </View>

              {renderLanguageSelector()}

              <View style={styles.actionsWrap}>
                <AppButton
                  title={t('welcome.continueEmail')}
                  loading={busyAction === 'email-otp'}
                  disabled={isBusy}
                  onPress={() => {
                    setError(null);
                    setEmailNotConfigured(false);
                    setMode('email-entry');
                  }}
                  icon={<AppIcon name="mail" size={18} color={COLORS.white} />}
                />

                <AppButton
                  title={t('welcome.continueGoogle')}
                  variant="secondary"
                  loading={busyAction === 'google'}
                  disabled={isBusy}
                  onPress={() => void handleGoogleSignIn()}
                  icon={<AppIcon name="google" size={18} />}
                />

                <AppButton
                  title={t('welcome.continueGuest')}
                  variant="ghost"
                  loading={busyAction === 'guest'}
                  disabled={isBusy}
                  onPress={() => void handleGuest()}
                  icon={<AppIcon name="compass" size={18} color={COLORS.primary} />}
                />

                {error ? renderErrorBox(error) : null}
                {!error && hydrationError ? (
                  <View style={styles.noticeBox}>
                    <View style={styles.noticeHeader}>
                      <AppIcon name="alert-circle" size={16} color={COLORS.warning} />
                      <Text style={styles.noticeTitle}>{hydrationError}</Text>
                    </View>
                    <AppButton
                      title={t('common.retry')}
                      variant="text"
                      compact
                      onPress={() => void retryHydration()}
                    />
                  </View>
                ) : null}
              </View>

              <Text style={styles.disclaimer}>{t('welcome.disclaimer')}</Text>
            </Animated.View>
          ) : (
            <View style={styles.authFormContainer}>
              {mode === 'email-entry' ? (
                <Animated.View
                  entering={reducedMotion ? undefined : FadeInDown.duration(MOTION.standard)}
                  style={styles.authSheet}
                >
                  <BrandGradientBar height={4} style={styles.sheetTopAccent} />
                  <Text style={styles.sheetTitle}>{t('auth.emailOtpTitle')}</Text>
                  <Text style={styles.sheetSubtitle}>{t('auth.emailOtpSubtitle')}</Text>

                  <AppInput
                    label={t('auth.emailLabel')}
                    placeholder={t('auth.emailPlaceholder')}
                    keyboardType="email-address"
                    autoCapitalize="none"
                    autoComplete="email"
                    textContentType="emailAddress"
                    autoFocus
                    value={email}
                    onChangeText={(txt) => {
                      setError(null);
                      setEmailNotConfigured(false);
                      setEmail(txt);
                    }}
                  />

                  {emailNotConfigured ? (
                    <View style={styles.noticeBox}>
                      <View style={styles.noticeHeader}>
                        <AppIcon name="alert-circle" size={18} color={COLORS.warning} />
                        <Text style={styles.noticeTitle}>{t('auth.emailNotConfiguredTitle')}</Text>
                      </View>
                      <Text style={styles.noticeBody}>{t('auth.emailNotConfiguredBody')}</Text>
                    </View>
                  ) : null}

                  {error ? renderErrorBox(error) : null}

                  <AppButton
                    title={t('auth.continueBtn')}
                    onPress={() => void handleRequestEmailOtp()}
                    loading={busyAction === 'email-otp'}
                    disabled={isBusy}
                    icon={<AppIcon name="mail" size={18} color={COLORS.white} />}
                  />

                  <View style={styles.secondaryLinksRow}>
                    <AppButton
                      title={t('welcome.continueGoogle')}
                      variant="text"
                      compact
                      disabled={isBusy}
                      onPress={() => void handleGoogleSignIn()}
                    />
                    <AppButton
                      title={t('welcome.continueGuest')}
                      variant="text"
                      compact
                      disabled={isBusy}
                      onPress={() => void handleGuest()}
                    />
                  </View>
                </Animated.View>
              ) : (
                <Animated.View
                  entering={reducedMotion ? undefined : FadeInDown.duration(MOTION.standard)}
                  style={styles.authSheet}
                >
                  <BrandGradientBar height={4} style={styles.sheetTopAccent} />
                  <Text style={styles.sheetTitle}>{t('auth.emailOtpVerifyTitle')}</Text>
                  <Text style={styles.sheetSubtitle}>
                    {t('auth.otpEmailSubtitle', { email: trimmedEmail })}
                  </Text>

                  <Text style={styles.fieldLabel}>{t('auth.otpLabel')}</Text>
                  <View style={styles.otpRow}>
                    {otpDigits.map((digit, idx) => (
                      <TextInput
                        key={idx}
                        ref={(el) => {
                          otpInputsRef.current[idx] = el;
                        }}
                        value={digit}
                        onChangeText={(val) => handleOtpChange(idx, val)}
                        onKeyPress={({ nativeEvent }) => handleOtpKeyPress(idx, nativeEvent.key)}
                        keyboardType="number-pad"
                        maxLength={6}
                        textContentType="oneTimeCode"
                        autoComplete="one-time-code"
                        style={[styles.otpBox, digit ? styles.otpBoxFilled : null]}
                        selectTextOnFocus
                        accessibilityLabel={`${t('auth.otpLabel')} ${idx + 1}`}
                      />
                    ))}
                  </View>

                  <AppInput
                    label={t('auth.nameOptionalLabel')}
                    placeholder={t('auth.nameOptionalPlaceholder')}
                    value={fullName}
                    onChangeText={(txt) => {
                      setError(null);
                      setFullName(txt);
                    }}
                  />

                  {error ? renderErrorBox(error) : null}

                  <AppButton
                    title={t('auth.otpVerifyBtn')}
                    onPress={() => void handleVerifyEmailOtp()}
                    loading={busyAction === 'email-otp'}
                    disabled={isBusy}
                    icon={<AppIcon name="shield-check" size={18} color={COLORS.white} />}
                  />

                  <View style={styles.secondaryLinksRow}>
                    {resendSeconds > 0 ? (
                      <Text style={styles.countdownText}>
                        {t('auth.otpResendIn', {
                          seconds: formatLocaleNumber(resendSeconds, language),
                        })}
                      </Text>
                    ) : (
                      <AppButton
                        title={t('auth.otpResendBtn')}
                        variant="text"
                        compact
                        disabled={isBusy}
                        onPress={() => void handleRequestEmailOtp()}
                      />
                    )}

                    <AppButton
                      title={t('auth.changeEmail')}
                      variant="text"
                      compact
                      disabled={isBusy}
                      onPress={() => {
                        setError(null);
                        setOtpDigits(['', '', '', '', '', '']);
                        setMode('email-entry');
                      }}
                    />
                  </View>
                </Animated.View>
              )}
            </View>
          )}
        </ScrollView>
      </KeyboardAvoidingView>
    </View>
  );
};

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: COLORS.background,
  },
  flex: {
    flex: 1,
  },
  scrollContent: {
    flexGrow: 1,
    paddingHorizontal: SPACING.lg,
  },
  topHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    minHeight: 42,
  },
  corridorPill: {
    flexDirection: 'row',
    alignItems: 'center',
    flexShrink: 0,
    gap: 6,
    backgroundColor: COLORS.surfaceTint,
    borderWidth: 1,
    borderColor: '#D6CCF9',
    borderRadius: RADII.pill,
    paddingHorizontal: SPACING.md,
    paddingVertical: 5,
  },
  corridorDot: {
    width: 6,
    height: 6,
    borderRadius: 3,
    backgroundColor: COLORS.primary,
  },
  corridorPillText: {
    fontFamily: FONT_FAMILIES.bodyBold,
    fontSize: 12,
    lineHeight: 16,
    letterSpacing: 0.2,
    color: COLORS.primary,
  },
  backPill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: COLORS.surfaceSecondary,
    borderWidth: 1,
    borderColor: COLORS.border,
    borderRadius: RADII.pill,
    paddingHorizontal: SPACING.md,
    minHeight: 40,
  },
  backPillPressed: {
    backgroundColor: COLORS.surfaceTint,
    borderColor: COLORS.primary,
  },
  backPillText: {
    ...TYPOGRAPHY.label,
    color: COLORS.textPrimary,
  },
  welcomeBody: {
    flex: 1,
    justifyContent: 'space-between',
    gap: SPACING.md,
    paddingTop: SPACING.sm,
  },
  illustrationStage: {
    backgroundColor: COLORS.surfaceSecondary,
    borderRadius: RADII.lg,
    borderWidth: 1,
    borderColor: COLORS.border,
    padding: SPACING.sm,
    alignItems: 'center',
    justifyContent: 'center',
  },
  heroIllustration: {
    width: '100%',
    height: 156,
  },
  brandBlock: {
    gap: 3,
  },
  corridorCaption: {
    fontFamily: FONT_FAMILIES.bodyBold,
    fontSize: 12,
    lineHeight: 16,
    letterSpacing: 0.4,
    color: COLORS.primary,
  },
  heroTitle: {
    ...TYPOGRAPHY.pageHeading,
    color: COLORS.textPrimary,
  },
  heroDesc: {
    ...TYPOGRAPHY.body,
    color: COLORS.textSecondary,
    marginTop: 1,
  },
  langSection: {
    gap: SPACING.xs + 2,
  },
  langLabel: {
    ...TYPOGRAPHY.label,
    color: COLORS.textPrimary,
  },
  langRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: SPACING.sm,
  },
  langChip: {
    flexBasis: '47%',
    flexGrow: 1,
    backgroundColor: COLORS.surfaceSecondary,
    borderRadius: RADII.md,
    borderWidth: 1,
    borderColor: COLORS.border,
    paddingVertical: SPACING.xs + 2,
    paddingHorizontal: SPACING.md,
    alignItems: 'center',
    justifyContent: 'center',
    minHeight: 48,
    gap: 1,
  },
  langChipActive: {
    borderColor: COLORS.primary,
    borderWidth: 1.5,
    backgroundColor: COLORS.surfaceTint,
  },
  langChipPressed: {
    backgroundColor: COLORS.background,
  },
  langNative: {
    fontFamily: FONT_FAMILIES.bodySemiBold,
    fontSize: 13,
    color: COLORS.textPrimary,
  },
  langTextActive: {
    color: COLORS.primary,
  },
  langSub: {
    fontFamily: FONT_FAMILIES.bodyRegular,
    fontSize: 11,
    color: COLORS.textSecondary,
  },
  langSubActive: {
    color: COLORS.primary,
  },
  actionsWrap: {
    gap: SPACING.sm + 2,
  },
  disclaimer: {
    ...TYPOGRAPHY.caption,
    color: COLORS.textSecondary,
    textAlign: 'center',
    paddingHorizontal: SPACING.sm,
  },
  authFormContainer: {
    flex: 1,
    justifyContent: 'center',
    paddingVertical: SPACING.lg,
  },
  authSheet: {
    backgroundColor: COLORS.background,
    borderRadius: RADII.lg,
    borderWidth: 1,
    borderColor: COLORS.border,
    paddingHorizontal: SPACING.lg,
    paddingTop: SPACING.lg,
    paddingBottom: SPACING.lg,
    gap: SPACING.md,
    overflow: 'hidden',
    ...SHADOWS.elevated,
  },
  sheetTopAccent: {
    marginTop: -SPACING.lg,
    marginHorizontal: -SPACING.lg,
    width: undefined,
    marginBottom: 2,
  },
  sheetTitle: {
    ...TYPOGRAPHY.pageHeading,
    color: COLORS.textPrimary,
  },
  sheetSubtitle: {
    ...TYPOGRAPHY.body,
    color: COLORS.textSecondary,
  },
  fieldLabel: {
    ...TYPOGRAPHY.label,
    color: COLORS.textPrimary,
  },
  otpRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    gap: SPACING.sm,
  },
  otpBox: {
    flex: 1,
    height: 52,
    borderRadius: RADII.md,
    backgroundColor: COLORS.background,
    borderWidth: 1,
    borderColor: COLORS.controlBorder,
    fontFamily: FONT_FAMILIES.headingBold,
    color: COLORS.textPrimary,
    fontSize: 21,
    textAlign: 'center',
  },
  otpBoxFilled: {
    borderColor: COLORS.primary,
    borderWidth: 2,
    backgroundColor: COLORS.surfaceTint,
    color: COLORS.primary,
  },
  noticeBox: {
    backgroundColor: COLORS.warningBackground,
    borderRadius: RADII.md,
    borderWidth: 1,
    borderColor: '#FDE68A',
    padding: SPACING.md,
    gap: 4,
  },
  noticeHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  noticeTitle: {
    ...TYPOGRAPHY.label,
    color: COLORS.warning,
    flex: 1,
  },
  noticeBody: {
    ...TYPOGRAPHY.caption,
    color: COLORS.warning,
  },
  secondaryLinksRow: {
    alignItems: 'center',
    gap: SPACING.xs,
  },
  countdownText: {
    ...TYPOGRAPHY.caption,
    color: COLORS.textSecondary,
    paddingVertical: SPACING.xs,
  },
  errorBox: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: SPACING.sm,
    backgroundColor: COLORS.errorBackground,
    borderRadius: RADII.sm,
    padding: SPACING.md,
  },
  errorText: {
    flex: 1,
    ...TYPOGRAPHY.caption,
    color: COLORS.error,
  },
});
