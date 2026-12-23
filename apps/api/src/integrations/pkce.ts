import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';

const b64url = (b: Buffer) => b.toString('base64url');

/** RFC 7636 code verifier: 43 chars of base64url from 32 random bytes. */
export function createCodeVerifier(): string {
  return b64url(randomBytes(32));
}

/** RFC 7636 S256 challenge. */
export function codeChallengeS256(verifier: string): string {
  return b64url(createHash('sha256').update(verifier).digest());
}

export function verifyS256(verifier: string, challenge: string): boolean {
  const a = Buffer.from(codeChallengeS256(verifier));
  const b = Buffer.from(challenge);
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * OAuth state: "<companyId>.<256-bit random>". The company id only routes the lookup to the right
 * tenant; authenticity comes from the random part, stored hashed and single-use.
 */
export function createState(companyId: string): string {
  return `${companyId}.${b64url(randomBytes(32))}`;
}

export function hashState(state: string): string {
  return createHash('sha256').update(state).digest('hex');
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function parseState(state: string): { companyId: string } | null {
  const [companyId, nonce, extra] = state.split('.');
  if (extra !== undefined || !companyId || !nonce || !UUID.test(companyId) || nonce.length !== 43)
    return null;
  return { companyId };
}
