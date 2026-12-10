import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import { LanguageCode } from '../types/models';
import { en } from './translations/en';
import { gu } from './translations/gu';
import { hi } from './translations/hi';
import { mr } from './translations/mr';

if (!i18n.isInitialized) {
  void i18n.use(initReactI18next).init({
    resources: {
      en: { translation: en },
      hi: { translation: hi },
      gu: { translation: gu },
      mr: { translation: mr },
    },
    lng: 'en',
    fallbackLng: 'en',
    interpolation: {
      escapeValue: false,
    },
  });
}

export function setI18nLanguage(lang: LanguageCode): void {
  if (i18n.language !== lang) {
    void i18n.changeLanguage(lang);
  }
}

export const LOCALE_BY_LANGUAGE: Record<LanguageCode, string> = {
  en: 'en-IN',
  hi: 'hi-IN-u-nu-deva',
  gu: 'gu-IN-u-nu-gujr',
  mr: 'mr-IN-u-nu-deva',
};

export const LANGUAGE_META: Array<{
  code: LanguageCode;
  nativeLabel: string;
  englishLabel: string;
}> = [
  { code: 'en', nativeLabel: 'English', englishLabel: 'EN' },
  { code: 'hi', nativeLabel: 'हिन्दी', englishLabel: 'Hindi' },
  { code: 'gu', nativeLabel: 'ગુજરાતી', englishLabel: 'Gujarati' },
  { code: 'mr', nativeLabel: 'मराठी', englishLabel: 'Marathi' },
];

export default i18n;
