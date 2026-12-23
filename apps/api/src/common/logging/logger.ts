import { pino, type Logger } from 'pino';
import type { Env } from '../../config/env.js';

/**
 * Structured JSON logger. Sensitive fields are redacted centrally so that tokens, cookies and
 * credentials never reach log storage.
 */
export const REDACT_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'req.headers["x-api-key"]',
  'res.headers["set-cookie"]',
  '*.password',
  '*.accessToken',
  '*.refreshToken',
  '*.apiKey',
  '*.secret',
];

export function createLogger(env: Env): Logger {
  return pino({
    level: env.NODE_ENV === 'test' ? 'silent' : env.LOG_LEVEL,
    redact: { paths: REDACT_PATHS, censor: '[REDACTED]' },
    base: { service: 'amos-api' },
    timestamp: pino.stdTimeFunctions.isoTime,
  });
}
