import type { TFunction } from 'i18next';
import { LanguageCode } from '../types/models';
import { LOCALE_BY_LANGUAGE } from './index';

const DEVANAGARI_DIGITS = ['०', '१', '२', '३', '४', '५', '६', '७', '८', '९'];
const GUJARATI_DIGITS = ['૦', '૧', '૨', '૩', '૪', '૫', '૬', '૭', '૮', '૯'];

/**
 * Converts ASCII digits (0-9) into the numeral script required by the active language:
 * - Hindi / Marathi -> Devanagari (०१२३४५६७८९)
 * - Gujarati -> Gujarati (૦૧૨૩૪૫૬૭૮૯)
 * - English -> Western Arabic (0123456789)
 */
export function localizeDigits(input: string | number, lang: LanguageCode): string {
  const str = String(input);
  if (lang === 'en') return str;
  const table = lang === 'gu' ? GUJARATI_DIGITS : DEVANAGARI_DIGITS;
  return str.replace(/\d/g, (d) => table[Number(d)] ?? d);
}

/**
 * Formats numbers using Intl.NumberFormat with the active locale (`hi-IN-u-nu-deva`,
 * `gu-IN-u-nu-gujr`, `mr-IN-u-nu-deva`, `en-IN`), guaranteeing native script digits
 * even if a device's ICU build omits `-u-nu-*` extensions.
 */
export function formatLocaleNumber(
  value: number | string,
  lang: LanguageCode,
  options?: Intl.NumberFormatOptions
): string {
  const numeric = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(numeric)) {
    return localizeDigits(String(value), lang);
  }
  const locale = LOCALE_BY_LANGUAGE[lang] ?? 'en-IN';
  try {
    const formatted = new Intl.NumberFormat(locale, options).format(numeric);
    return localizeDigits(formatted, lang);
  } catch {
    return localizeDigits(String(numeric), lang);
  }
}

/**
 * Formats INR currency amounts using Intl.NumberFormat and the active numeral script.
 */
export function formatLocaleCurrencyInr(amount: number, lang: LanguageCode): string {
  const locale = LOCALE_BY_LANGUAGE[lang] ?? 'en-IN';
  const hasFraction = !Number.isInteger(amount);
  try {
    const formatted = new Intl.NumberFormat(locale, {
      style: 'currency',
      currency: 'INR',
      minimumFractionDigits: hasFraction ? 2 : 0,
      maximumFractionDigits: hasFraction ? 2 : 0,
    }).format(amount);
    return localizeDigits(formatted, lang);
  } catch {
    return `₹${formatLocaleNumber(amount, lang)}`;
  }
}

/**
 * Formats durations (e.g. `2h 05m` / `२घं ०५मि`) in the active language and numeral script.
 */
export function formatLocaleDuration(
  totalMinutes: number,
  lang: LanguageCode,
  t?: TFunction
): string {
  const hrs = Math.floor(totalMinutes / 60);
  const mins = Math.round(totalMinutes % 60);
  const hUnit = t ? t('common.hrShort') : 'h';
  const mUnit = t ? t('common.minShort') : 'm';
  if (hrs <= 0) {
    return `${formatLocaleNumber(mins, lang)}${mUnit}`;
  }
  const minsText = formatLocaleNumber(mins, lang, { minimumIntegerDigits: 2 });
  return `${formatLocaleNumber(hrs, lang)}${hUnit} ${minsText}${mUnit}`;
}

/**
 * Formats a YYYY-MM-DD date string or Date instance using the active locale and numeral script.
 */
export function formatLocaleDate(
  dateInput: string | Date,
  lang: LanguageCode,
  options?: Intl.DateTimeFormatOptions
): string {
  let dateObj: Date;
  if (dateInput instanceof Date) {
    dateObj = dateInput;
  } else {
    const ymd = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateInput.trim());
    if (ymd) {
      dateObj = new Date(Number(ymd[1]), Number(ymd[2]) - 1, Number(ymd[3]));
    } else {
      dateObj = new Date(dateInput);
    }
  }
  if (Number.isNaN(dateObj.getTime())) {
    return localizeDigits(String(dateInput), lang);
  }
  const locale = LOCALE_BY_LANGUAGE[lang] ?? 'en-IN';
  try {
    const formatted = dateObj.toLocaleDateString(
      locale,
      options ?? { day: 'numeric', month: 'short', year: 'numeric' }
    );
    return localizeDigits(formatted, lang);
  } catch {
    return localizeDigits(String(dateInput), lang);
  }
}

/**
 * Formats either an ISO timestamp / Date or a schedule `"HH:mm"` string in the active locale.
 */
export function formatLocaleTime(timeOrIso: string | Date, lang: LanguageCode): string {
  if (typeof timeOrIso === 'string') {
    const hm = /^(\d{1,2}):(\d{2})$/.exec(timeOrIso.trim());
    if (hm) {
      const h = formatLocaleNumber(Number(hm[1]), lang, { minimumIntegerDigits: 2 });
      const m = formatLocaleNumber(Number(hm[2]), lang, { minimumIntegerDigits: 2 });
      return `${h}:${m}`;
    }
  }
  const dateObj = timeOrIso instanceof Date ? timeOrIso : new Date(timeOrIso);
  if (Number.isNaN(dateObj.getTime())) {
    return localizeDigits(String(timeOrIso), lang);
  }
  const locale = LOCALE_BY_LANGUAGE[lang] ?? 'en-IN';
  try {
    const formatted = dateObj.toLocaleTimeString(locale, {
      hour: '2-digit',
      minute: '2-digit',
    });
    return localizeDigits(formatted, lang);
  } catch {
    return localizeDigits(dateObj.toTimeString().slice(0, 5), lang);
  }
}
