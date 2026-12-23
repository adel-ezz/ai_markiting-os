import { ErrorCode, ErrorHttpStatus, type ErrorDetail } from '@amos/shared';

/**
 * The only exception type business code should throw. Carries a stable error code.
 * `message` must be safe to show to end users (no secrets, no internals).
 */
export class AppException extends Error {
  readonly status: number;

  constructor(
    readonly code: ErrorCode,
    message: string,
    readonly details?: ErrorDetail[],
    status?: number,
  ) {
    super(message);
    this.name = 'AppException';
    this.status = status ?? ErrorHttpStatus[code];
  }
}
