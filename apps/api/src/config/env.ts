import { z } from 'zod';

/**
 * Environment configuration, validated at startup. The process refuses to start on invalid config
 * (fail fast, no silent defaults for security-relevant values in production).
 */
const booleanString = z.enum(['true', 'false']).transform((v) => v === 'true');

export const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    API_PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    API_HOST: z.string().min(1).default('127.0.0.1'),
    /**
     * Number of reverse proxies in front of the API whose X-Forwarded-For is trusted (0 = none).
     * Set to 1 behind exactly one proxy (deploy/cloud: Caddy) so rate limits and lockouts use the
     * client address; never set it when clients can reach the API directly.
     */
    TRUST_PROXY: z.coerce.number().int().min(0).max(5).default(0),
    LOG_LEVEL: z
      .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
      .default('info'),
    CORS_ORIGINS: z
      .string()
      .default('http://localhost:5173,http://127.0.0.1:5173')
      .transform((v) =>
        v
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean),
      )
      .pipe(z.array(z.url())),
    DATABASE_URL: z.string().regex(/^postgres(ql)?:\/\//, 'DATABASE_URL must be a postgres:// URL'),
    SWAGGER_ENABLED: booleanString.optional(),
    RATE_LIMIT_TTL_MS: z.coerce.number().int().positive().default(60_000),
    RATE_LIMIT_MAX: z.coerce.number().int().positive().default(120),
    AUTH_RATE_LIMIT_MAX: z.coerce.number().int().positive().default(10),
    COOKIE_SECURE: booleanString.optional(),
    SESSION_TTL_HOURS: z.coerce.number().int().min(1).max(720).default(12),
    SESSION_IDLE_MINUTES: z.coerce.number().int().min(5).max(1440).default(60),
    ALLOW_SELF_REGISTRATION: booleanString.default(false),
    LOGIN_MAX_FAILURES: z.coerce.number().int().min(3).max(50).default(10),
    /** Real AI providers to enable ("openai,anthropic,gemini"); empty = mock only. */
    AI_PROVIDERS: z
      .string()
      .default('')
      .transform((v) =>
        v
          .split(',')
          .map((p) => p.trim())
          .filter(Boolean),
      )
      .pipe(z.array(z.enum(['openai', 'anthropic', 'gemini']))),
    AI_PROVIDER_TIMEOUT_MS: z.coerce.number().int().min(1_000).max(600_000).default(60_000),
    /** Model catalogs "id:inMicrosPer1k:outMicrosPer1k:contextTokens,…" (operator-verified prices). */
    AI_MODELS_OPENAI: z.string().optional(),
    AI_MODELS_ANTHROPIC: z.string().optional(),
    AI_MODELS_GEMINI: z.string().optional(),
    /** Real image providers ("openai,gemini"); empty = mock only. Prices from IMAGE_MODELS_*. */
    IMAGE_PROVIDERS: z
      .string()
      .default('')
      .transform((v) =>
        v
          .split(',')
          .map((p) => p.trim())
          .filter(Boolean),
      )
      .pipe(z.array(z.enum(['openai', 'gemini']))),
    /** "model:microsPerImage,…" (operator-verified prices). */
    IMAGE_MODELS_OPENAI: z.string().optional(),
    IMAGE_MODELS_GEMINI: z.string().optional(),
    /** Real video providers ("gemini" = Google Veo); empty = mock only. Prices from VIDEO_MODELS_*. */
    VIDEO_PROVIDERS: z
      .string()
      .default('')
      .transform((v) =>
        v
          .split(',')
          .map((p) => p.trim())
          .filter(Boolean),
      )
      .pipe(z.array(z.enum(['gemini']))),
    /** "model:microsPerSecond,…" (operator-verified prices). */
    VIDEO_MODELS_GEMINI: z.string().optional(),
    VIDEO_JOB_TIMEOUT_MS: z.coerce.number().int().min(30_000).max(3_600_000).default(900_000),
    LOGIN_LOCK_MINUTES: z.coerce.number().int().min(1).max(1440).default(15),
    /** Key ring "version:base64key,..." (32-byte keys). Required in production. */
    AMOS_ENCRYPTION_KEYS: z.string().min(1).optional(),
    AMOS_ENCRYPTION_ACTIVE_KEY_VERSION: z.coerce.number().int().positive().optional(),
    /** Local asset storage root (Windows-friendly default). Never inside the web root. */
    ASSET_STORAGE_DIR: z.string().min(1).default('./data/assets'),
    ASSET_MAX_BYTES: z.coerce.number().int().min(1024).max(1_073_741_824).default(26_214_400),
    ASSET_COMPANY_QUOTA_BYTES: z.coerce.number().int().min(1_048_576).default(5_368_709_120),
    /** Optional ClamAV daemon for malware scanning (clamd INSTREAM). */
    CLAMAV_HOST: z.string().min(1).optional(),
    CLAMAV_PORT: z.coerce.number().int().min(1).max(65535).default(3310),
    /**
     * Master switch for changes to LIVE ad accounts (create, pause/resume, budget). Off by default:
     * until the owner explicitly enables it, only mock connections can be changed.
     */
    AMOS_LIVE_AD_WRITES: booleanString.default(false),
    /** Scheduled ad insights + lead sync interval per connection (Phase 15). */
    AD_SYNC_INTERVAL_MINUTES: z.coerce.number().int().min(15).max(1440).default(360),
    /** Public origin of the web app (OAuth redirect URIs, post-connect redirects). */
    APP_BASE_URL: z.url().optional(),
    /** FFmpeg executable (separate process; an LGPL build is sufficient). */
    FFMPEG_PATH: z.string().min(1).default('ffmpeg'),
    VIDEO_RENDER_TIMEOUT_MS: z.coerce.number().int().min(5_000).max(600_000).default(120_000),
    /** PP-04: email delivery. `mock` is refused in production. */
    EMAIL_PROVIDER: z.enum(['mock', 'smtp']).default('mock'),
    EMAIL_FROM: z.string().min(3).max(254).default('AI Marketing OS <no-reply@localhost>'),
    EMAIL_MAX_PER_RECIPIENT_HOUR: z.coerce.number().int().min(1).max(100).default(5),
    SMTP_HOST: z.string().min(1).optional(),
    SMTP_PORT: z.coerce.number().int().min(1).max(65535).default(587),
    SMTP_SECURITY: z.enum(['starttls', 'tls', 'none']).default('starttls'),
    SMTP_USER: z.string().min(1).optional(),
    SMTP_PASSWORD: z.string().min(1).optional(),
    /** PP-03: block company data until the email is verified (default: on in production). */
    AUTH_REQUIRE_EMAIL_VERIFICATION: booleanString.optional(),
    /** PP-01: owners and platform admins must use MFA (default: on in production). */
    AUTH_ENFORCE_MFA_PRIVILEGED: booleanString.optional(),
    /** PP-11: refuse to start when the DB login can bypass RLS (default: on in production). */
    DB_ROLE_CHECK: booleanString.optional(),
    /** Phase 14: serve the built web app (apps/web/dist) from the API's origin (single-host installs). */
    WEB_DIST_DIR: z.string().optional(),
    /** Phase 14 (docs/LICENSING.md): license token, or a file containing it. */
    AMOS_LICENSE: z.string().max(10_000).optional(),
    AMOS_LICENSE_FILE: z.string().optional(),
    /** Development/test only: verify licenses with this public key instead of the built-in one. */
    AMOS_LICENSE_PUBLIC_KEY: z.string().max(2_000).optional(),
  })
  .superRefine((env, ctx) => {
    if (env.NODE_ENV === 'production' && !env.AMOS_ENCRYPTION_KEYS) {
      ctx.addIssue({
        code: 'custom',
        path: ['AMOS_ENCRYPTION_KEYS'],
        message: 'required in production',
      });
    }
    if (env.NODE_ENV === 'production') {
      const prodRules: [boolean, keyof typeof env, string][] = [
        [env.EMAIL_PROVIDER !== 'smtp', 'EMAIL_PROVIDER', 'must be smtp in production'],
        [env.EMAIL_PROVIDER === 'smtp' && !env.SMTP_HOST, 'SMTP_HOST', 'required for smtp'],
        [env.SMTP_SECURITY === 'none', 'SMTP_SECURITY', 'must use TLS in production'],
        [env.COOKIE_SECURE === false, 'COOKIE_SECURE', 'must not be false in production'],
        [
          !env.APP_BASE_URL || !secureOrigin(env.APP_BASE_URL, env.API_HOST),
          'APP_BASE_URL',
          'https:// URL required (plain http only for a loopback-only local install)',
        ],
        [
          env.CORS_ORIGINS.some((o) => !secureOrigin(o, env.API_HOST)),
          'CORS_ORIGINS',
          'https:// origins only in production (plain http only for a loopback-only local install)',
        ],
        [
          env.AUTH_REQUIRE_EMAIL_VERIFICATION === false,
          'AUTH_REQUIRE_EMAIL_VERIFICATION',
          'must not be false in production',
        ],
        [
          env.AUTH_ENFORCE_MFA_PRIVILEGED === false,
          'AUTH_ENFORCE_MFA_PRIVILEGED',
          'must not be false in production',
        ],
        [env.DB_ROLE_CHECK === false, 'DB_ROLE_CHECK', 'must not be false in production'],
        [
          env.AMOS_LICENSE_PUBLIC_KEY !== undefined,
          'AMOS_LICENSE_PUBLIC_KEY',
          'not allowed in production (the vendor key is built in)',
        ],
      ];
      for (const [bad, path, message] of prodRules)
        if (bad) ctx.addIssue({ code: 'custom', path: [path], message });
    }
    if (env.NODE_ENV === 'production' && env.ALLOW_SELF_REGISTRATION) {
      ctx.addIssue({
        code: 'custom',
        path: ['ALLOW_SELF_REGISTRATION'],
        message: 'must be false in production',
      });
    }
  });

export type Env = z.infer<typeof envSchema>;

export function loadEnv(source: NodeJS.ProcessEnv = process.env): Env {
  // An empty value means "not set" (Docker Compose passes `VAR=` for optional settings): required
  // settings still fail as missing and defaults still apply, so no check becomes weaker.
  const cleaned = Object.fromEntries(Object.entries(source).filter(([, v]) => v !== ''));
  const parsed = envSchema.safeParse(cleaned);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Invalid environment configuration: ${issues}`);
  }
  return parsed.data;
}

export function isSwaggerEnabled(env: Env): boolean {
  return env.SWAGGER_ENABLED ?? env.NODE_ENV !== 'production';
}

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]', '::1']);
/**
 * Production origins must be https, with one exception (ADR-0037): a single-computer install whose
 * API listens on loopback only may use http://localhost or http://127.0.0.1. Browsers treat loopback
 * as a secure context (Secure cookies still apply) and no traffic leaves the machine.
 */
export function secureOrigin(origin: string, apiHost: string): boolean {
  let url: URL;
  try {
    url = new URL(origin);
  } catch {
    return false;
  }
  if (url.protocol === 'https:') return true;
  return (
    url.protocol === 'http:' && LOOPBACK_HOSTS.has(url.hostname) && LOOPBACK_HOSTS.has(apiHost)
  );
}

/** Cookies are Secure unless explicitly disabled; defaults to insecure only outside production. */
export function isCookieSecure(env: Env): boolean {
  return env.COOKIE_SECURE ?? env.NODE_ENV === 'production';
}

export const requireEmailVerification = (env: Env) =>
  env.AUTH_REQUIRE_EMAIL_VERIFICATION ?? env.NODE_ENV === 'production';
export const enforcePrivilegedMfa = (env: Env) =>
  env.AUTH_ENFORCE_MFA_PRIVILEGED ?? env.NODE_ENV === 'production';
export const dbRoleCheck = (env: Env) => env.DB_ROLE_CHECK ?? env.NODE_ENV === 'production';

export const ENV = Symbol('ENV');
