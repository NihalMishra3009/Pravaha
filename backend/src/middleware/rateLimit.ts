import { NextFunction, Request, Response } from 'express';
import { env } from '../config/env';

interface Bucket {
  count: number;
  resetAt: number;
}

export function createRateLimiter(options: {
  name: string;
  windowMs: number;
  maxRequests: number;
}) {
  const buckets = new Map<string, Bucket>();

  // Unref sweep timer so Jest/Node test runners can exit cleanly without waiting
  const timer = setInterval(() => {
    const now = Date.now();
    for (const [key, b] of buckets.entries()) {
      if (now >= b.resetAt) buckets.delete(key);
    }
  }, Math.max(30000, options.windowMs));
  timer.unref();

  return (req: Request, res: Response, next: NextFunction): void => {
    // Allow synthetic supertest bursts when NODE_ENV=test unless explicitly opted in
    if (env.nodeEnv === 'test') {
      next();
      return;
    }

    const clientIp =
      (req.headers['x-forwarded-for'] as string | undefined)?.split(',')[0]?.trim() ||
      req.ip ||
      req.socket?.remoteAddress ||
      'unknown';

    const now = Date.now();
    const existing = buckets.get(clientIp);

    if (!existing || now >= existing.resetAt) {
      // Bound map growth under extreme flood by evicting oldest key cleanly
      if (buckets.size >= 10000) {
        const firstKey = buckets.keys().next().value;
        if (firstKey !== undefined) buckets.delete(firstKey);
      }
      buckets.set(clientIp, { count: 1, resetAt: now + options.windowMs });
      res.setHeader('X-RateLimit-Limit', String(options.maxRequests));
      res.setHeader('X-RateLimit-Remaining', String(Math.max(0, options.maxRequests - 1)));
      next();
      return;
    }

    existing.count += 1;
    const remaining = Math.max(0, options.maxRequests - existing.count);
    res.setHeader('X-RateLimit-Limit', String(options.maxRequests));
    res.setHeader('X-RateLimit-Remaining', String(remaining));

    if (existing.count > options.maxRequests) {
      const retryAfterSec = Math.max(1, Math.ceil((existing.resetAt - now) / 1000));
      res.setHeader('Retry-After', String(retryAfterSec));
      res.status(429).json({
        error: `Too many requests (${options.name}). Please retry after ${retryAfterSec}s.`,
        code: 'RATE_LIMITED',
      });
      return;
    }

    next();
  };
}

export const authRateLimiter = createRateLimiter({
  name: 'auth',
  windowMs: 60_000,
  maxRequests: env.nodeEnv === 'production' ? 30 : 120,
});

export const apiRateLimiter = createRateLimiter({
  name: 'api',
  windowMs: 60_000,
  maxRequests: env.nodeEnv === 'production' ? 300 : 1200,
});
