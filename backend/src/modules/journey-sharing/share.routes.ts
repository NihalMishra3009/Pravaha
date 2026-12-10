import { createShareLinkSchema } from '@pravaha/contracts/schemas';
import { NextFunction, Request, Response, Router } from 'express';
import { env } from '../../config/env';
import { requireAuth } from '../../middleware/auth';
import { requireUuidParam } from '../../middleware/validateParams';
import { journeySharingService } from './share.service';

// Lightweight fixed-window IP rate limiter for public tracking endpoint (no external Redis dependency)
const windowHits = new Map<string, { count: number; resetAt: number }>();
const RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_LIMIT_MAX_REQUESTS = 60;

export function resetShareRateLimiterForTests(): void {
  windowHits.clear();
}

function publicShareRateLimit(req: Request, res: Response, next: NextFunction): void {
  const key = req.ip || req.socket.remoteAddress || 'unknown';
  const now = Date.now();
  const cur = windowHits.get(key);

  if (!cur || cur.resetAt <= now) {
    windowHits.set(key, { count: 1, resetAt: now + RATE_LIMIT_WINDOW_MS });
    next();
    return;
  }

  cur.count += 1;
  if (cur.count > RATE_LIMIT_MAX_REQUESTS) {
    const retryAfter = Math.max(1, Math.ceil((cur.resetAt - now) / 1000));
    res.setHeader('Retry-After', String(retryAfter));
    res.status(429).json({
      error: 'Too many tracking requests. Please wait a moment.',
      code: 'RATE_LIMIT_EXCEEDED',
      retryAfterSeconds: retryAfter,
    });
    return;
  }

  next();
}

export const journeySharingRouter = Router();

function resolvePublicWebOrigin(req: Request): {
  origin: string;
  isLocalDevUrl: boolean;
  urlGuidance: string;
} {
  const configuredPublic = env.publicWebUrl;
  const originHeader = req.get('origin');
  const firstCors = Array.isArray(env.corsOrigin) ? (env.corsOrigin[0] ?? '') : env.corsOrigin;
  const corsCandidate = /^https?:\/\/[^*]+$/.test(firstCors) ? firstCors : '';

  const chosen =
    (/^https?:\/\//.test(configuredPublic) && configuredPublic) ||
    (originHeader && /^https?:\/\/[^*]+$/.test(originHeader) ? originHeader : '') ||
    corsCandidate ||
    'http://localhost:5173';

  const clean = chosen.replace(/\/$/, '');
  const isLocalDevUrl =
    /^(https?:\/\/)?(localhost|127\.0\.0\.1|0\.0\.0\.0|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+)(:\d+)?$/i.test(
      clean
    );

  const urlGuidance = isLocalDevUrl
    ? 'Local development URL: reachable on developer machine and on USB-connected phone via `adb reverse tcp:5173 tcp:5173`. Set PUBLIC_WEB_URL for external family access.'
    : 'Publicly accessible tracking deployment URL.';

  return { origin: clean, isLocalDevUrl, urlGuidance };
}

journeySharingRouter.post(
  '/bookings/:bookingId/share-links',
  requireAuth,
  requireUuidParam('bookingId'),
  async (req, res, next) => {
    try {
      const payload = createShareLinkSchema.parse(req.body ?? {});
      const resolved = resolvePublicWebOrigin(req);
      const created = await journeySharingService.createShareLink(
        String(req.params.bookingId),
        req.user!.userId,
        payload,
        resolved.origin
      );
      res.status(201).json({
        ...created,
        isLocalDevUrl: resolved.isLocalDevUrl,
        urlGuidance: resolved.urlGuidance,
      });
    } catch (err) {
      next(err);
    }
  }
);

journeySharingRouter.get(
  '/bookings/:bookingId/share-links',
  requireAuth,
  requireUuidParam('bookingId'),
  async (req, res, next) => {
    try {
      const links = await journeySharingService.listBookingShareLinks(
        String(req.params.bookingId),
        req.user!.userId
      );
      res.json({ shareLinks: links });
    } catch (err) {
      next(err);
    }
  }
);

journeySharingRouter.delete(
  '/share-links/:id',
  requireAuth,
  requireUuidParam('id'),
  async (req, res, next) => {
    try {
      const revoked = await journeySharingService.revokeShareLink(
        String(req.params.id),
        req.user!.userId
      );
      res.json({ shareLink: revoked });
    } catch (err) {
      next(err);
    }
  }
);

// Public, read-only privacy-projected live tracker (zero passenger PII)
journeySharingRouter.get(
  '/share/:token',
  publicShareRateLimit,
  async (req, res, next) => {
    try {
      const sharedJourney = await journeySharingService.getPublicSharedJourney(
        String(req.params.token)
      );
      res.json({ sharedJourney });
    } catch (err) {
      next(err);
    }
  }
);
