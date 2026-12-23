import {
  healthResponseSchema,
  type ApiErrorBody,
  type CreateCompanyRequest,
  type HealthResponse,
  type LoginRequest,
  type MfaChallengeResponse,
  type SessionResponse,
} from '@amos/shared';

/** Error carrying the stable API error code, for localized messages in the UI. */
export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

let csrfToken: string | null = null;

/** Called after login/session load; the token is kept in memory only (never in storage). */
export function setCsrfToken(token: string | null): void {
  csrfToken = token;
}

async function request<T>(method: string, path: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = { accept: 'application/json' };
  const isForm = body instanceof FormData;
  if (body !== undefined && !isForm) headers['content-type'] = 'application/json';
  if (method !== 'GET' && csrfToken) headers['x-csrf-token'] = csrfToken;
  const res = await fetch(`/api/v1${path}`, {
    method,
    headers,
    credentials: 'same-origin',
    ...(body !== undefined ? { body: isForm ? body : JSON.stringify(body) } : {}),
  });
  if (res.status === 204) return undefined as T;
  const json: unknown = await res.json().catch(() => null);
  if (!res.ok) {
    const err = (json as Partial<ApiErrorBody> | null)?.error;
    throw new ApiError(
      res.status,
      err?.code ?? 'INTERNAL_ERROR',
      err?.message ?? `HTTP ${res.status}`,
    );
  }
  return json as T;
}

/** Health responses are validated at runtime against the shared schema. */
export async function fetchHealth(): Promise<HealthResponse> {
  return healthResponseSchema.parse(await request<unknown>('GET', '/health'));
}

export const authApi = {
  session: () => request<SessionResponse>('GET', '/auth/session'),
  login: (input: LoginRequest) =>
    request<SessionResponse | MfaChallengeResponse>('POST', '/auth/login', input),
  mfaVerify: (input: { mfaToken: string; code?: string; recoveryCode?: string }) =>
    request<SessionResponse>('POST', '/auth/mfa/verify', input),
  logout: () => request<undefined>('POST', '/auth/logout'),
};

export interface CompanySummary {
  id: string;
  name: string;
  slug: string;
  myRole: string;
}

export const companiesApi = {
  list: () => request<{ data: CompanySummary[] }>('GET', '/companies'),
  create: (input: Pick<CreateCompanyRequest, 'name' | 'slug'>) =>
    request<CompanySummary>('POST', '/companies', input),
};

/** Generic JSON API used by feature modules. All calls carry the session cookie and CSRF token. */
export const api = {
  get: <T>(path: string) => request<T>('GET', path),
  post: <T>(path: string, body?: unknown) => request<T>('POST', path, body ?? {}),
  put: <T>(path: string, body: unknown) => request<T>('PUT', path, body),
  patch: <T>(path: string, body: unknown) => request<T>('PATCH', path, body),
  del: (path: string) => request<undefined>('DELETE', path),
  upload: <T>(path: string, form: FormData) => request<T>('POST', path, form),
};

export function errorKey(err: unknown): string {
  return `errors.${err instanceof ApiError ? err.code : 'INTERNAL_ERROR'}`;
}
