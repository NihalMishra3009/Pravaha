import { NextFunction, Request, Response } from 'express';
import jwt from 'jsonwebtoken';
import { env } from '../config/env';
import { verifyAndResolveClerkToken } from './clerkVerifier';

export interface AuthPayload {
  userId: string;
  role: 'PASSENGER' | 'OPERATIONS_ADMIN';
  isGuest: boolean;
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthPayload;
    }
  }
}

export function signAuthToken(payload: AuthPayload): string {
  return jwt.sign(payload, env.jwtSecret, { algorithm: 'HS256', expiresIn: '7d' });
}

export function verifyAuthToken(token: string): AuthPayload {
  return jwt.verify(token, env.jwtSecret, { algorithms: ['HS256'] }) as AuthPayload;
}

function readJwtHeaderAlg(token: string): string | null {
  try {
    const decoded = jwt.decode(token, { complete: true });
    if (decoded && typeof decoded === 'object' && 'header' in decoded) {
      const alg = (decoded.header as { alg?: unknown }).alg;
      return typeof alg === 'string' ? alg.toUpperCase() : null;
    }
    return null;
  } catch {
    return null;
  }
}

const CLERK_ALLOWED_ALGS = new Set(['RS256', 'RS384', 'RS512']);

/**
 * Dual-mode bearer token verifier:
 * - HS256 tokens -> PRAVAHA Guest / Web Operations Admin / Legacy JWTs (strict HS256).
 * - Asymmetric Clerk session JWTs (RS256/RS384/RS512) -> verified via Clerk SDK & mapped to DB UUID.
 */
export async function verifyRequestAuthToken(token: string): Promise<AuthPayload> {
  const alg = readJwtHeaderAlg(token);
  if (!alg || alg === 'NONE') {
    throw new Error('Invalid JWT header');
  }

  if (alg === 'HS256') {
    return verifyAuthToken(token);
  }

  if (CLERK_ALLOWED_ALGS.has(alg)) {
    return verifyAndResolveClerkToken(token);
  }

  throw new Error('Unsupported JWT signing algorithm');
}

export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Authentication required' });
    return;
  }
  const token = header.slice(7).trim();
  void verifyRequestAuthToken(token)
    .then((user) => {
      req.user = user;
      next();
    })
    .catch((err) => {
      console.warn(
        '[AuthDiag]',
        JSON.stringify({
          stage: 'require_auth_rejected',
          path: req.path,
          reason: err instanceof Error ? err.message.slice(0, 120) : 'Invalid or expired token',
        })
      );
      res.status(401).json({ error: 'Invalid or expired authentication token' });
    });
}

export function optionalAuth(req: Request, _res: Response, next: NextFunction): void {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    next();
    return;
  }
  const token = header.slice(7).trim();
  void verifyRequestAuthToken(token)
    .then((user) => {
      req.user = user;
      next();
    })
    .catch(() => {
      // ignore invalid optional token
      next();
    });
}

export function requireOperations(req: Request, res: Response, next: NextFunction): void {
  if (!req.user) {
    res.status(401).json({ error: 'Authentication required' });
    return;
  }
  if (req.user.role !== 'OPERATIONS_ADMIN') {
    res.status(403).json({
      error: 'Operations Control Center access requires OPERATIONS_ADMIN privileges',
    });
    return;
  }
  next();
}
