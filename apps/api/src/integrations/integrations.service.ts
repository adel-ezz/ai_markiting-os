import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { and, asc, desc, eq, gte, isNull, lte, lt, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  adCreateSchema,
  adSetCreateSchema,
  ErrorCode,
  Permission,
  type AdCreate,
  type AdEntityView,
  type AdSetCreate,
  type ConnectionSettings,
  type AccountLimits,
  reverseOf,
  type AdAction,
  type AdChangeView,
  type AdConnectionView,
  type AdInsightRow,
  type AdPlatform,
  type InsightsRange,
  type LeadHookCreated,
} from '@amos/shared';
import { AppException } from '../common/errors/app.exception.js';
import type { RequestMeta } from '../common/http/request-meta.js';
import { AuditService } from '../audit/audit.service.js';
import { CompaniesService } from '../companies/companies.service.js';
import { ENV, type Env } from '../config/env.js';
import { Db, type Tx } from '../database/db.service.js';
import {
  adChanges,
  adConnections,
  adInsights,
  adLevelInsights,
  adSetInsights,
  oauthStates,
} from '../database/schema/index.js';
import { SecretVault } from '../security/secret-vault.service.js';
import { ApprovalsService } from '../approvals/approvals.service.js';
import { AssetsService } from '../assets/assets.service.js';
import { CrmService } from '../crm/crm.service.js';
import { LeadHooksService } from '../crm/lead-hooks.service.js';
import { JobsService, type Job } from '../jobs/jobs.service.js';
import { ResourcesService } from '../resources/resources.service.js';
import { ToolExecutor } from '../ai/tools/tool-executor.js';
import { ToolRegistry } from '../ai/tools/tool-registry.js';
import type { ToolContext } from '../ai/tools/tool.types.js';
import type {
  AdLevelInsightRecord,
  AdPlatformAdapter,
  AdSetInsightRecord,
  EntityLevel,
  TokenSet,
} from './adapters/ad-platform.adapter.js';
import { AdPlatformRegistry } from './adapters/ad-platform.registry.js';
import { AdApiError } from './http/ad-http.js';
import type { SpendGuard } from './spend-guard.js';
import {
  codeChallengeS256,
  createCodeVerifier,
  createState,
  hashState,
  parseState,
} from './pkce.js';

export interface IntegrationActor {
  companyId: string;
  userId: string;
  permissions: readonly Permission[];
  meta: RequestMeta;
}

type ConnectionRow = typeof adConnections.$inferSelect;
interface StoredTokens {
  accessToken: string;
  refreshToken?: string;
}

const view = (r: ConnectionRow): AdConnectionView => ({
  id: r.id,
  platform: r.platform,
  mode: r.mode,
  status: r.status,
  accountId: r.accountId,
  accountName: r.accountName,
  currency: r.currency,
  scopes: r.scopes,
  tokenExpiresAt: r.tokenExpiresAt?.toISOString() ?? null,
  lastSyncAt: r.lastSyncAt?.toISOString() ?? null,
  lastError: r.lastError,
  identityId: r.identityId,
  autoSync: r.autoSync,
  lastLeadSyncAt: r.lastLeadSyncAt?.toISOString() ?? null,
  maxDailyBudget: r.maxDailyBudgetMicros === null ? null : r.maxDailyBudgetMicros / 1_000_000,
  createdAt: r.createdAt.toISOString(),
});

/** Account-level cap, checked before the company-level spend guard (both must pass). */
function assertAccountCap(row: ConnectionRow, dailyMicros: number) {
  if (row.maxDailyBudgetMicros !== null && dailyMicros > row.maxDailyBudgetMicros)
    throw new AppException(
      ErrorCode.SPEND_LIMIT_EXCEEDED,
      `Daily budget exceeds this ad account's limit of ${String(row.maxDailyBudgetMicros / 1_000_000)} ${row.currency}.`,
    );
}

/** Mock adapters throw plain errors for invalid tokens; live adapters throw typed errors. */
const isAuthFailure = (err: unknown) =>
  err instanceof AdApiError ? err.kind === 'auth' : !(err instanceof AppException);

/** Maps adapter errors to stable API errors without platform response bodies. */
export function toAppError(err: unknown): AppException {
  if (err instanceof AppException) return err;
  if (!(err instanceof AdApiError))
    return new AppException(ErrorCode.INTEGRATION_FAILED, 'The ad platform request failed.');
  if (err.userMessage) return new AppException(ErrorCode.VALIDATION_FAILED, err.userMessage);
  const code = err.platformCode ? ` (platform code ${err.platformCode})` : '';
  switch (err.kind) {
    case 'rate_limit':
      return new AppException(
        ErrorCode.RATE_LIMITED,
        'The ad platform rate limit was reached. Try again later.',
      );
    case 'permission':
      return new AppException(
        ErrorCode.INTEGRATION_FAILED,
        `The ad platform denied access to this object${code}.`,
      );
    case 'not_supported':
      return new AppException(ErrorCode.INTEGRATION_NOT_CONFIGURED, err.message);
    case 'invalid':
      return new AppException(
        ErrorCode.INTEGRATION_FAILED,
        `The ad platform rejected the request${code}.`,
      );
    case 'egress':
      return new AppException(
        ErrorCode.INTEGRATION_FAILED,
        'Outbound request blocked by the egress allow-list.',
      );
    default:
      return new AppException(
        ErrorCode.INTEGRATION_FAILED,
        'The ad platform is temporarily unavailable.',
      );
  }
}

export const AD_SYNC_JOB = 'ad_sync';

const tokenContext = (companyId: string, platform: string, accountId: string) =>
  `ad_connection:${companyId}:${platform}:${accountId}`;

/**
 * Ad-platform connections (ADR-0017): OAuth 2.0 authorization code + PKCE (S256) with a hashed,
 * single-use, user-bound, 10-minute state; tokens envelope-encrypted per connection; insights are
 * read-only; the only write operations are tools that always require an approved approval request.
 */
@Injectable()
export class IntegrationsService implements OnModuleInit {
  constructor(
    private readonly db: Db,
    private readonly audit: AuditService,
    private readonly vault: SecretVault,
    private readonly companies: CompaniesService,
    private readonly registry: AdPlatformRegistry,
    private readonly tools: ToolRegistry,
    private readonly executor: ToolExecutor,
    @Inject(ENV) private readonly env: Env,
    private readonly crm: CrmService,
    private readonly leadHooks: LeadHooksService,
    private readonly resources: ResourcesService,
    private readonly assets: AssetsService,
    private readonly jobs: JobsService,
    private readonly approvals: ApprovalsService,
  ) {}

  /**
   * Live ad-account writes that can start or raise spend stay disabled until the owner sets
   * AMOS_LIVE_AD_WRITES=true. Pausing only reduces spend and is always allowed.
   */
  private assertWritable(row: { mode: string }, spendReducing = false): void {
    if (row.mode === 'live' && !spendReducing && !this.env.AMOS_LIVE_AD_WRITES)
      throw new AppException(
        ErrorCode.LIVE_AD_WRITES_DISABLED,
        'Changes to live ad accounts are disabled on this installation.',
      );
  }

  private guard: SpendGuard | null = null;

  /** Registered by the financial controls. Until then every spend path is refused. */
  setSpendGuard(guard: SpendGuard): void {
    this.guard = guard;
  }

  private spendGuard(): SpendGuard {
    if (!this.guard)
      throw new AppException(ErrorCode.SPEND_LIMIT_EXCEEDED, 'Spend controls are unavailable.');
    return this.guard;
  }

  /** For campaign management: an active connection of this company (RLS-scoped). */
  async connectionInfo(actor: { companyId: string; userId: string }, id: string) {
    const row = await this.db.tx(actor, (tx) => this.find(tx, actor.companyId, id));
    if (row.status !== 'active')
      throw new AppException(ErrorCode.CONFLICT, 'This ad account connection is not active.');
    return { platform: row.platform, currency: row.currency, mode: row.mode };
  }

  /** Creates a campaign on the platform in the PAUSED state (no spend). */
  async createExternalCampaign(
    actor: { companyId: string; userId: string },
    connectionId: string,
    spec: { name: string; objective: string; dailyBudgetMicros: number },
  ): Promise<string> {
    const row = await this.db.tx(actor, (tx) => this.find(tx, actor.companyId, connectionId));
    this.assertWritable(row);
    const adapter = await this.registry.get(row.platform, row.mode);
    const out = await this.withToken(actor, row, (t) =>
      adapter.createCampaign(t, row.accountId, spec),
    );
    return out.externalId;
  }

  /**
   * Sets a platform campaign's status. Callers activating a campaign must do so inside the spend
   * guard (`SpendGuard.guarded`) so the emergency stop is honoured.
   */
  async setExternalStatus(
    actor: { companyId: string; userId: string },
    connectionId: string,
    externalId: string,
    status: 'paused' | 'active',
  ): Promise<void> {
    const row = await this.db.tx(actor, (tx) => this.find(tx, actor.companyId, connectionId));
    this.assertWritable(row, status === 'paused');
    const adapter = await this.registry.get(row.platform, row.mode);
    const before = await this.readBefore(actor, row, adapter, 'campaign', externalId);
    const result = await this.withToken(actor, row, (t) =>
      adapter.setStatus(t, row.accountId, { level: 'campaign', id: externalId }, status),
    );
    await this.logChange(actor, row, adapter, {
      level: 'campaign',
      entityId: externalId,
      change: { status },
      before,
      applied: result.applied,
    });
  }

  /** The entity's status and budget before a change, for rollback; null when unreadable. */
  private async readBefore(
    actor: { companyId: string; userId: string },
    row: ConnectionRow,
    adapter: AdPlatformAdapter,
    level: EntityLevel,
    id: string,
  ): Promise<{ name: string; status: string; dailyBudget: number | null } | null> {
    try {
      const all = await this.withToken(actor, row, (t) => adapter.structure(t, row.accountId));
      const e = all.find((x) => x.level === level && x.id === id);
      return e
        ? {
            name: e.name.slice(0, 300),
            status: e.status,
            dailyBudget: e.dailyBudgetMicros === null ? null : e.dailyBudgetMicros / 1_000_000,
          }
        : null;
    } catch {
      return null; // the change still proceeds; rollback then needs the previous value by hand
    }
  }

  /** Records an applied platform change (ADR-0035); links a rollback to the change it reverts. */
  private async logChange(
    actor: { companyId: string; userId: string },
    row: ConnectionRow,
    adapter: AdPlatformAdapter,
    c: {
      level: EntityLevel;
      entityId: string;
      change: { status?: 'paused' | 'active'; dailyBudget?: number };
      before: { name: string; status: string; dailyBudget: number | null } | null;
      applied: boolean;
      approvalId?: string | undefined;
    },
  ): Promise<void> {
    await this.db.tx(actor, async (tx) => {
      const [origin] = c.approvalId
        ? await tx
            .select({ id: adChanges.id })
            .from(adChanges)
            .where(
              and(
                eq(adChanges.companyId, actor.companyId),
                eq(adChanges.rollbackApprovalId, c.approvalId),
              ),
            )
        : [];
      await tx.insert(adChanges).values({
        companyId: actor.companyId,
        connectionId: row.id,
        platform: row.platform,
        mock: adapter.mode === 'mock',
        level: c.level,
        entityId: c.entityId.slice(0, 120),
        entityName: c.before?.name ?? '',
        change: c.change,
        before: c.before ? { status: c.before.status, dailyBudget: c.before.dailyBudget } : null,
        applied: c.applied,
        approvalId: c.approvalId ?? null,
        appliedBy: actor.userId || null,
        rollbackOf: origin?.id ?? null,
      });
    });
  }

  onModuleInit(): void {
    const ref = { connectionId: z.uuid(), campaignId: z.string().trim().min(1).max(100) };
    this.tools.register({
      name: 'ads_set_campaign_status',
      description:
        'Pause or resume a campaign on a connected ad platform. Always requires human approval.',
      input: z.strictObject({
        ...ref,
        status: z.enum(['paused', 'active']),
        level: z.enum(['campaign', 'ad_set', 'ad']).optional(),
      }),
      permission: Permission.CAMPAIGNS_MANAGE,
      risk: 'sensitive',
      run: (ctx, i) =>
        this.applyWrite(
          ctx,
          i as {
            connectionId: string;
            campaignId: string;
            status: 'paused' | 'active';
            level?: 'campaign' | 'ad_set' | 'ad';
          },
        ),
    });
    this.tools.register({
      name: 'ads_set_daily_budget',
      description:
        'Change a campaign daily budget on a connected ad platform (spend). Always requires approval by a spend approver.',
      input: z.strictObject({ ...ref, dailyBudget: z.number().positive().max(1_000_000) }),
      permission: Permission.SPEND_APPROVE,
      risk: 'sensitive',
      run: (ctx, i) =>
        this.applyWrite(
          ctx,
          i as { connectionId: string; campaignId: string; dailyBudget: number },
        ),
    });
    this.tools.register({
      name: 'ads_create_ad_set',
      description:
        'Create a PAUSED ad set (ad group / ad squad) on a connected ad platform. Always requires approval by a spend approver.',
      input: z.strictObject({ connectionId: z.uuid(), ...adSetCreateSchema.shape }),
      permission: Permission.SPEND_APPROVE,
      risk: 'sensitive',
      run: (ctx, i) => this.applyCreateAdSet(ctx, i as AdSetCreate & { connectionId: string }),
    });
    this.tools.register({
      name: 'ads_create_ad',
      description:
        'Create a PAUSED ad from an approved creative with an image on a connected ad platform. Always requires human approval.',
      input: z.strictObject({ connectionId: z.uuid(), ...adCreateSchema.shape }),
      permission: Permission.CAMPAIGNS_MANAGE,
      risk: 'sensitive',
      run: (ctx, i) => this.applyCreateAd(ctx, i as AdCreate & { connectionId: string }),
    });
    this.jobs.register(AD_SYNC_JOB, (job) => this.runAutoSync(job));
  }

  platforms() {
    return this.registry.list();
  }

  async start(actor: IntegrationActor, platform: AdPlatform): Promise<{ authorizeUrl: string }> {
    const adapter = await this.registry.get(platform, await this.registry.modeFor(platform));
    const state = createState(actor.companyId);
    const stateHash = hashState(state);
    const verifier = createCodeVerifier();
    const sealed = this.vault.encrypt(verifier, `oauth_state:${actor.companyId}:${stateHash}`);
    await this.db.tx({ companyId: actor.companyId, userId: actor.userId }, async (tx) => {
      await tx
        .delete(oauthStates)
        .where(
          and(eq(oauthStates.companyId, actor.companyId), lt(oauthStates.expiresAt, sql`now()`)),
        );
      await tx.insert(oauthStates).values({
        companyId: actor.companyId,
        userId: actor.userId,
        platform,
        stateHash,
        verifierKeyVersion: sealed.keyVersion,
        verifierWrappedKey: sealed.wrappedKey,
        verifierCiphertext: sealed.ciphertext,
        expiresAt: sql`now() + interval '10 minutes'`,
      });
      await this.audit.record(
        tx,
        {
          action: 'integration.oauth_start',
          companyId: actor.companyId,
          actorUserId: actor.userId || null,
          targetType: 'ad_platform',
          targetId: platform,
          metadata: { mode: adapter.mode },
        },
        actor.meta,
      );
    });
    return {
      authorizeUrl: adapter.authorizeUrl({
        state,
        codeChallenge: codeChallengeS256(verifier),
        redirectUri: this.registry.redirectUri,
      }),
    };
  }

  /**
   * OAuth callback. Fails closed: unknown/expired/reused state, a different user, or a user who
   * lost `integrations:manage` all end without a connection. Returns where to send the browser.
   */
  async complete(
    userId: string,
    meta: RequestMeta,
    q: { state?: string | undefined; code?: string | undefined; error?: string | undefined },
  ): Promise<{ companyId: string | null; result: 'connected' | 'denied' | 'failed' | 'invalid' }> {
    const parsed = q.state ? parseState(q.state) : null;
    if (!parsed || !q.state) return { companyId: null, result: 'invalid' };
    const { companyId } = parsed;
    const perms = await this.companies.currentPermissions(companyId, userId);
    if (!perms.includes(Permission.INTEGRATIONS_MANAGE))
      return { companyId: null, result: 'invalid' };
    const actor = { companyId, userId };
    const [row] = await this.db.tx(actor, (tx) =>
      tx
        .update(oauthStates)
        .set({ consumedAt: sql`now()` })
        .where(
          and(
            eq(oauthStates.stateHash, hashState(q.state ?? '')),
            eq(oauthStates.userId, userId),
            isNull(oauthStates.consumedAt),
            gte(oauthStates.expiresAt, sql`now()`),
          ),
        )
        .returning(),
    );
    if (!row) return { companyId: null, result: 'invalid' };
    const fail = async (result: 'denied' | 'failed', reason: string) => {
      await this.db.tx(actor, (tx) =>
        this.audit.record(
          tx,
          {
            action: 'integration.connect',
            companyId,
            actorUserId: userId,
            targetType: 'ad_platform',
            targetId: row.platform,
            outcome: 'failure',
            metadata: { reason },
          },
          meta,
        ),
      );
      return { companyId, result };
    };
    if (q.error || !q.code) return fail('denied', q.error ? 'access_denied' : 'missing_code');
    const adapter = await this.registry.get(
      row.platform,
      await this.registry.modeFor(row.platform),
    );
    const verifier = this.vault.decrypt(
      {
        keyVersion: row.verifierKeyVersion,
        wrappedKey: row.verifierWrappedKey,
        ciphertext: row.verifierCiphertext,
      },
      `oauth_state:${companyId}:${row.stateHash}`,
    );
    let tokens: TokenSet;
    let accounts;
    try {
      tokens = await adapter.exchangeCode({
        code: q.code,
        codeVerifier: verifier,
        redirectUri: this.registry.redirectUri,
      });
      accounts = await adapter.accounts(tokens.accessToken);
    } catch {
      return fail('failed', 'token_exchange_failed');
    }
    await this.db.tx(actor, async (tx) => {
      for (const account of accounts) {
        const sealed = this.sealTokens(companyId, adapter.platform, account.id, tokens);
        const values = {
          mode: adapter.mode,
          status: 'active' as const,
          accountName: account.name.slice(0, 200),
          currency: account.currency.slice(0, 3),
          scopes: tokens.scopes,
          ...sealed,
          tokenExpiresAt: tokens.expiresInSec
            ? new Date(Date.now() + tokens.expiresInSec * 1000)
            : null,
          lastError: '',
        };
        const [saved] = await tx
          .insert(adConnections)
          .values({
            companyId,
            platform: adapter.platform,
            accountId: account.id,
            createdBy: userId,
            ...values,
          })
          .onConflictDoUpdate({
            target: [adConnections.companyId, adConnections.platform, adConnections.accountId],
            set: { ...values, updatedAt: sql`now()` },
          })
          .returning({
            id: adConnections.id,
            companyId: adConnections.companyId,
            autoSync: adConnections.autoSync,
          });
        if (saved?.autoSync) await this.scheduleSync(tx, saved, 1);
      }
      await this.audit.record(
        tx,
        {
          action: 'integration.connect',
          companyId,
          actorUserId: userId,
          targetType: 'ad_platform',
          targetId: adapter.platform,
          metadata: { mode: adapter.mode, accounts: accounts.length, scopes: tokens.scopes },
        },
        meta,
      );
    });
    return { companyId, result: 'connected' };
  }

  private sealTokens(companyId: string, platform: string, accountId: string, t: TokenSet) {
    const stored: StoredTokens = {
      accessToken: t.accessToken,
      ...(t.refreshToken ? { refreshToken: t.refreshToken } : {}),
    };
    const s = this.vault.encrypt(
      JSON.stringify(stored),
      tokenContext(companyId, platform, accountId),
    );
    return {
      tokenKeyVersion: s.keyVersion,
      tokenWrappedKey: s.wrappedKey,
      tokenCiphertext: s.ciphertext,
    };
  }

  private openTokens(r: ConnectionRow): StoredTokens {
    return JSON.parse(
      this.vault.decrypt(
        {
          keyVersion: r.tokenKeyVersion,
          wrappedKey: r.tokenWrappedKey,
          ciphertext: r.tokenCiphertext,
        },
        tokenContext(r.companyId, r.platform, r.accountId),
      ),
    ) as StoredTokens;
  }

  async list(actor: { companyId: string; userId: string }): Promise<AdConnectionView[]> {
    const rows = await this.db.tx(actor, (tx) =>
      tx
        .select()
        .from(adConnections)
        .where(eq(adConnections.companyId, actor.companyId))
        .orderBy(asc(adConnections.createdAt)),
    );
    return rows.map(view);
  }

  private async find(tx: Tx, companyId: string, id: string): Promise<ConnectionRow> {
    const [row] = await tx
      .select()
      .from(adConnections)
      .where(and(eq(adConnections.id, id), eq(adConnections.companyId, companyId)))
      .limit(1);
    if (!row) throw new AppException(ErrorCode.NOT_FOUND, 'Connection not found.');
    return row;
  }

  async disconnect(actor: IntegrationActor, id: string): Promise<void> {
    await this.db.tx(actor, async (tx) => {
      const row = await this.find(tx, actor.companyId, id);
      // Tokens are destroyed, not just flagged; synced history is kept for reporting.
      await tx
        .update(adConnections)
        .set({
          status: 'revoked',
          tokenKeyVersion: 0,
          tokenWrappedKey: Buffer.alloc(0),
          tokenCiphertext: Buffer.alloc(0),
          tokenExpiresAt: null,
          updatedAt: sql`now()`,
        })
        .where(eq(adConnections.id, row.id));
      await this.audit.record(
        tx,
        {
          action: 'integration.disconnect',
          companyId: actor.companyId,
          actorUserId: actor.userId || null,
          targetType: 'ad_connection',
          targetId: row.id,
          metadata: { platform: row.platform },
        },
        actor.meta,
      );
    });
  }

  /** In-flight refreshes per connection, so parallel calls share one refresh (rotating tokens). */
  private readonly refreshing = new Map<string, Promise<string>>();

  /** Returns a usable access token, refreshing it (and re-encrypting) when due or rejected. */
  private async token(
    actor: { companyId: string; userId: string },
    row: ConnectionRow,
    force = false,
  ): Promise<string> {
    if (row.status === 'revoked')
      throw new AppException(ErrorCode.CONFLICT, 'This connection was disconnected.');
    const adapter = await this.registry.get(row.platform, row.mode);
    const stored = this.openTokens(row);
    const windowMs = (adapter.refreshBeforeSec ?? 60) * 1000;
    const due = row.tokenExpiresAt !== null && row.tokenExpiresAt.getTime() < Date.now() + windowMs;
    if (!force && !due) return stored.accessToken;
    if (!stored.refreshToken) {
      if (!force && row.tokenExpiresAt && row.tokenExpiresAt.getTime() > Date.now())
        return stored.accessToken;
      throw new AdApiError(row.platform, 'auth');
    }
    const pending = this.refreshing.get(row.id);
    if (pending) return pending;
    const run = (async () => {
      let fresh: TokenSet;
      try {
        fresh = await adapter.refresh(stored.refreshToken ?? '');
      } catch (err) {
        if (err instanceof AdApiError && (err.kind === 'rate_limit' || err.kind === 'transient'))
          throw err;
        throw new AdApiError(row.platform, 'auth'); // refresh token revoked/expired: reconnect
      }
      const tokens: TokenSet = {
        ...fresh,
        ...(fresh.refreshToken || stored.refreshToken
          ? { refreshToken: fresh.refreshToken ?? stored.refreshToken ?? '' }
          : {}),
      };
      const expiresAt = tokens.expiresInSec
        ? new Date(Date.now() + tokens.expiresInSec * 1000)
        : null;
      const sealed = this.sealTokens(row.companyId, row.platform, row.accountId, tokens);
      await this.db.tx(actor, (tx) =>
        tx
          .update(adConnections)
          .set({ ...sealed, tokenExpiresAt: expiresAt, updatedAt: sql`now()` })
          .where(eq(adConnections.id, row.id)),
      );
      Object.assign(row, sealed, { tokenExpiresAt: expiresAt });
      return tokens.accessToken;
    })();
    this.refreshing.set(row.id, run);
    try {
      return await run;
    } finally {
      this.refreshing.delete(row.id);
    }
  }

  /**
   * Runs a platform call with a valid token. Only authentication failures trigger one forced
   * refresh and retry; a second auth failure marks the connection as needing reconnection.
   * Rate limits and transient errors were already retried by the HTTP client.
   */
  private async withToken<T>(
    actor: { companyId: string; userId: string },
    row: ConnectionRow,
    fn: (token: string) => Promise<T>,
  ): Promise<T> {
    try {
      return await fn(await this.token(actor, row));
    } catch (err) {
      if (!isAuthFailure(err)) throw toAppError(err);
      try {
        return await fn(await this.token(actor, row, true));
      } catch (retryErr) {
        if (!isAuthFailure(retryErr)) throw toAppError(retryErr);
        await this.db.tx(actor, (tx) =>
          tx
            .update(adConnections)
            .set({
              status: 'error',
              lastError: 'The platform rejected the saved authorization. Reconnect this account.',
              updatedAt: sql`now()`,
            })
            .where(eq(adConnections.id, row.id)),
        );
        throw new AppException(ErrorCode.INTEGRATION_FAILED, 'Reconnect this ad account.');
      }
    }
  }

  async sync(actor: IntegrationActor, id: string, range: InsightsRange): Promise<{ rows: number }> {
    const row = await this.db.tx(actor, (tx) => this.find(tx, actor.companyId, id));
    const adapter = await this.registry.get(row.platform, row.mode);
    const records = await this.withToken(actor, row, (t) =>
      adapter.insights(t, row.accountId, range),
    );
    const fetchAds = adapter.adInsights?.bind(adapter);
    const adRecords: AdLevelInsightRecord[] = fetchAds
      ? await this.withToken(actor, row, (t) => fetchAds(t, row.accountId, range))
      : [];
    const fetchAdSets = adapter.adSetInsights?.bind(adapter);
    const adSetRecords: AdSetInsightRecord[] = fetchAdSets
      ? await this.withToken(actor, row, (t) => fetchAdSets(t, row.accountId, range))
      : [];
    await this.db.tx(actor, async (tx) => {
      for (const r of adSetRecords) {
        const values = {
          ...r,
          campaignName: r.campaignName.slice(0, 300),
          adSetId: r.adSetId.slice(0, 120),
          adSetName: r.adSetName.slice(0, 300),
          objective: r.objective.slice(0, 40),
        };
        await tx
          .insert(adSetInsights)
          .values({
            companyId: actor.companyId,
            connectionId: row.id,
            platform: row.platform,
            mock: adapter.mode === 'mock',
            currency: row.currency,
            ...values,
          })
          .onConflictDoUpdate({
            target: [adSetInsights.connectionId, adSetInsights.adSetId, adSetInsights.day],
            set: { ...values, syncedAt: sql`now()` },
          });
      }
      for (const r of adRecords) {
        const values = {
          campaignId: r.campaignId.slice(0, 120),
          campaignName: r.campaignName.slice(0, 300),
          adSetId: r.adSetId.slice(0, 120),
          adId: r.adId.slice(0, 120),
          adName: r.adName.slice(0, 300),
          objective: r.objective.slice(0, 40),
          day: r.day,
          impressions: r.impressions,
          clicks: r.clicks,
          leads: r.leads,
          purchases: r.purchases,
          installs: r.installs,
          spendMicros: r.spendMicros,
          revenueMicros: r.revenueMicros,
        };
        await tx
          .insert(adLevelInsights)
          .values({
            companyId: actor.companyId,
            connectionId: row.id,
            platform: row.platform,
            mock: adapter.mode === 'mock',
            currency: row.currency,
            ...values,
          })
          .onConflictDoUpdate({
            target: [adLevelInsights.connectionId, adLevelInsights.adId, adLevelInsights.day],
            set: { ...values, syncedAt: sql`now()` },
          });
      }
      for (const r of records) {
        const values = {
          ...r,
          campaignName: r.campaignName.slice(0, 300),
          objective: r.objective.slice(0, 40),
        };
        await tx
          .insert(adInsights)
          .values({
            companyId: actor.companyId,
            connectionId: row.id,
            platform: row.platform,
            mock: adapter.mode === 'mock',
            currency: row.currency,
            ...values,
          })
          .onConflictDoUpdate({
            target: [adInsights.connectionId, adInsights.campaignId, adInsights.day],
            set: { ...values, syncedAt: sql`now()` },
          });
      }
      await tx
        .update(adConnections)
        .set({ status: 'active', lastSyncAt: sql`now()`, lastError: '', updatedAt: sql`now()` })
        .where(eq(adConnections.id, row.id));
      await this.audit.record(
        tx,
        {
          action: 'integration.sync',
          companyId: actor.companyId,
          actorUserId: actor.userId || null,
          targetType: 'ad_connection',
          targetId: row.id,
          metadata: {
            rows: records.length,
            adSetRows: adSetRecords.length,
            adRows: adRecords.length,
            ...range,
            mock: adapter.mode === 'mock',
          },
        },
        actor.meta,
      );
    });
    return { rows: records.length };
  }

  /** Daily ad-level insights in a range (creative fatigue, Phase 22). */
  adLevelInsights(actor: { companyId: string; userId: string }, q: { from: string; to: string }) {
    return this.db.tx(actor, (tx) =>
      tx
        .select()
        .from(adLevelInsights)
        .where(
          and(
            eq(adLevelInsights.companyId, actor.companyId),
            gte(adLevelInsights.day, q.from),
            lte(adLevelInsights.day, q.to),
          ),
        )
        .orderBy(asc(adLevelInsights.day), asc(adLevelInsights.adId))
        .limit(20_000),
    );
  }

  /** Applied platform changes, newest first, with what a rollback would request. */
  async changes(
    actor: { companyId: string; userId: string },
    limit = 100,
  ): Promise<AdChangeView[]> {
    const rows = await this.db.tx(actor, (tx) =>
      tx
        .select()
        .from(adChanges)
        .where(eq(adChanges.companyId, actor.companyId))
        .orderBy(desc(adChanges.createdAt), desc(adChanges.id))
        .limit(limit),
    );
    const st = await this.approvals.statuses(
      actor,
      rows.flatMap((r) => (r.rollbackApprovalId ? [r.rollbackApprovalId] : [])),
    );
    return rows.map((r) => this.changeView(r, st));
  }

  private changeView(r: typeof adChanges.$inferSelect, st: Map<string, string>): AdChangeView {
    const level = r.level as AdChangeView['level'];
    return {
      id: r.id,
      connectionId: r.connectionId,
      platform: r.platform as AdPlatform,
      mock: r.mock,
      level,
      entityId: r.entityId,
      entityName: r.entityName,
      change: r.change,
      before: r.before ?? null,
      applied: r.applied,
      approvalId: r.approvalId,
      rollbackOf: r.rollbackOf,
      rollback: r.rollbackApprovalId
        ? { approvalId: r.rollbackApprovalId, status: st.get(r.rollbackApprovalId) ?? 'unknown' }
        : null,
      reverse: reverseOf({ ...r, level, before: r.before ?? null }),
      createdAt: r.createdAt.toISOString(),
    };
  }

  /**
   * Requests the reverse of an applied change as a normal approval (spend guard, permissions and
   * the live-write gate apply when it executes). One open rollback request per change.
   */
  async rollback(actor: IntegrationActor, changeId: string) {
    const [row] = await this.db.tx(actor, (tx) =>
      tx
        .select()
        .from(adChanges)
        .where(and(eq(adChanges.id, changeId), eq(adChanges.companyId, actor.companyId))),
    );
    if (!row) throw new AppException(ErrorCode.NOT_FOUND, 'Change not found.');
    if (row.rollbackApprovalId) {
      const st = (await this.approvals.statuses(actor, [row.rollbackApprovalId])).get(
        row.rollbackApprovalId,
      );
      if (st === 'pending' || st === 'approved' || st === 'executed')
        throw new AppException(ErrorCode.CONFLICT, 'A rollback was already requested.');
    }
    const reverse = reverseOf({ ...row, level: row.level as AdChangeView['level'] });
    if ('unavailable' in reverse)
      throw new AppException(
        ErrorCode.CONFLICT,
        `This change cannot be rolled back (${reverse.unavailable}).`,
      );
    const outcome = await this.requestAction(actor, row.connectionId, reverse);
    await this.db.tx(actor, async (tx) => {
      await tx
        .update(adChanges)
        .set({ rollbackApprovalId: outcome.approvalId })
        .where(eq(adChanges.id, row.id));
      await this.audit.record(
        tx,
        {
          action: 'integration.rollback_request',
          companyId: actor.companyId,
          actorUserId: actor.userId,
          targetType: 'ad_change',
          targetId: row.id,
          metadata: { approvalId: outcome.approvalId, reverse },
        },
        actor.meta,
      );
    });
    return { approvalId: outcome.approvalId, reverse };
  }

  /** Daily ad-set insights in a range (audience analysis). */
  adSetInsights(actor: { companyId: string; userId: string }, q: { from: string; to: string }) {
    return this.db.tx(actor, (tx) =>
      tx
        .select()
        .from(adSetInsights)
        .where(
          and(
            eq(adSetInsights.companyId, actor.companyId),
            gte(adSetInsights.day, q.from),
            lte(adSetInsights.day, q.to),
          ),
        )
        .orderBy(asc(adSetInsights.day), asc(adSetInsights.adSetId))
        .limit(20_000),
    );
  }

  async insights(
    actor: { companyId: string; userId: string },
    q: { from: string; to: string; platform?: AdPlatform | undefined },
  ): Promise<AdInsightRow[]> {
    const rows = await this.db.tx(actor, (tx) =>
      tx
        .select()
        .from(adInsights)
        .where(
          and(
            eq(adInsights.companyId, actor.companyId),
            gte(adInsights.day, q.from),
            lte(adInsights.day, q.to),
            q.platform ? eq(adInsights.platform, q.platform) : undefined,
          ),
        )
        .orderBy(asc(adInsights.day), asc(adInsights.campaignId))
        .limit(10_000),
    );
    return rows.map((r) => ({
      connectionId: r.connectionId,
      platform: r.platform,
      mock: r.mock,
      campaignId: r.campaignId,
      campaignName: r.campaignName,
      objective: r.objective,
      day: r.day,
      currency: r.currency,
      impressions: r.impressions,
      reach: r.reach,
      clicks: r.clicks,
      landingPageViews: r.landingPageViews,
      engagements: r.engagements,
      videoViews: r.videoViews,
      thruplays: r.thruplays,
      leads: r.leads,
      purchases: r.purchases,
      installs: r.installs,
      spendMicros: r.spendMicros,
      revenueMicros: r.revenueMicros,
    }));
  }

  /** A person asks for a platform write. It never runs directly: it becomes an approval request. */
  async requestAction(
    actor: IntegrationActor,
    connectionId: string,
    action: AdAction,
    autonomyLevel = 0,
  ) {
    const row = await this.db.tx(actor, (tx) => this.find(tx, actor.companyId, connectionId));
    // Fail early (re-checked at execution): only pausing is allowed on live accounts by default.
    this.assertWritable(row, action.action === 'set_status' && action.status === 'paused');
    if (action.action === 'set_daily_budget')
      assertAccountCap(row, Math.round(action.dailyBudget * 1_000_000));
    const ctx: ToolContext = { ...actor, autonomyLevel, source: 'user' };
    const outcome =
      action.action === 'set_status'
        ? await this.executor.execute(
            ctx,
            'ads_set_campaign_status',
            {
              connectionId,
              campaignId: action.campaignId,
              status: action.status,
              ...(action.level ? { level: action.level } : {}),
            },
            'Requested from the integrations screen',
          )
        : await this.executor.execute(
            ctx,
            'ads_set_daily_budget',
            {
              connectionId,
              campaignId: action.campaignId,
              dailyBudget: action.dailyBudget,
            },
            'Requested from the integrations screen',
          );
    if (outcome.status === 'denied')
      throw new AppException(ErrorCode.FORBIDDEN, 'Your role does not allow this action.');
    if (outcome.status === 'conflict') throw new AppException(ErrorCode.CONFLICT, outcome.error);
    if (outcome.status !== 'approval_required')
      throw new AppException(
        ErrorCode.INTERNAL_ERROR,
        'The request could not be queued for approval.',
      );
    return outcome;
  }

  /** Executed only by the approval workflow (ToolExecutor with source 'approval'). */
  private async applyWrite(
    ctx: ToolContext,
    i: {
      connectionId: string;
      campaignId: string;
      status?: 'paused' | 'active';
      dailyBudget?: number;
      level?: 'campaign' | 'ad_set' | 'ad';
    },
  ) {
    if (ctx.source !== 'approval')
      throw new AppException(
        ErrorCode.APPROVAL_REQUIRED,
        'Platform changes require an approved request.',
      );
    const actor = { companyId: ctx.companyId, userId: ctx.userId };
    const row = await this.db.tx(actor, (tx) => this.find(tx, ctx.companyId, i.connectionId));
    this.assertWritable(row, i.status === 'paused');
    const adapter = await this.registry.get(row.platform, row.mode);
    const micros = Math.round((i.dailyBudget ?? 0) * 1_000_000);
    if (!i.status) assertAccountCap(row, micros);
    const level: EntityLevel = i.status ? (i.level ?? 'campaign') : 'campaign';
    const before = await this.readBefore(actor, row, adapter, level, i.campaignId);
    const call = () =>
      this.withToken(actor, row, (t) =>
        i.status
          ? adapter.setStatus(
              t,
              row.accountId,
              { level: i.level ?? 'campaign', id: i.campaignId },
              i.status,
            )
          : adapter.setDailyBudget(t, row.accountId, i.campaignId, micros),
      );
    // Pausing only reduces spend. Resuming and budget changes pass the financial controls
    // (emergency stop, per-campaign daily cap) under the company's spend lock.
    const result =
      i.status === 'paused'
        ? await call()
        : await this.spendGuard().guarded(
            actor,
            i.status === 'active'
              ? { kind: 'resume' }
              : { kind: 'daily', dailyMicros: micros, currency: row.currency },
            call,
          );
    await this.db.tx(actor, (tx) =>
      this.audit.record(
        tx,
        {
          action: 'integration.write',
          companyId: ctx.companyId,
          actorUserId: ctx.userId,
          targetType: i.level && i.level !== 'campaign' ? `ad_${i.level}` : 'ad_campaign',
          targetId: i.campaignId.slice(0, 100),
          metadata: {
            platform: row.platform,
            mode: adapter.mode,
            change: i.status ? { status: i.status } : { dailyBudget: i.dailyBudget },
            applied: result.applied,
          },
        },
        ctx.meta,
      ),
    );
    await this.logChange(actor, row, adapter, {
      level,
      entityId: i.campaignId,
      change: i.status ? { status: i.status } : { dailyBudget: i.dailyBudget ?? 0 },
      before,
      applied: result.applied,
      approvalId: ctx.approvalId,
    });
    return { ...result, mode: adapter.mode, platform: row.platform };
  }

  // ---- Phase 15: structure, settings, ad sets, ads, leads, scheduled sync ----------------------

  /** Campaigns, ad sets and ads as the platform reports them now (read-only). */
  async structure(
    actor: { companyId: string; userId: string },
    id: string,
  ): Promise<AdEntityView[]> {
    const row = await this.db.tx(actor, (tx) => this.find(tx, actor.companyId, id));
    const adapter = await this.registry.get(row.platform, row.mode);
    const entities = await this.withToken(actor, row, (t) => adapter.structure(t, row.accountId));
    return entities.slice(0, 5000).map((e) => ({
      level: e.level,
      id: e.id,
      parentId: e.parentId,
      name: e.name.slice(0, 300),
      status: e.status,
      dailyBudget: e.dailyBudgetMicros === null ? null : e.dailyBudgetMicros / 1_000_000,
      objective: e.objective,
    }));
  }

  /** Sets or clears the account-level daily budget cap (spend-approval permission). */
  async setLimits(
    actor: IntegrationActor,
    id: string,
    input: AccountLimits,
  ): Promise<AdConnectionView> {
    const updated = await this.db.tx(actor, async (tx) => {
      const row = await this.find(tx, actor.companyId, id);
      const micros =
        input.maxDailyBudget === null ? null : Math.round(input.maxDailyBudget * 1_000_000);
      const [next] = await tx
        .update(adConnections)
        .set({ maxDailyBudgetMicros: micros, updatedAt: sql`now()` })
        .where(eq(adConnections.id, row.id))
        .returning();
      if (!next) throw new AppException(ErrorCode.NOT_FOUND, 'Connection not found.');
      await this.audit.record(
        tx,
        {
          action: 'integration.limits',
          companyId: actor.companyId,
          actorUserId: actor.userId || null,
          targetType: 'ad_connection',
          targetId: row.id,
          metadata: {
            before: row.maxDailyBudgetMicros === null ? null : row.maxDailyBudgetMicros / 1_000_000,
            after: input.maxDailyBudget,
            currency: row.currency,
          },
        },
        actor.meta,
      );
      return next;
    });
    return view(updated);
  }

  async updateSettings(
    actor: IntegrationActor,
    id: string,
    input: ConnectionSettings,
  ): Promise<AdConnectionView> {
    const updated = await this.db.tx(actor, async (tx) => {
      const row = await this.find(tx, actor.companyId, id);
      const [next] = await tx
        .update(adConnections)
        .set({
          ...(input.identityId !== undefined ? { identityId: input.identityId } : {}),
          ...(input.autoSync !== undefined ? { autoSync: input.autoSync } : {}),
          updatedAt: sql`now()`,
        })
        .where(eq(adConnections.id, row.id))
        .returning();
      if (!next) throw new AppException(ErrorCode.NOT_FOUND, 'Connection not found.');
      if (next.autoSync && next.status === 'active') await this.scheduleSync(tx, next, 5);
      else await this.jobs.cancel(tx, next.id, [AD_SYNC_JOB]);
      await this.audit.record(
        tx,
        {
          action: 'integration.settings',
          companyId: actor.companyId,
          actorUserId: actor.userId || null,
          targetType: 'ad_connection',
          targetId: row.id,
          metadata: { ...input },
        },
        actor.meta,
      );
      return next;
    });
    return view(updated);
  }

  private scheduleSync(tx: Tx, row: { id: string; companyId: string }, inMinutes: number) {
    return this.jobs.enqueue(tx, {
      companyId: row.companyId,
      kind: AD_SYNC_JOB,
      targetId: row.id,
      runAt: new Date(Date.now() + inMinutes * 60_000),
    });
  }

  /** Ad set creation request → approval (never direct). */
  async requestAdSet(actor: IntegrationActor, connectionId: string, input: AdSetCreate) {
    const row = await this.db.tx(actor, (tx) => this.find(tx, actor.companyId, connectionId));
    this.assertWritable(row); // fail early, re-checked at execution
    return this.queue(actor, 'ads_create_ad_set', { connectionId, ...input });
  }

  /** Ad creation request → approval (never direct). */
  async requestAd(actor: IntegrationActor, connectionId: string, input: AdCreate) {
    const row = await this.db.tx(actor, (tx) => this.find(tx, actor.companyId, connectionId));
    this.assertWritable(row); // fail early, re-checked at execution
    await this.approvedCreativeImage(actor, input.creativeId);
    return this.queue(actor, 'ads_create_ad', { connectionId, ...input });
  }

  private async queue(actor: IntegrationActor, tool: string, input: Record<string, unknown>) {
    const outcome = await this.executor.execute(
      { ...actor, autonomyLevel: 0, source: 'user' },
      tool,
      input,
      'Requested from the integrations screen',
    );
    if (outcome.status === 'denied')
      throw new AppException(ErrorCode.FORBIDDEN, 'Your role does not allow this action.');
    if (outcome.status !== 'approval_required')
      throw new AppException(
        ErrorCode.INTERNAL_ERROR,
        'The request could not be queued for approval.',
      );
    return outcome;
  }

  private assertApproval(ctx: ToolContext) {
    if (ctx.source !== 'approval')
      throw new AppException(
        ErrorCode.APPROVAL_REQUIRED,
        'Platform changes require an approved request.',
      );
  }

  private async applyCreateAdSet(ctx: ToolContext, i: AdSetCreate & { connectionId: string }) {
    this.assertApproval(ctx);
    if (i.ageMax < i.ageMin)
      throw new AppException(ErrorCode.VALIDATION_FAILED, 'ageMax must be at least ageMin.');
    const actor = { companyId: ctx.companyId, userId: ctx.userId };
    const row = await this.db.tx(actor, (tx) => this.find(tx, ctx.companyId, i.connectionId));
    this.assertWritable(row);
    const adapter = await this.registry.get(row.platform, row.mode);
    const micros = Math.round(i.dailyBudget * 1_000_000);
    assertAccountCap(row, micros);
    // Created paused; the budget still passes the per-campaign daily cap and emergency stop now,
    // and activation later goes through the guarded status change.
    const out = await this.spendGuard().guarded(
      actor,
      { kind: 'daily', dailyMicros: micros, currency: row.currency },
      () =>
        this.withToken(actor, row, (t) =>
          adapter.createAdSet(t, row.accountId, {
            campaignId: i.campaignId,
            name: i.name,
            dailyBudgetMicros: micros,
            optimizationGoal: i.optimizationGoal,
            countries: i.countries,
            ageMin: i.ageMin,
            ageMax: i.ageMax,
          }),
        ),
    );
    await this.auditWrite(ctx, row, 'ad_set', out.externalId, {
      created: 'ad_set',
      paused: true,
      dailyBudget: i.dailyBudget,
    });
    return { externalId: out.externalId, mode: row.mode, platform: row.platform, status: 'paused' };
  }

  /** The approved creative's image (PNG/JPEG ≤ 8 MB; malware-scanned for live accounts). */
  private async approvedCreativeImage(
    actor: { companyId: string; userId: string; meta: RequestMeta },
    creativeId: string,
    live = false,
  ) {
    const reader = { ...actor, permissions: [Permission.COMPANY_READ] };
    const creative = await this.resources.get(reader, 'creative', creativeId);
    if (creative.status !== 'approved')
      throw new AppException(
        ErrorCode.CREATIVE_NOT_APPROVED,
        `Creative "${creative.name}" is not approved.`,
      );
    const data = creative.data as { imageAssetId?: string; text?: string };
    if (!data.imageAssetId)
      throw new AppException(ErrorCode.VALIDATION_FAILED, 'This creative has no image.');
    const { asset, data: bytes } = await this.assets.content(actor, data.imageAssetId);
    if (asset.mimeType !== 'image/png' && asset.mimeType !== 'image/jpeg')
      throw new AppException(
        ErrorCode.UNSUPPORTED_MEDIA_TYPE,
        'Only PNG or JPEG images can be uploaded to ad platforms.',
      );
    if (bytes.length > 8 * 1024 * 1024)
      throw new AppException(ErrorCode.PAYLOAD_TOO_LARGE, 'The image is larger than 8 MB.');
    if (live && asset.scanStatus !== 'clean')
      throw new AppException(
        ErrorCode.FILE_REJECTED,
        'Only malware-scanned images can be sent to a live ad account.',
      );
    return { asset, bytes, text: data.text ?? '' };
  }

  private async applyCreateAd(ctx: ToolContext, i: AdCreate & { connectionId: string }) {
    this.assertApproval(ctx);
    const actor = { companyId: ctx.companyId, userId: ctx.userId };
    const row = await this.db.tx(actor, (tx) => this.find(tx, ctx.companyId, i.connectionId));
    this.assertWritable(row);
    const adapter = await this.registry.get(row.platform, row.mode);
    if (adapter.capabilities.requiresIdentity && !row.identityId && row.mode === 'live')
      throw new AppException(
        ErrorCode.VALIDATION_FAILED,
        'Set the page/profile for this connection first.',
      );
    const img = await this.approvedCreativeImage(
      { ...actor, meta: ctx.meta },
      i.creativeId,
      row.mode === 'live',
    );
    const square = i.squareCreativeId
      ? await this.approvedCreativeImage(
          { ...actor, meta: ctx.meta },
          i.squareCreativeId,
          row.mode === 'live',
        )
      : null;
    const upload = (t: string, x: typeof img) =>
      adapter.uploadMedia(t, row.accountId, {
        fileName: x.asset.filename.slice(0, 100),
        mimeType: x.asset.mimeType as 'image/png' | 'image/jpeg',
        bytes: x.bytes,
      });
    const out = await this.withToken(actor, row, async (t) => {
      const media = await upload(t, img);
      const squareRef = square ? (await upload(t, square)).mediaRef : undefined;
      return adapter.createAd(t, row.accountId, {
        adSetId: i.adSetId,
        name: i.name,
        mediaRef: media.mediaRef,
        headline: i.headline,
        primaryText: (i.primaryText ?? img.text).slice(0, 1000),
        linkUrl: i.linkUrl,
        callToAction: i.callToAction,
        ...(row.identityId ? { identityId: row.identityId } : {}),
        ...(i.headlines ? { extraHeadlines: i.headlines } : {}),
        ...(i.descriptions ? { descriptions: i.descriptions } : {}),
        ...(i.longHeadline ? { longHeadline: i.longHeadline } : {}),
        ...(i.businessName ? { businessName: i.businessName } : {}),
        ...(squareRef ? { squareMediaRef: squareRef } : {}),
      });
    });
    await this.auditWrite(ctx, row, 'ad', out.externalId, {
      created: 'ad',
      paused: true,
      creativeId: i.creativeId,
    });
    return { externalId: out.externalId, mode: row.mode, platform: row.platform, status: 'paused' };
  }

  private async auditWrite(
    ctx: ToolContext,
    row: ConnectionRow,
    level: string,
    id: string,
    change: Record<string, unknown>,
  ) {
    await this.db.tx({ companyId: ctx.companyId, userId: ctx.userId }, (tx) =>
      this.audit.record(
        tx,
        {
          action: 'integration.write',
          companyId: ctx.companyId,
          actorUserId: ctx.userId,
          targetType: `ad_${level}`,
          targetId: id.slice(0, 100),
          metadata: { platform: row.platform, mode: row.mode, change, applied: true },
        },
        ctx.meta,
      ),
    );
  }

  /** Pulls lead-form submissions into the CRM (source "ads"), attributed to the platform campaign. */
  async syncLeads(
    actor: IntegrationActor,
    id: string,
  ): Promise<{ supported: boolean; created: number; updated: number }> {
    const row = await this.db.tx(actor, (tx) => this.find(tx, actor.companyId, id));
    const adapter = await this.registry.get(row.platform, row.mode);
    if (!adapter.capabilities.leads) return { supported: false, created: 0, updated: 0 };
    const since = row.lastLeadSyncAt ?? new Date(Date.now() - 30 * 86_400_000);
    const started = new Date();
    const records = await this.withToken(actor, row, (t) => adapter.leads(t, row.accountId, since));
    const r = await this.crm.importPlatformLeads(actor, {
      platform: row.platform,
      currency: row.currency,
      mock: row.mode === 'mock',
      items: records,
    });
    await this.db.tx(actor, (tx) =>
      tx.update(adConnections).set({ lastLeadSyncAt: started }).where(eq(adConnections.id, row.id)),
    );
    return { supported: true, ...r };
  }

  /**
   * Snapchat pushes Lead Generation form submissions by webhook only (no pull API). Creates a
   * signed lead webhook for the connection; on a live connection it registers the URL on every
   * lead form of the ad account and keeps Snap's HMAC secret encrypted. This changes no spend
   * and publishes nothing, so it is not gated by AMOS_LIVE_AD_WRITES (ADR-0032).
   */
  async createLeadHook(actor: IntegrationActor, id: string): Promise<LeadHookCreated> {
    const row = await this.db.tx(actor, (tx) => this.find(tx, actor.companyId, id));
    if (row.platform !== 'snapchat')
      throw new AppException(
        ErrorCode.CONFLICT,
        'Only Snapchat delivers leads by webhook; leads from other platforms are synced.',
      );
    if (row.status !== 'active')
      throw new AppException(ErrorCode.CONFLICT, 'This ad account connection is not active.');
    const live = row.mode === 'live';
    const adapter = await this.registry.get(row.platform, row.mode);
    const subscribe = adapter.subscribeLeadWebhook?.bind(adapter);
    if (live && (!subscribe || !this.env.APP_BASE_URL?.startsWith('https://')))
      throw new AppException(
        ErrorCode.INTEGRATION_NOT_CONFIGURED,
        'Lead webhooks need APP_BASE_URL set to the public https address of this installation.',
      );
    return this.leadHooks.create(actor, {
      kind: 'snapchat',
      name: `Snapchat leads: ${row.accountName}`,
      currency: row.currency,
      mock: !live,
      connectionId: row.id,
      ...(live && subscribe
        ? {
            register: (url: string) =>
              this.withToken(actor, row, (t) => subscribe(t, row.accountId, url)),
          }
        : {}),
    });
  }

  /**
   * Scheduled sync (every AD_SYNC_INTERVAL_MINUTES): last 3 days of insights plus new leads.
   * Runs as the connection's creator for audit attribution; stops when the connection is no
   * longer active or auto-sync is off. Failures are recorded on the connection, not thrown away.
   */
  async runAutoSync(job: Job): Promise<void> {
    const sys = { companyId: job.companyId, userId: '' };
    const [row] = await this.db.tx(sys, (tx) =>
      tx
        .select()
        .from(adConnections)
        .where(and(eq(adConnections.id, job.targetId), eq(adConnections.companyId, job.companyId))),
    );
    if (!row || !row.autoSync || row.status !== 'active') return;
    const actor: IntegrationActor = {
      companyId: row.companyId,
      userId: row.createdBy ?? '',
      permissions: [],
      meta: { ip: null, userAgent: 'amos-scheduler', requestId: `job-${job.id}` },
    };
    const to = new Date().toISOString().slice(0, 10);
    const from = new Date(Date.now() - 2 * 86_400_000).toISOString().slice(0, 10);
    try {
      await this.sync(actor, row.id, { from, to });
      await this.syncLeads(actor, row.id);
    } catch (err) {
      const msg = err instanceof AppException ? err.message : 'Scheduled sync failed.';
      await this.db.tx(sys, (tx) =>
        tx
          .update(adConnections)
          .set({ lastError: msg.slice(0, 300) })
          .where(eq(adConnections.id, row.id)),
      );
    } finally {
      await this.db.tx(sys, (tx) => this.scheduleSync(tx, row, this.env.AD_SYNC_INTERVAL_MINUTES));
    }
  }
}
