import { describe, expect, it } from 'vitest';
import {
  codeChallengeS256,
  createCodeVerifier,
  createState,
  hashState,
  parseState,
  verifyS256,
} from './pkce.js';

describe('PKCE and OAuth state', () => {
  it('derives a deterministic 43-char base64url S256 challenge', () => {
    const v = 'a'.repeat(43);
    expect(codeChallengeS256(v)).toBe(codeChallengeS256(v));
    expect(codeChallengeS256(v)).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(codeChallengeS256(v)).not.toBe(codeChallengeS256('b'.repeat(43)));
  });

  it('creates high-entropy verifiers and verifies them', () => {
    const v = createCodeVerifier();
    expect(v).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(createCodeVerifier()).not.toBe(v);
    expect(verifyS256(v, codeChallengeS256(v))).toBe(true);
    expect(verifyS256(v, codeChallengeS256(createCodeVerifier()))).toBe(false);
    expect(verifyS256(v, 'short')).toBe(false);
  });

  it('binds state to a company and rejects malformed values', () => {
    const id = '0b9f7a8e-6f2c-4d1a-9b3e-2c1d0e9f8a7b';
    const s = createState(id);
    expect(parseState(s)).toEqual({ companyId: id });
    expect(hashState(s)).toMatch(/^[0-9a-f]{64}$/);
    expect(hashState(s)).not.toBe(hashState(createState(id)));
    for (const bad of ['', 'x', `${id}.`, `${id}.abc`, `not-a-uuid.${'a'.repeat(43)}`, `${s}.x`])
      expect(parseState(bad)).toBeNull();
  });
});
