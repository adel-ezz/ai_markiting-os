import { ErrorCode } from '@amos/shared';
import { AppException } from '../../common/errors/app.exception.js';

export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

/**
 * Egress allow-list for AI provider adapters (PP-14). Each adapter may only reach its vendor's
 * fixed HTTPS API host; any other URL (including one injected through a redirect or a changed
 * base URL) is refused before a connection is made. Redirects are not followed.
 */
export function egressFetch(allowedHosts: readonly string[], inner: FetchLike = fetch): FetchLike {
  return (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input.toString());
    if (url.protocol !== 'https:' || url.username || url.password || url.port) {
      return Promise.reject(egressDenied(url.host));
    }
    if (!allowedHosts.includes(url.hostname)) return Promise.reject(egressDenied(url.hostname));
    return inner(input, { ...init, redirect: 'error' });
  };
}

function egressDenied(host: string): AppException {
  return new AppException(
    ErrorCode.AI_PROVIDER_UNAVAILABLE,
    `Outbound AI request to ${host} is not on the egress allow-list.`,
  );
}

/** Model catalog override: "id:inputMicrosPer1k:outputMicrosPer1k:contextTokens,…". */
export function parseModelCatalog(spec: string | undefined) {
  if (!spec?.trim()) return undefined;
  return spec.split(',').map((entry) => {
    const [id, input, output, context] = entry.trim().split(':');
    const nums = [input, output, context].map(Number);
    if (!id || nums.some((n) => !Number.isInteger(n) || n < 0)) {
      throw new Error(`Invalid AI model catalog entry: "${entry}"`);
    }
    return {
      id,
      inputMicrosPer1k: nums[0] ?? 0,
      outputMicrosPer1k: nums[1] ?? 0,
      contextTokens: nums[2] ?? 0,
    };
  });
}

/** Maps vendor HTTP failures to stable error codes without leaking response bodies. */
export function providerError(provider: string, status: number | undefined): AppException {
  if (status === 401 || status === 403) {
    return new AppException(
      ErrorCode.AI_PROVIDER_UNAVAILABLE,
      `The ${provider} API rejected the configured credential.`,
    );
  }
  if (status === 429) {
    return new AppException(
      ErrorCode.AI_PROVIDER_UNAVAILABLE,
      `The ${provider} API rate limit or quota was reached.`,
    );
  }
  return new AppException(
    ErrorCode.AI_PROVIDER_UNAVAILABLE,
    `The ${provider} API call failed${status ? ` (HTTP ${String(status)})` : ''}.`,
  );
}
