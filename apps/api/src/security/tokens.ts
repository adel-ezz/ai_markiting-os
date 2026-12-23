import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

/** 256-bit URL-safe random token. */
export function generateToken(): string {
  return randomBytes(32).toString('base64url');
}

export function sha256(value: string): string {
  return createHash('sha256').update(value).digest('base64url');
}

/**
 * CSRF token bound to the session token (derived, never stored). An attacker without the HttpOnly
 * session cookie cannot compute it.
 */
export function deriveCsrfToken(sessionToken: string): string {
  return sha256(`csrf:v1:${sessionToken}`);
}

export function safeEqual(a: string, b: string): boolean {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}
