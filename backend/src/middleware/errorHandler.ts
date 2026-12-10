import { NextFunction, Request, Response } from 'express';
import { ZodError } from 'zod';
import { env } from '../config/env';
import { JourneyTransitionError } from '../modules/journey-lifecycle';

function isZodError(err: unknown): err is ZodError {
  return (
    err instanceof ZodError ||
    (Boolean(err) &&
      typeof err === 'object' &&
      (err as { name?: string }).name === 'ZodError' &&
      Array.isArray((err as { issues?: unknown[] }).issues))
  );
}

export function errorHandler(
  err: Error,
  _req: Request,
  res: Response,
  _next: NextFunction
): void {
  if (isZodError(err)) {
    res.status(400).json({
      error: 'Validation failed',
      details: err.issues.map((e) => ({
        path: e.path.join('.'),
        message: e.message,
      })),
    });
    return;
  }

  if (err instanceof JourneyTransitionError) {
    res.status(err.statusCode).json({ error: err.message });
    return;
  }

  const pgCode = (err as { code?: string }).code;
  if (pgCode === '23505') {
    res.status(409).json({
      error: 'Resource conflict detected on concurrent update',
      code: 'CONFLICT',
    });
    return;
  }

  const status = (err as { statusCode?: number }).statusCode || 500;
  if (status >= 500) {
    console.error('[API Error]', err);
  }
  const safeMessage =
    status >= 500 && env.nodeEnv === 'production'
      ? 'Internal server error'
      : err.message || 'Internal server error';
  res.status(status).json({
    error: safeMessage,
    ...(pgCode && status < 500 ? { code: pgCode } : {}),
  });
}
