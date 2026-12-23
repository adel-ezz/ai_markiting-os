import type { AdPlatform } from '@amos/shared';
import { AdApiError, type FetchLike } from '../../http/ad-http.js';

/**
 * Developer-app credentials for one platform (ADR-0028). They belong to the installation owner
 * (or the customer, on self-hosted installs) and are stored encrypted by `AdAppsService`.
 */
export interface AdAppConfig {
  clientId: string;
  clientSecret: string;
  /** API version path segment, e.g. "v24.0" (Meta), "v1.3" (TikTok), "v21" (Google Ads). */
  apiVersion: string;
  /** Google Ads: developer token and optional manager (login) customer id. */
  developerToken?: string;
  loginCustomerId?: string;
}

export interface LiveAdapterDeps {
  fetch?: FetchLike;
  sleep?: (ms: number) => Promise<void>;
  timeoutMs?: number;
}

/**
 * Default API versions. Checked against the official docs on 2026-12-16 (Phase 19): TikTok v1.3,
 * Snapchat v1 and Google Ads v26 (v22 is past its sunset; v26 sunsets November 2027). Meta's
 * developer site was not reachable from the build environment, so v24.0 is unconfirmed. An
 * operator can override each per platform (docs/INTEGRATIONS.md).
 */
export const DEFAULT_API_VERSIONS: Record<AdPlatform, string> = {
  meta: 'v24.0',
  tiktok: 'v1.3',
  snapchat: 'v1',
  google: 'v26',
};

export const API_VERSION_PATTERN: Record<AdPlatform, RegExp> = {
  meta: /^v\d{2}\.0$/,
  tiktok: /^v1\.\d$/,
  snapchat: /^v1$/,
  google: /^v\d{2}$/,
};

/** Number of minor units in a currency (ISO 4217 via Intl; e.g. USD 2, JPY 0, KWD 3). */
export function currencyDigits(currency: string): number {
  try {
    return (
      new Intl.NumberFormat('en', { style: 'currency', currency }).resolvedOptions()
        .maximumFractionDigits ?? 2
    );
  } catch {
    return 2;
  }
}

/** Micros → integer minor units (cents for USD). */
export function microsToMinor(micros: number, currency: string): number {
  return Math.round(micros / 10 ** (6 - currencyDigits(currency)));
}

/** Integer minor units → micros. */
export function minorToMicros(minor: unknown, currency: string): number {
  const n = Number(minor ?? 0);
  return Number.isFinite(n) ? Math.round(n * 10 ** (6 - currencyDigits(currency))) : 0;
}

export const notSupported = (platform: string, what: string): AdApiError => {
  const e = new AdApiError(platform, 'not_supported');
  e.message = `${platform}: ${what} is not supported through the API integration yet.`;
  return e;
};

/** A request this system refuses before sending it, with a message written here (not by the platform). */
export const specInvalid = (platform: string, code: string, message: string): AdApiError => {
  const e = new AdApiError(platform, 'invalid', undefined, code);
  e.userMessage = `${platform}: ${message}.`;
  return e;
};

/** Reads a nested property safely from untyped JSON. */
export function pick(obj: unknown, ...path: (string | number)[]): unknown {
  let cur: unknown = obj;
  for (const k of path) {
    if (cur === null || typeof cur !== 'object') return undefined;
    cur = (cur as Record<string | number, unknown>)[k];
  }
  return cur;
}

export const str = (v: unknown): string =>
  typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '';

export const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

export function requireString(platform: string, v: unknown): string {
  const s = str(v);
  if (!s) throw new AdApiError(platform, 'transient');
  return s;
}
