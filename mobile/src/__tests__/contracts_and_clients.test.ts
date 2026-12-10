import {
  COACH_ORDER,
  computeAllClassFaresInr,
  computeBookingFareBreakdown,
  CORRIDOR_CONSTANTS,
  REALTIME_EVENT_CHANNEL,
} from '@pravaha/contracts';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { describe, it } from 'node:test';
import { isPublicAuthEndpoint, shouldTriggerUnauthorizedLogout } from '../services/authGuard';

const require = createRequire(__filename);

describe('Mobile Passenger App — Contracts, Pricing & Auth Guard Regression', () => {
  it('resolves @pravaha/contracts cleanly and configures Metro symlinks & watchFolders', () => {
    const metroConfig = require(path.resolve(__dirname, '../../metro.config.js')) as {
      watchFolders?: string[];
      resolver?: {
        unstable_enableSymlinks?: boolean;
        extraNodeModules?: Record<string, string>;
      };
    };

    assert.ok(Array.isArray(metroConfig.watchFolders) && metroConfig.watchFolders.length >= 1);
    assert.equal(metroConfig.resolver?.unstable_enableSymlinks, true);
    assert.ok(fs.existsSync(metroConfig.watchFolders[0]));
    assert.ok(metroConfig.resolver?.extraNodeModules?.['@pravaha/contracts']);

    assert.deepEqual([...COACH_ORDER], ['B1', 'E1', 'E2', 'C1', 'C2', 'C3']);
    assert.equal(REALTIME_EVENT_CHANNEL, 'mahsr:event');
  });

  it('computes mobile fare preview and booking breakdown matching backend rules', () => {
    const fares = computeAllClassFaresInr(
      { STANDARD: 1500, EXECUTIVE: 3000, BUSINESS: 5000 },
      0,
      CORRIDOR_CONSTANTS.totalDistanceKm
    );
    assert.equal(fares.STANDARD, 1500);
    assert.equal(fares.EXECUTIVE, 3000);
    assert.equal(fares.BUSINESS, 5000);

    const breakdown = computeBookingFareBreakdown([fares.STANDARD, fares.EXECUTIVE]);
    assert.equal(breakdown.baseFareTotal, 4500);
    assert.equal(breakdown.convenienceFee, CORRIDOR_CONSTANTS.convenienceFeePerPaxInr * 2);
    assert.equal(breakdown.gstInr, Math.round(4500 * CORRIDOR_CONSTANTS.gstRate));
    assert.equal(
      breakdown.totalFareInr,
      breakdown.baseFareTotal + breakdown.convenienceFee + breakdown.gstInr
    );
  });

  it('triggers HTTP 401 auto-logout only for authenticated non-public endpoints', () => {
    assert.equal(isPublicAuthEndpoint('/api/auth/login'), true);
    assert.equal(isPublicAuthEndpoint('/api/auth/otp/verify'), true);
    assert.equal(isPublicAuthEndpoint('/api/auth/email-otp/request'), true);
    assert.equal(isPublicAuthEndpoint('/api/auth/email-otp/verify'), true);
    assert.equal(isPublicAuthEndpoint('/api/auth/google'), true);
    assert.equal(isPublicAuthEndpoint('/api/bookings'), false);

    assert.equal(
      shouldTriggerUnauthorizedLogout({ status: 401, hadToken: true, path: '/api/bookings' }),
      true
    );
    assert.equal(
      shouldTriggerUnauthorizedLogout({ status: 401, hadToken: false, path: '/api/bookings' }),
      false
    );
    assert.equal(
      shouldTriggerUnauthorizedLogout({ status: 401, hadToken: true, path: '/api/auth/login' }),
      false
    );
    assert.equal(
      shouldTriggerUnauthorizedLogout({ status: 403, hadToken: true, path: '/api/bookings' }),
      false
    );
  });
});
