import { z } from 'zod';

/**
 * OAuth 2.1 authorization for external MCP clients (PP-13, ADR-0024).
 * Public clients only (PKCE S256 required, no client secrets); tokens are bound to one company's
 * MCP endpoint (resource indicator / audience) and narrowed by scope on top of the user's role.
 */
export const MCP_SCOPES = ['mcp:tools:read', 'mcp:tools:write'] as const;
export type McpScope = (typeof MCP_SCOPES)[number];

export const OAUTH_CODE_SECONDS = 60;
export const OAUTH_ACCESS_TOKEN_MINUTES = 60;
export const OAUTH_REFRESH_TOKEN_DAYS = 30;

/** https URLs, or http loopback for native apps (RFC 8252); no fragments or credentials. */
export function isAllowedRedirectUri(value: string): boolean {
  // Authority excludes "@" (no userinfo); "#" is rejected anywhere (no fragments).
  if (/[\s#]/.test(value)) return false;
  if (/^https:\/\/[A-Za-z0-9.-]+(:\d{1,5})?(\/[^?]*)?(\?.*)?$/.test(value)) return true;
  return /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d{1,5})?(\/[^?]*)?(\?.*)?$/.test(value);
}

const redirectUri = z.string().max(500).refine(isAllowedRedirectUri, 'Unsupported redirect URI');

export const oauthRegisterSchema = z.object({
  client_name: z.string().trim().min(1).max(100).default('MCP client'),
  redirect_uris: z.array(redirectUri).min(1).max(10),
  token_endpoint_auth_method: z.literal('none').default('none'),
  grant_types: z.array(z.enum(['authorization_code', 'refresh_token'])).optional(),
  response_types: z.array(z.literal('code')).optional(),
  scope: z.string().max(200).optional(),
});
export type OAuthRegisterRequest = z.infer<typeof oauthRegisterSchema>;

export const oauthAuthorizeSchema = z.strictObject({
  response_type: z.literal('code'),
  client_id: z.string().min(1).max(100),
  redirect_uri: redirectUri,
  code_challenge: z.string().regex(/^[A-Za-z0-9_-]{43,128}$/),
  code_challenge_method: z.literal('S256'),
  scope: z.string().max(200).optional(),
  state: z.string().max(500).optional(),
  resource: z.url().max(500),
});
export type OAuthAuthorizeParams = z.infer<typeof oauthAuthorizeSchema>;

export const oauthConsentSchema = z.strictObject({
  params: oauthAuthorizeSchema,
  decision: z.enum(['approve', 'deny']),
});
export type OAuthConsentRequest = z.infer<typeof oauthConsentSchema>;

export interface OAuthConsentPreview {
  clientName: string;
  clientId: string;
  redirectHost: string;
  companyId: string;
  companyName: string;
  scopes: McpScope[];
}

export interface OAuthGrantView {
  familyId: string;
  clientName: string;
  companyId: string;
  companyName: string;
  scopes: McpScope[];
  createdAt: string;
  lastUsedAt: string | null;
}

/** Parses a space-delimited scope string; absent → read-only default. Unknown scopes → null. */
export function parseMcpScopes(scope: string | undefined): McpScope[] | null {
  const parts = (scope ?? 'mcp:tools:read').split(' ').filter(Boolean);
  if (!parts.length) return ['mcp:tools:read'];
  const known = new Set<string>(MCP_SCOPES);
  if (parts.some((p) => !known.has(p))) return null;
  return MCP_SCOPES.filter((s) => parts.includes(s));
}
