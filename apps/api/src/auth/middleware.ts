import type { NextFunction, Request, Response } from 'express';
import { SESSION_COOKIE, verifySession } from './jwt.js';
import { unauthorized } from '../lib/errors.js';

/**
 * Gate for authenticated routes. Reads the session cookie, verifies it, and
 * puts the user id on req.userId. Any failure is a clean 401 (no detail leaked).
 */
export async function requireAuth(req: Request, _res: Response, next: NextFunction) {
  const token = req.cookies?.[SESSION_COOKIE];
  if (!token) {
    next(unauthorized());
    return;
  }
  try {
    req.userId = await verifySession(token);
    next();
  } catch {
    next(unauthorized('Session expired or invalid'));
  }
}

/** Helper for handlers: the id is guaranteed present after requireAuth. */
export function userId(req: Request): string {
  if (!req.userId) throw unauthorized();
  return req.userId;
}
