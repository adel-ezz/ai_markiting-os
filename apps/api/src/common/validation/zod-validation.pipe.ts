import { PipeTransform } from '@nestjs/common';
import type { ZodType } from 'zod';
import { ErrorCode } from '@amos/shared';
import { AppException } from '../errors/app.exception.js';

/**
 * Server-side validation for request bodies/params/queries using Zod schemas.
 * Usage: @Body(new ZodValidationPipe(schema)) body: T
 */
export class ZodValidationPipe<T> implements PipeTransform<unknown, T> {
  constructor(private readonly schema: ZodType<T>) {}

  transform(value: unknown): T {
    const result = this.schema.safeParse(value);
    if (!result.success) {
      throw new AppException(
        ErrorCode.VALIDATION_FAILED,
        'Request validation failed.',
        result.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      );
    }
    return result.data;
  }
}
