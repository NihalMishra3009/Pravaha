import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import i18n, { LOCALE_BY_LANGUAGE } from '../i18n';
import {
  formatLocaleCurrencyInr,
  formatLocaleDate,
  formatLocaleDuration,
  formatLocaleNumber,
  formatLocaleTime,
  localizeDigits,
} from '../i18n/localeFormat';
import { formatLocalizedNotification } from '../i18n/notificationFormatter';
import { en } from '../i18n/translations/en';
import { gu } from '../i18n/translations/gu';
import { hi } from '../i18n/translations/hi';
import { mr } from '../i18n/translations/mr';
import { formatClockIst } from '../services/clockSync';
import { formatDataFreshnessLabel } from '../services/offlineStore';
import type { AppNotification } from '../types/models';

function flattenKeys(obj: Record<string, unknown>, prefix = ''): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (typeof v === 'string') {
      out[key] = v;
    } else if (v && typeof v === 'object') {
      Object.assign(out, flattenKeys(v as Record<string, unknown>, key));
    }
  }
  return out;
}

describe('Phase 2 — Complete Localization & Locale-Aware Numerals', () => {
  it('configures exact BCP-47 numeral extension locales for Hindi, Gujarati, Marathi, and English', () => {
    assert.equal(LOCALE_BY_LANGUAGE.en, 'en-IN');
    assert.equal(LOCALE_BY_LANGUAGE.hi, 'hi-IN-u-nu-deva');
    assert.equal(LOCALE_BY_LANGUAGE.gu, 'gu-IN-u-nu-gujr');
    assert.equal(LOCALE_BY_LANGUAGE.mr, 'mr-IN-u-nu-deva');
  });

  it('formats numbers, currency, durations, dates, and times with Devanagari and Gujarati numerals', () => {
    assert.equal(formatLocaleNumber(12345, 'en'), '12,345');
    assert.equal(formatLocaleNumber(12345, 'hi'), '१२,३४५');
    assert.equal(formatLocaleNumber(12345, 'gu'), '૧૨,૩૪૫');
    assert.equal(formatLocaleNumber(12345, 'mr'), '१२,३४५');

    assert.match(formatLocaleCurrencyInr(2450, 'hi'), /[२].*[४].*[५].*[०]/);
    assert.match(formatLocaleCurrencyInr(2450, 'gu'), /[૨].*[૪].*[૫].*[૦]/);
    assert.match(formatLocaleCurrencyInr(2450, 'mr'), /[२].*[४].*[५].*[०]/);

    assert.equal(formatLocaleDuration(125, 'hi', i18n.getFixedT('hi')), '२घं ०५मि');
    assert.equal(formatLocaleDuration(125, 'gu', i18n.getFixedT('gu')), '૨ક. ૦૫મિ.');
    assert.equal(formatLocaleDuration(125, 'mr', i18n.getFixedT('mr')), '२ता. ०५मि.');

    assert.match(formatLocaleDate('2026-12-09', 'hi'), /[०-९]/);
    assert.match(formatLocaleDate('2026-12-09', 'gu'), /[૦-૯]/);
    assert.match(formatLocaleTime('06:35', 'hi'), /^०६:३५$/);
    assert.match(formatLocaleTime('06:35', 'gu'), /^૦૬:૩૫$/);
    assert.match(formatClockIst(395, 'mr'), /^०६:३५ IST$/);
    assert.equal(localizeDigits('1234567890', 'hi'), '१२३४५६७८९०');
    assert.equal(localizeDigits('1234567890', 'gu'), '૧૨૩૪૫૬૭૮૯૦');
  });

  it('localizes notification templates and freshness banners in hi, gu, mr', () => {
    const sample: AppNotification = {
      id: 'n-1',
      bookingId: 'bk-1',
      trainId: 1,
      eventType: 'PLATFORM_CHANGED',
      priority: 'HIGH',
      title: 'Platform Changed → Platform 3',
      body: 'Train 89101 now departs from Platform 3 (Gate G-BKC-3).',
      metadata: { trainNumber: '89101', newPlatform: 3, newGate: 'G-BKC-3' },
      isRead: false,
      createdAt: '2026-12-09T06:30:00.000Z',
    };

    const hiNotif = formatLocalizedNotification(sample, i18n.getFixedT('hi'), 'hi');
    assert.ok(hiNotif.title.includes('३'));
    assert.ok(hiNotif.body.includes('८९१०१'));

    const guNotif = formatLocalizedNotification(sample, i18n.getFixedT('gu'), 'gu');
    assert.ok(guNotif.title.includes('૩'));
    assert.ok(guNotif.body.includes('૮૯૧૦૧'));

    const freshHi = formatDataFreshnessLabel('2026-12-09T06:30:00.000Z', true, 'hi', i18n.getFixedT('hi'));
    assert.match(freshHi, /[०-९]/);
  });

  it('has complete key parity across en, hi, gu, mr without untranslated prose', () => {
    const fEn = flattenKeys(en as unknown as Record<string, unknown>);
    const allowedIdentical = new Set([
      'common.appName',
      'common.appTitleCase',
      'splash.title',
      'welcome.title',
      'stationNames.MUM',
      'auth.emailPlaceholder',
      'searchResults.subtitle',
      'trainDetails.subtitle',
      'bookingConfirm.classLabel',
      'liveJourney.istLabel',
    ]);

    for (const [langName, dict] of [
      ['hi', hi],
      ['gu', gu],
      ['mr', mr],
    ] as const) {
      const fLang = flattenKeys(dict as unknown as Record<string, unknown>);
      const missing = Object.keys(fEn).filter((k) => !(k in fLang));
      assert.deepEqual(missing, [], `${langName} is missing translation keys`);

      const accidentalEnglish = Object.keys(fEn).filter(
        (k) => !allowedIdentical.has(k) && fLang[k] === fEn[k]
      );
      assert.deepEqual(accidentalEnglish, [], `${langName} has untranslated keys matching English`);
    }
  });
});
