/**
 * HTTP client shared by the live ad-platform adapters (ADR-0028).
 *
 * - Egress allow-list: only the platform's fixed HTTPS API hosts; redirects are refused.
 * - Timeouts on every call.
 * - Retries with exponential backoff and jitter (honouring Retry-After) for rate limits and
 *   transient failures. Non-idempotent calls are retried only when the caller marks them safe
 *   (for example a create call that carries an idempotency key).
 * - Client-side rate limiting per platform+account (token bucket) so bursts do not trip platform
 *   throttling.
 * - Typed errors (`AdApiError.kind`) so the service refreshes tokens only on auth failures and
 *   never leaks platform response bodies (they may echo identifiers or tokens).
 */
type Body = NonNullable<RequestInit['body']>;

export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

export type AdErrorKind =
  | 'auth' // token invalid/expired: refresh or reconnect
  | 'permission' // token valid but lacks access to the object
  | 'rate_limit'
  | 'invalid' // request rejected by validation
  | 'transient' // 5xx, timeout, network
  | 'not_supported'
  | 'egress';

export class AdApiError extends Error {
  constructor(
    readonly platform: string,
    readonly kind: AdErrorKind,
    readonly status?: number,
    readonly platformCode?: string,
  ) {
    super(
      `${platform} API ${kind}${status ? ` (HTTP ${String(status)})` : ''}${
        platformCode ? ` [code ${platformCode}]` : ''
      }`,
    );
    this.name = 'AdApiError';
  }
  /** Set only by our own pre-flight checks (never from a platform body): safe to show users. */
  userMessage?: string;
}

/** Classifies a platform response. Return null when the response is a success. */
export type ErrorClassifier = (
  status: number,
  body: unknown,
) => { kind: AdErrorKind; code?: string } | null;

export interface AdHttpOptions {
  platform: string;
  hosts: readonly string[];
  classify: ErrorClassifier;
  fetch?: FetchLike;
  timeoutMs?: number;
  maxAttempts?: number;
  /** Requests per second per rate-limit key (default 5). */
  ratePerSec?: number;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
}

export interface RequestOptions {
  query?: Record<string, string | number | boolean | undefined>;
  headers?: Record<string, string>;
  json?: unknown;
  form?: Record<string, string>;
  body?: Body;
  /** Allow retrying a non-GET request (it must be idempotent). */
  retrySafe?: boolean;
  /** Rate-limit bucket, usually the ad account id. */
  rateKey?: string;
  /** Accept a non-JSON success body (e.g. a CSV download) and return it as a string. */
  rawText?: boolean;
}

const RETRYABLE: ReadonlySet<AdErrorKind> = new Set(['rate_limit', 'transient']);
const MAX_RETRY_AFTER_MS = 60_000;

export class TokenBucket {
  private readonly buckets = new Map<string, { tokens: number; at: number }>();
  constructor(
    private readonly ratePerSec: number,
    private readonly sleep: (ms: number) => Promise<void>,
    private readonly now: () => number = Date.now,
  ) {}

  async take(key: string): Promise<void> {
    for (;;) {
      const t = this.now();
      const b = this.buckets.get(key) ?? { tokens: this.ratePerSec, at: t };
      b.tokens = Math.min(this.ratePerSec, b.tokens + ((t - b.at) / 1000) * this.ratePerSec);
      b.at = t;
      if (b.tokens >= 1) {
        b.tokens -= 1;
        this.buckets.set(key, b);
        return;
      }
      this.buckets.set(key, b);
      await this.sleep(Math.ceil(((1 - b.tokens) / this.ratePerSec) * 1000));
    }
  }
}

export class AdHttp {
  private readonly fetchImpl: FetchLike;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly random: () => number;
  private readonly limiter: TokenBucket;

  constructor(private readonly opts: AdHttpOptions) {
    this.fetchImpl = opts.fetch ?? fetch;
    this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.random = opts.random ?? Math.random;
    this.limiter = new TokenBucket(opts.ratePerSec ?? 5, this.sleep);
  }

  /** Validates a URL against the allow-list (also used for pagination links). */
  checkUrl(raw: string | URL): URL {
    const url = new URL(raw.toString());
    if (
      url.protocol !== 'https:' ||
      url.username ||
      url.password ||
      url.port ||
      !this.opts.hosts.includes(url.hostname)
    )
      throw new AdApiError(this.opts.platform, 'egress');
    return url;
  }

  async request<T>(method: string, rawUrl: string, o: RequestOptions = {}): Promise<T> {
    const url = this.checkUrl(rawUrl);
    for (const [k, v] of Object.entries(o.query ?? {}))
      if (v !== undefined) url.searchParams.set(k, String(v));
    const headers: Record<string, string> = { accept: 'application/json', ...o.headers };
    let body: Body | undefined = o.body;
    if (o.json !== undefined) {
      headers['content-type'] = 'application/json';
      body = JSON.stringify(o.json);
    } else if (o.form) {
      headers['content-type'] = 'application/x-www-form-urlencoded';
      body = new URLSearchParams(o.form).toString();
    }
    const canRetry = method === 'GET' || o.retrySafe === true;
    const attempts = canRetry ? (this.opts.maxAttempts ?? 4) : 1;
    let last: AdApiError | undefined;
    for (let attempt = 1; attempt <= attempts; attempt++) {
      await this.limiter.take(`${this.opts.platform}:${o.rateKey ?? '-'}`);
      let res: Response;
      try {
        res = await this.fetchImpl(url, {
          method,
          headers,
          ...(body !== undefined ? { body } : {}),
          redirect: 'error',
          signal: AbortSignal.timeout(this.opts.timeoutMs ?? 30_000),
        });
      } catch {
        last = new AdApiError(this.opts.platform, 'transient');
        if (attempt < attempts) await this.sleep(this.backoff(attempt, null));
        continue;
      }
      const text = await res.text();
      let parsed: unknown = null;
      if (text) {
        try {
          parsed = JSON.parse(text);
        } catch {
          parsed = null;
        }
      }
      const failure =
        this.opts.classify(res.status, parsed) ??
        // 304 answers a conditional GET (If-Modified-Since): a success with no body.
        (res.ok || res.status === 304 ? null : { kind: defaultKind(res.status) });
      if (!failure) {
        if (parsed === null && text) {
          if (o.rawText) return text as T;
          throw new AdApiError(this.opts.platform, 'transient', res.status);
        }
        return parsed as T;
      }
      last = new AdApiError(this.opts.platform, failure.kind, res.status, failure.code);
      if (!RETRYABLE.has(failure.kind) || attempt === attempts) break;
      await this.sleep(this.backoff(attempt, res.headers.get('retry-after')));
    }
    throw last ?? new AdApiError(this.opts.platform, 'transient');
  }

  get<T>(url: string, o?: RequestOptions) {
    return this.request<T>('GET', url, o);
  }
  post<T>(url: string, o?: RequestOptions) {
    return this.request<T>('POST', url, o);
  }

  backoff(attempt: number, retryAfter: string | null): number {
    if (retryAfter) {
      const secs = Number(retryAfter);
      if (Number.isFinite(secs) && secs >= 0) return Math.min(secs * 1000, MAX_RETRY_AFTER_MS);
      const at = Date.parse(retryAfter);
      if (!Number.isNaN(at)) return Math.min(Math.max(at - Date.now(), 0), MAX_RETRY_AFTER_MS);
    }
    const base = 500 * 2 ** (attempt - 1);
    return Math.min(base + Math.floor(this.random() * base), MAX_RETRY_AFTER_MS);
  }
}

export function defaultKind(status: number): AdErrorKind {
  if (status === 401) return 'auth';
  if (status === 403) return 'permission';
  if (status === 429) return 'rate_limit';
  if (status >= 500) return 'transient';
  return 'invalid';
}

/** Integer micros from a decimal string/number in major units ("12.34" → 12_340_000). */
export function toMicros(v: unknown): number {
  const n = typeof v === 'number' ? v : Number(v ?? 0);
  return Number.isFinite(n) ? Math.round(n * 1_000_000) : 0;
}

export const int = (v: unknown): number => {
  const n = typeof v === 'number' ? v : Number(v ?? 0);
  return Number.isFinite(n) ? Math.round(n) : 0;
};
