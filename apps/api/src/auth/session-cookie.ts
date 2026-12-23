import type { CookieOptions } from 'express';

/** `__Host-` prefix forces Secure, Path=/ and no Domain (browser-enforced) when cookies are secure. */
export function sessionCookieName(secure: boolean): string {
  return secure ? '__Host-amos_session' : 'amos_session';
}

export function sessionCookieOptions(secure: boolean, expires: Date): CookieOptions {
  return { httpOnly: true, secure, sameSite: 'lax', path: '/', expires };
}
