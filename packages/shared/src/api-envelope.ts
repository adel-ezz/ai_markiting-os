import { z } from 'zod';
import type { ErrorCode } from './error-codes.js';

/** Field-level validation problem. */
export interface ErrorDetail {
  path: string;
  message: string;
}

/** Every non-2xx API response uses this shape. Never contains stack traces or secrets. */
export interface ApiErrorBody {
  error: {
    code: ErrorCode;
    message: string;
    requestId: string;
    details?: ErrorDetail[];
  };
}

export const healthResponseSchema = z.object({
  status: z.enum(['ok', 'degraded']),
  service: z.string(),
  version: z.string(),
  uptimeSeconds: z.number().nonnegative(),
  timestamp: z.iso.datetime(),
  checks: z.record(z.string(), z.enum(['up', 'down', 'not_configured'])),
});

export type HealthResponse = z.infer<typeof healthResponseSchema>;
