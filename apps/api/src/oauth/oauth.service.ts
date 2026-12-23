import { createHash, randomUUID } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { and, desc, eq, gt, isNull, sql } from 'drizzle-orm';
import {
  ErrorCode,
  OAUTH_ACCESS_TOKEN_MINUTES,
  OAUTH_CODE_SECONDS,
  OAUTH_REFRESH_TOKEN_DAYS,
  Permission,
  ROLE_PERMISSIONS,
  parseMcpScopes,
  type McpScope,
  type OAuthAuthorizeParams,
  type OAuthConsentPreview,
  type OAuthGrantView,
  type OAuthRegisterRequest,
  type Role,
} from '@amos/shared';
import { AuditService } from '../audit/audit.service.js';
import type { AuthContext } from '../auth/auth.context.js';
import { AppException } from '../common/errors/app.exception.js';
import type { RequestMeta } from '../common/http/request-meta.js';
import { ENV, enforcePrivilegedMfa, requireEmailVerification, type Env } from '../config/env.js';
import { Db, type Tx } from '../database/db.service.js';
import {
  companies,
  memberships,
  oauthClients,
  oauthCodes,
  oauthTokens,
  users,
} from '../database/schema/index.js';
import { generateToken, sha256 } from '../security/tokens.js';

/** RFC 6749 §5.2 error, rendered by the controller as {error, error_description}. */
export class OAuthError extends Error {
  constructor(
    readonly error:
      | 'invalid_request'
      | 'invalid_client'
      | 'invalid_grant'
      | 'unsupported_grant_type'
      | 'invalid_scope'
      | 'invalid_target'
      | 'access_denied',
    readonly description: string,
    readonly status = 400,
  ) {
    super(description);
  }
}

export interface BearerGrant {
  user: {
    email: string;
    displayName: string;
    locale: string;
    isPlatformAdmin: boolean;
    emailVerified: boolean;
    mfaEnabled: boolean;
  };
  tokenId: string;
  familyId: string;
  clientId: string;
  userId: string;
  companyId: string;
  scopes: McpScope[];
  resource: string;
  expiresAt: Date;
}

export interface TokenResponse {
  access_token: string;
  token_type: 'Bearer';
  expires_in: number;
  refresh_token: string;
  scope: string;
}

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';

/**
 * OAuth 2.1 authorization server for external MCP clients (PP-13, ADR-0024): dynamic client
 * registration (public clients), authorization code + PKCE S256, audience-bound tokens
 * (RFC 8707 resource = one company's MCP URL), refresh-token rotation with reuse detection,
 * revocation (RFC 7009). Consent is given by a signed-in member in the web app.
 */
@Injectable()
export class OAuthService {
  private readonly originUrl: string;

  constructor(
    private readonly db: Db,
    private readonly audit: AuditService,
    @Inject(ENV) private readonly env: Env,
  ) {
    this.originUrl = new URL(env.APP_BASE_URL ?? 'http://localhost:5173').origin;
  }

  get origin(): string {
    return this.originUrl;
  }

  get issuer(): string {
    return `${this.originUrl}/api/v1/oauth`;
  }

  resourceFor(companyId: string): string {
    return `${this.originUrl}/api/v1/companies/${companyId}/mcp`;
  }

  resourceMetadataUrl(companyId: string): string {
    return `${this.originUrl}/api/v1/oauth/protected-resource/companies/${companyId}`;
  }

  companyFromResource(resource: string): string | null {
    const m = new RegExp(`^${escapeRe(this.originUrl)}/api/v1/companies/(${UUID})/mcp$`).exec(
      resource,
    );
    return m?.[1] ?? null;
  }

  protectedResourceMetadata(companyId: string) {
    return {
      resource: this.resourceFor(companyId),
      authorization_servers: [this.issuer],
      scopes_supported: ['mcp:tools:read', 'mcp:tools:write'],
      bearer_methods_supported: ['header'],
      resource_name: 'AI Marketing OS MCP (one company)',
    };
  }

  authorizationServerMetadata() {
    const base = this.issuer;
    return {
      issuer: base,
      authorization_endpoint: `${base}/authorize`,
      token_endpoint: `${base}/token`,
      registration_endpoint: `${base}/register`,
      revocation_endpoint: `${base}/revoke`,
      response_types_supported: ['code'],
      grant_types_supported: ['authorization_code', 'refresh_token'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'],
      revocation_endpoint_auth_methods_supported: ['none'],
      scopes_supported: ['mcp:tools:read', 'mcp:tools:write'],
    };
  }

  async register(body: OAuthRegisterRequest) {
    const clientId = `mcp_${generateToken().slice(0, 32)}`;
    await this.db.tx({}, (tx) =>
      tx.insert(oauthClients).values({
        clientId,
        name: body.client_name,
        redirectUris: body.redirect_uris,
      }),
    );
    return {
      client_id: clientId,
      client_name: body.client_name,
      redirect_uris: body.redirect_uris,
      token_endpoint_auth_method: 'none',
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      client_id_issued_at: Math.floor(Date.now() / 1000),
    };
  }

  /** Validates client and redirect URI; failures here must never redirect (RFC 6749 §4.1.2.1). */
  async client(clientId: string, redirectUri: string) {
    const [client] = await this.db.tx({}, (tx) =>
      tx.select().from(oauthClients).where(eq(oauthClients.clientId, clientId)).limit(1),
    );
    if (!client) throw new OAuthError('invalid_client', 'Unknown client.', 401);
    if (!client.redirectUris.includes(redirectUri))
      throw new OAuthError('invalid_request', 'redirect_uri is not registered for this client.');
    return client;
  }

  async preview(auth: AuthContext, params: OAuthAuthorizeParams): Promise<OAuthConsentPreview> {
    const client = await this.client(params.client_id, params.redirect_uri);
    const { companyId, scopes } = this.target(params);
    const member = await this.member(auth, companyId);
    return {
      clientName: client.name,
      clientId: client.clientId,
      redirectHost: new URL(params.redirect_uri).host,
      companyId,
      companyName: member.companyName,
      scopes,
    };
  }

  async consent(
    auth: AuthContext,
    params: OAuthAuthorizeParams,
    decision: 'approve' | 'deny',
    meta: RequestMeta,
  ): Promise<{ redirectTo: string }> {
    const client = await this.client(params.client_id, params.redirect_uri);
    const back = new URL(params.redirect_uri);
    if (params.state) back.searchParams.set('state', params.state);
    back.searchParams.set('iss', this.issuer);
    if (decision === 'deny') {
      back.searchParams.set('error', 'access_denied');
      return { redirectTo: back.toString() };
    }
    const { companyId, scopes } = this.target(params);
    await this.member(auth, companyId);
    const code = generateToken();
    await this.db.tx({ companyId, userId: auth.userId }, async (tx) => {
      await tx.insert(oauthCodes).values({
        codeHash: sha256(code),
        clientId: params.client_id,
        userId: auth.userId,
        companyId,
        scopes,
        redirectUri: params.redirect_uri,
        codeChallenge: params.code_challenge,
        resource: params.resource,
        familyId: randomUUID(),
        expiresAt: new Date(Date.now() + OAUTH_CODE_SECONDS * 1000),
      });
      await this.audit.record(
        tx,
        {
          action: 'oauth.consent',
          companyId,
          actorUserId: auth.userId,
          targetType: 'oauth_client',
          targetId: client.id,
          metadata: { clientId: params.client_id, scopes },
        },
        meta,
      );
    });
    back.searchParams.set('code', code);
    return { redirectTo: back.toString() };
  }

  async token(body: Record<string, unknown>, meta: RequestMeta): Promise<TokenResponse> {
    const str = (k: string) => {
      const v = body[k];
      return typeof v === 'string' && v.length <= 2000 ? v : undefined;
    };
    const clientId = str('client_id');
    if (!clientId) throw new OAuthError('invalid_request', 'client_id is required.');
    const grantType = str('grant_type');
    if (grantType === 'authorization_code') return this.exchangeCode(clientId, str, meta);
    if (grantType === 'refresh_token') return this.refresh(clientId, str, meta);
    throw new OAuthError('unsupported_grant_type', 'Unsupported grant_type.');
  }

  private async exchangeCode(
    clientId: string,
    str: (k: string) => string | undefined,
    meta: RequestMeta,
  ): Promise<TokenResponse> {
    const code = str('code');
    const verifier = str('code_verifier');
    const redirectUri = str('redirect_uri');
    if (!code || !verifier || !redirectUri)
      throw new OAuthError('invalid_request', 'code, code_verifier and redirect_uri are required.');
    if (!/^[A-Za-z0-9._~-]{43,128}$/.test(verifier))
      throw new OAuthError('invalid_request', 'Malformed code_verifier.');
    const result = await this.db.tx({}, async (tx): Promise<TokenResponse | OAuthError> => {
      await scope(tx, { 'app.oauth_code_hash': sha256(code) });
      // Single use: the conditional UPDATE is the atomic claim (concurrent exchanges lose).
      const [row] = await tx
        .update(oauthCodes)
        .set({ usedAt: new Date() })
        .where(and(eq(oauthCodes.codeHash, sha256(code)), isNull(oauthCodes.usedAt)))
        .returning();
      if (!row) {
        const [replayed] = await tx
          .select({ familyId: oauthCodes.familyId })
          .from(oauthCodes)
          .where(eq(oauthCodes.codeHash, sha256(code)));
        // RFC 6819 §4.4.1.1: a replayed code revokes everything issued from it.
        if (replayed) await this.revokeFamilyTx(tx, replayed.familyId);
        return new OAuthError('invalid_grant', 'Invalid or already used authorization code.');
      }
      if (row.expiresAt < new Date()) return new OAuthError('invalid_grant', 'Code expired.');
      if (row.clientId !== clientId || row.redirectUri !== redirectUri)
        return new OAuthError('invalid_grant', 'Code was issued to another client or redirect.');
      const resource = str('resource');
      if (resource !== undefined && resource !== row.resource)
        return new OAuthError('invalid_target', 'resource does not match the authorization.');
      const challenge = createHash('sha256').update(verifier).digest('base64url');
      if (challenge !== row.codeChallenge)
        return new OAuthError('invalid_grant', 'PKCE verification failed.');
      return this.issue(tx, row, row.scopes as McpScope[], meta, 'oauth.token_issued');
    });
    if (result instanceof OAuthError) throw result; // committed: replay revocation persists
    return result;
  }

  private async refresh(
    clientId: string,
    str: (k: string) => string | undefined,
    meta: RequestMeta,
  ): Promise<TokenResponse> {
    const token = str('refresh_token');
    if (!token) throw new OAuthError('invalid_request', 'refresh_token is required.');
    const result = await this.db.tx({}, async (tx): Promise<TokenResponse | OAuthError> => {
      await scope(tx, { 'app.oauth_token_hash': sha256(token) });
      const [row] = await tx
        .select()
        .from(oauthTokens)
        .where(and(eq(oauthTokens.tokenHash, sha256(token)), eq(oauthTokens.kind, 'refresh')));
      if (!row) return new OAuthError('invalid_grant', 'Unknown refresh token.');
      if (row.clientId !== clientId)
        return new OAuthError('invalid_grant', 'Token was issued to another client.');
      // Rotation: atomically retire the presented token; a second use of it is token theft.
      const [claimed] = await tx
        .update(oauthTokens)
        .set({ revokedAt: new Date() })
        .where(and(eq(oauthTokens.id, row.id), isNull(oauthTokens.revokedAt)))
        .returning({ id: oauthTokens.id });
      if (!claimed) {
        await this.revokeFamilyTx(tx, row.familyId);
        await this.auditGrant(tx, row, 'oauth.refresh_reuse', meta);
        return new OAuthError('invalid_grant', 'Refresh token reuse detected; grant revoked.');
      }
      if (row.expiresAt < new Date()) return new OAuthError('invalid_grant', 'Token expired.');
      const requested = str('scope');
      let scopes = row.scopes as McpScope[];
      if (requested !== undefined) {
        const narrowed = parseMcpScopes(requested);
        if (!narrowed || narrowed.some((s) => !scopes.includes(s)))
          return new OAuthError('invalid_scope', 'Scope exceeds the original grant.');
        scopes = narrowed;
      }
      const resource = str('resource');
      if (resource !== undefined && resource !== row.resource)
        return new OAuthError('invalid_target', 'resource does not match the grant.');
      return this.issue(tx, row, scopes, meta, 'oauth.token_refreshed');
    });
    if (result instanceof OAuthError) throw result; // committed: revocations persist
    return result;
  }

  private async issue(
    tx: Tx,
    grant: {
      familyId: string;
      clientId: string;
      userId: string;
      companyId: string;
      resource: string;
    },
    scopes: McpScope[],
    meta: RequestMeta,
    action: string,
  ): Promise<TokenResponse | OAuthError> {
    // Membership and role are re-checked on every issuance; removed members get nothing.
    // This transaction starts without tenant context: scope it to the grant for RLS.
    await scope(tx, { 'app.company_id': grant.companyId, 'app.user_id': grant.userId });
    const [m] = await tx
      .select({ role: memberships.role, status: users.status })
      .from(memberships)
      .innerJoin(users, eq(users.id, memberships.userId))
      .where(and(eq(memberships.userId, grant.userId), eq(memberships.companyId, grant.companyId)));
    if (
      !m ||
      m.status !== 'active' ||
      !ROLE_PERMISSIONS[m.role as Role].includes(Permission.AI_USE)
    ) {
      await this.revokeFamilyTx(tx, grant.familyId);
      return new OAuthError('invalid_grant', 'The user no longer has access to this company.');
    }
    const access = generateToken();
    const refresh = generateToken();
    const base = {
      familyId: grant.familyId,
      clientId: grant.clientId,
      userId: grant.userId,
      companyId: grant.companyId,
      scopes,
      resource: grant.resource,
    };
    await tx.insert(oauthTokens).values([
      {
        ...base,
        kind: 'access',
        tokenHash: sha256(access),
        expiresAt: new Date(Date.now() + OAUTH_ACCESS_TOKEN_MINUTES * 60_000),
      },
      {
        ...base,
        kind: 'refresh',
        tokenHash: sha256(refresh),
        expiresAt: new Date(Date.now() + OAUTH_REFRESH_TOKEN_DAYS * 86_400_000),
      },
    ]);
    await this.auditGrant(tx, base, action, meta);
    return {
      access_token: access,
      token_type: 'Bearer',
      expires_in: OAUTH_ACCESS_TOKEN_MINUTES * 60,
      refresh_token: refresh,
      scope: scopes.join(' '),
    };
  }

  /** RFC 7009: always succeeds for unknown tokens; revokes the whole grant family. */
  async revoke(token: string, clientId: string | undefined, meta: RequestMeta): Promise<void> {
    if (token.length > 200) return;
    await this.db.tx({}, async (tx) => {
      await scope(tx, { 'app.oauth_token_hash': sha256(token) });
      const [row] = await tx
        .select()
        .from(oauthTokens)
        .where(eq(oauthTokens.tokenHash, sha256(token)));
      if (!row || (clientId !== undefined && row.clientId !== clientId)) return;
      await this.revokeFamilyTx(tx, row.familyId);
      await this.auditGrant(tx, row, 'oauth.revoke', meta);
    });
  }

  /** Bearer validation for the MCP endpoint. Returns null for unknown/expired/revoked tokens. */
  async validateAccess(token: string): Promise<BearerGrant | null> {
    if (token.length < 20 || token.length > 200) return null;
    return this.db.tx({}, async (tx) => {
      await scope(tx, { 'app.oauth_token_hash': sha256(token) });
      const [found] = await tx
        .select({ token: oauthTokens, user: users })
        .from(oauthTokens)
        .innerJoin(users, eq(users.id, oauthTokens.userId))
        .where(
          and(
            eq(oauthTokens.tokenHash, sha256(token)),
            eq(oauthTokens.kind, 'access'),
            isNull(oauthTokens.revokedAt),
            gt(oauthTokens.expiresAt, new Date()),
          ),
        );
      if (!found || found.user.status !== 'active') return null;
      const row = found.token;
      const u = found.user;
      await tx
        .update(oauthTokens)
        .set({ lastUsedAt: new Date() })
        .where(eq(oauthTokens.id, row.id));
      return {
        user: {
          email: u.email,
          displayName: u.displayName,
          locale: u.locale,
          isPlatformAdmin: u.isPlatformAdmin,
          emailVerified: u.emailVerifiedAt !== null,
          mfaEnabled: u.mfaEnabledAt !== null,
        },
        tokenId: row.id,
        familyId: row.familyId,
        clientId: row.clientId,
        userId: row.userId,
        companyId: row.companyId,
        scopes: row.scopes as McpScope[],
        resource: row.resource,
        expiresAt: row.expiresAt,
      };
    });
  }

  /** The signed-in user's active grants ("connected apps"). */
  async grants(userId: string): Promise<OAuthGrantView[]> {
    const rows = await this.db.tx({ userId }, (tx) =>
      tx
        .select({
          familyId: oauthTokens.familyId,
          clientName: oauthClients.name,
          companyId: oauthTokens.companyId,
          companyName: companies.name,
          scopes: oauthTokens.scopes,
          createdAt: sql<Date>`min(${oauthTokens.createdAt})`,
          lastUsedAt: sql<Date | null>`max(${oauthTokens.lastUsedAt})`,
        })
        .from(oauthTokens)
        .innerJoin(oauthClients, eq(oauthClients.clientId, oauthTokens.clientId))
        .innerJoin(companies, eq(companies.id, oauthTokens.companyId))
        .where(
          and(
            eq(oauthTokens.userId, userId),
            isNull(oauthTokens.revokedAt),
            gt(oauthTokens.expiresAt, new Date()),
          ),
        )
        .groupBy(
          oauthTokens.familyId,
          oauthClients.name,
          oauthTokens.companyId,
          companies.name,
          oauthTokens.scopes,
        )
        .orderBy(desc(sql`min(${oauthTokens.createdAt})`)),
    );
    return rows.map((r) => ({
      ...r,
      scopes: r.scopes as McpScope[],
      createdAt: new Date(r.createdAt).toISOString(),
      lastUsedAt: r.lastUsedAt ? new Date(r.lastUsedAt).toISOString() : null,
    }));
  }

  async revokeGrant(userId: string, familyId: string, meta: RequestMeta): Promise<void> {
    await this.db.tx({ userId }, async (tx) => {
      const [row] = await tx
        .select()
        .from(oauthTokens)
        .where(and(eq(oauthTokens.familyId, familyId), eq(oauthTokens.userId, userId)))
        .limit(1);
      if (!row) throw new AppException(ErrorCode.NOT_FOUND, 'Connected app not found.');
      await this.revokeFamilyTx(tx, familyId);
      await this.auditGrant(tx, row, 'oauth.revoke', meta);
    });
  }

  private target(params: OAuthAuthorizeParams): { companyId: string; scopes: McpScope[] } {
    const companyId = this.companyFromResource(params.resource);
    if (!companyId)
      throw new OAuthError('invalid_target', 'resource must be a company MCP endpoint URL.');
    const scopes = parseMcpScopes(params.scope);
    if (!scopes) throw new OAuthError('invalid_scope', 'Unknown scope requested.');
    return { companyId, scopes };
  }

  /** Same policies as PermissionGuard: membership with ai:use, verified email, MFA rules. */
  private async member(auth: AuthContext, companyId: string) {
    if (requireEmailVerification(this.env) && !auth.emailVerified)
      throw new AppException(ErrorCode.EMAIL_NOT_VERIFIED, 'Confirm your email address first.');
    const [m] = await this.db.tx({ userId: auth.userId }, (tx) =>
      tx
        .select({ role: memberships.role, requireMfa: companies.requireMfa, name: companies.name })
        .from(memberships)
        .innerJoin(companies, eq(companies.id, memberships.companyId))
        .where(and(eq(memberships.companyId, companyId), eq(memberships.userId, auth.userId))),
    );
    if (!m)
      throw new AppException(
        ErrorCode.TENANT_ACCESS_DENIED,
        'You are not a member of this company.',
      );
    const role = m.role as Role;
    if (
      !auth.mfaEnabled &&
      (m.requireMfa || (role === 'company_owner' && enforcePrivilegedMfa(this.env)))
    )
      throw new AppException(ErrorCode.MFA_REQUIRED, 'Set up two-factor authentication first.');
    if (!ROLE_PERMISSIONS[role].includes(Permission.AI_USE))
      throw new AppException(ErrorCode.FORBIDDEN, 'Your role cannot use AI tools.');
    return { role, companyName: m.name };
  }

  private async revokeFamilyTx(tx: Tx, familyId: string): Promise<void> {
    await scope(tx, { 'app.oauth_family_id': familyId });
    await tx
      .update(oauthTokens)
      .set({ revokedAt: new Date() })
      .where(and(eq(oauthTokens.familyId, familyId), isNull(oauthTokens.revokedAt)));
  }

  private async auditGrant(
    tx: Tx,
    grant: { companyId: string; userId: string; clientId: string; familyId: string },
    action: string,
    meta: RequestMeta,
  ): Promise<void> {
    // Global tx: set the tenant context for this audit row so the RLS insert policy applies.
    await scope(tx, { 'app.company_id': grant.companyId });
    await this.audit.record(
      tx,
      {
        action,
        companyId: grant.companyId,
        actorUserId: grant.userId,
        targetType: 'oauth_grant',
        targetId: grant.familyId,
        metadata: { clientId: grant.clientId },
      },
      meta,
    );
  }
}

/** Transaction-local settings read by the OAuth RLS policies (migration 0015). */
async function scope(tx: Tx, vars: Record<string, string>): Promise<void> {
  for (const [k, v] of Object.entries(vars))
    await tx.execute(sql`SELECT set_config(${k}, ${v}, true)`);
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
