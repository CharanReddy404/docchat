import { SignJWT, jwtVerify } from 'jose';
import type { CookieOptions } from 'express';
import { config, isProd } from '../config.js';

const secret = new TextEncoder().encode(config.JWT_SECRET);
const ALG = 'HS256';
const MAX_AGE_SECONDS = 7 * 24 * 60 * 60; // 7 days

export const SESSION_COOKIE = 'session';

/** Sign a session token for a user. */
export function signSession(userId: string): Promise<string> {
  return new SignJWT({})
    .setProtectedHeader({ alg: ALG })
    .setSubject(userId)
    .setIssuedAt()
    .setExpirationTime(`${MAX_AGE_SECONDS}s`)
    .sign(secret);
}

/** Verify a session token and return the user id, or throw. */
export async function verifySession(token: string): Promise<string> {
  const { payload } = await jwtVerify(token, secret, { algorithms: [ALG] });
  if (!payload.sub) throw new Error('token missing subject');
  return payload.sub;
}

/** Cookie options for the session: httpOnly, Lax, Secure in prod. */
export function sessionCookieOptions(): CookieOptions {
  return {
    httpOnly: true,
    secure: isProd,
    sameSite: 'lax',
    path: '/',
    maxAge: MAX_AGE_SECONDS * 1000,
  };
}
