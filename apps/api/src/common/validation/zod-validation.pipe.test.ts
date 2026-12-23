import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { AppException } from '../errors/app.exception.js';
import { ZodValidationPipe } from './zod-validation.pipe.js';

describe('ZodValidationPipe', () => {
  const pipe = new ZodValidationPipe(z.object({ name: z.string().min(2) }));

  it('returns parsed data on success', () => {
    expect(pipe.transform({ name: 'Acme', extra: 1 })).toEqual({ name: 'Acme' });
  });

  it('throws AppException with field details on failure', () => {
    try {
      pipe.transform({ name: 'A' });
      expect.unreachable();
    } catch (e) {
      expect(e).toBeInstanceOf(AppException);
      expect((e as AppException).code).toBe('VALIDATION_FAILED');
      expect((e as AppException).details?.[0]?.path).toBe('name');
    }
  });
});
