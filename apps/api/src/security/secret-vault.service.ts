import { Inject, Injectable } from '@nestjs/common';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { ErrorCode } from '@amos/shared';
import { AppException } from '../common/errors/app.exception.js';
import { ENV, type Env } from '../config/env.js';

const IV_LEN = 12;
const TAG_LEN = 16;

export interface SealedSecret {
  keyVersion: number;
  wrappedKey: Buffer;
  ciphertext: Buffer;
}

/** Parses "1:base64,2:base64". Each key must decode to exactly 32 bytes (AES-256). */
export function parseKeyRing(raw: string): Map<number, Buffer> {
  const ring = new Map<number, Buffer>();
  for (const entry of raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)) {
    const [v, b64] = entry.split(':');
    const version = Number(v);
    const key = Buffer.from(b64 ?? '', 'base64');
    if (!Number.isInteger(version) || version < 1 || key.length !== 32) {
      throw new Error('AMOS_ENCRYPTION_KEYS entries must be "<version>:<base64 32-byte key>"');
    }
    ring.set(version, key);
  }
  return ring;
}

function seal(key: Buffer, plaintext: Buffer, aad: Buffer): Buffer {
  const iv = randomBytes(IV_LEN);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(aad);
  const ct = Buffer.concat([cipher.update(plaintext), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), ct]);
}

function open(key: Buffer, sealed: Buffer, aad: Buffer): Buffer {
  const iv = sealed.subarray(0, IV_LEN);
  const tag = sealed.subarray(IV_LEN, IV_LEN + TAG_LEN);
  const decipher = createDecipheriv('aes-256-gcm', key, iv);
  decipher.setAAD(aad);
  decipher.setAuthTag(tag);
  return Buffer.concat([decipher.update(sealed.subarray(IV_LEN + TAG_LEN)), decipher.final()]);
}

/**
 * Envelope encryption (ADR-0007): a random per-secret data key encrypts the value; the master key
 * (from the key ring) wraps the data key. AAD binds the ciphertext to its company and secret id,
 * so a row copied to another tenant cannot be decrypted.
 */
@Injectable()
export class SecretVault {
  private readonly ring: Map<number, Buffer>;
  private readonly activeVersion: number | undefined;

  constructor(@Inject(ENV) env: Env) {
    this.ring = env.AMOS_ENCRYPTION_KEYS
      ? parseKeyRing(env.AMOS_ENCRYPTION_KEYS)
      : new Map<number, Buffer>();
    this.activeVersion =
      env.AMOS_ENCRYPTION_ACTIVE_KEY_VERSION ??
      (this.ring.size ? Math.max(...this.ring.keys()) : undefined);
    if (this.activeVersion !== undefined && !this.ring.has(this.activeVersion)) {
      throw new Error('AMOS_ENCRYPTION_ACTIVE_KEY_VERSION is not present in AMOS_ENCRYPTION_KEYS');
    }
  }

  get configured(): boolean {
    return this.activeVersion !== undefined;
  }

  encrypt(plaintext: string, context: string): SealedSecret {
    const version = this.requireActive();
    const master = this.key(version);
    const aad = Buffer.from(context, 'utf8');
    const dataKey = randomBytes(32);
    try {
      return {
        keyVersion: version,
        wrappedKey: seal(master, dataKey, aad),
        ciphertext: seal(dataKey, Buffer.from(plaintext, 'utf8'), aad),
      };
    } finally {
      dataKey.fill(0);
    }
  }

  decrypt(sealed: SealedSecret, context: string): string {
    const aad = Buffer.from(context, 'utf8');
    const dataKey = open(this.key(sealed.keyVersion), sealed.wrappedKey, aad);
    try {
      return open(dataKey, sealed.ciphertext, aad).toString('utf8');
    } finally {
      dataKey.fill(0);
    }
  }

  /** The key version new encryptions use (undefined when the vault is not configured). */
  get active(): number | undefined {
    return this.activeVersion;
  }

  /**
   * Key rotation (PP-09): re-wraps only the per-secret data key under the active master key.
   * The ciphertext and its AAD binding are unchanged, so values never exist in plaintext at rest.
   * Returns null when the row already uses the active version.
   */
  rewrap(
    sealed: Pick<SealedSecret, 'keyVersion' | 'wrappedKey'>,
    context: string,
  ): Pick<SealedSecret, 'keyVersion' | 'wrappedKey'> | null {
    const version = this.requireActive();
    if (sealed.keyVersion === version) return null;
    const aad = Buffer.from(context, 'utf8');
    const dataKey = open(this.key(sealed.keyVersion), sealed.wrappedKey, aad);
    try {
      return { keyVersion: version, wrappedKey: seal(this.key(version), dataKey, aad) };
    } finally {
      dataKey.fill(0);
    }
  }

  private requireActive(): number {
    if (this.activeVersion === undefined) {
      throw new AppException(
        ErrorCode.SECRET_VAULT_NOT_CONFIGURED,
        'Credential storage is not configured.',
      );
    }
    return this.activeVersion;
  }

  private key(version: number): Buffer {
    const key = this.ring.get(version);
    if (!key)
      throw new AppException(
        ErrorCode.SECRET_VAULT_NOT_CONFIGURED,
        'Encryption key version unavailable.',
      );
    return key;
  }
}
