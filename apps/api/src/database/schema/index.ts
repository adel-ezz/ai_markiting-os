/**
 * Drizzle schema (source of truth for generated migrations).
 * Tenant-owned tables carry `company_id` and are protected by PostgreSQL RLS policies defined in
 * the custom migration `0001_security.sql` (see docs/DATABASE_DESIGN.md, ADR-0005).
 */
import { sql } from 'drizzle-orm';
import {
  bigint,
  bigserial,
  boolean,
  customType,
  date,
  doublePrecision,
  index,
  integer,
  jsonb,
  pgTable,
  real,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

const bytea = customType<{ data: Buffer }>({ dataType: () => 'bytea' });
const tsvector = customType<{ data: string }>({ dataType: () => 'tsvector' });
const id = () =>
  uuid('id')
    .primaryKey()
    .default(sql`gen_random_uuid()`);
const createdAt = () => timestamp('created_at', { withTimezone: true }).notNull().defaultNow();
const updatedAt = () => timestamp('updated_at', { withTimezone: true }).notNull().defaultNow();

export const users = pgTable(
  'users',
  {
    id: id(),
    email: text('email').notNull(),
    passwordHash: text('password_hash').notNull(),
    displayName: text('display_name').notNull(),
    locale: text('locale').notNull().default('en'),
    status: text('status', { enum: ['active', 'disabled'] })
      .notNull()
      .default('active'),
    isPlatformAdmin: boolean('is_platform_admin').notNull().default(false),
    failedLoginCount: integer('failed_login_count').notNull().default(0),
    lockedUntil: timestamp('locked_until', { withTimezone: true }),
    lastLoginAt: timestamp('last_login_at', { withTimezone: true }),
    // Phase 13 (PP-01, PP-03): verification and TOTP (secret envelope-encrypted, AAD per user).
    emailVerifiedAt: timestamp('email_verified_at', { withTimezone: true }),
    mfaEnabledAt: timestamp('mfa_enabled_at', { withTimezone: true }),
    mfaKeyVersion: integer('mfa_key_version'),
    mfaWrappedKey: bytea('mfa_wrapped_key'),
    mfaCiphertext: bytea('mfa_ciphertext'),
    /** Last accepted TOTP time step (replay protection). */
    mfaLastStep: bigint('mfa_last_step', { mode: 'number' }),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex('users_email_uq').on(t.email)],
);

export const sessions = pgTable(
  'sessions',
  {
    id: id(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    tokenHash: text('token_hash').notNull(),
    userAgent: text('user_agent'),
    ipAddress: text('ip_address'),
    createdAt: createdAt(),
    lastSeenAt: timestamp('last_seen_at', { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
  },
  (t) => [
    uniqueIndex('sessions_token_hash_uq').on(t.tokenHash),
    index('sessions_user_idx').on(t.userId),
  ],
);

export const companies = pgTable(
  'companies',
  {
    id: id(),
    name: text('name').notNull(),
    slug: text('slug').notNull(),
    locale: text('locale').notNull().default('en'),
    timezone: text('timezone').notNull().default('UTC'),
    status: text('status', { enum: ['active', 'suspended'] })
      .notNull()
      .default('active'),
    autonomyLevel: integer('autonomy_level').notNull().default(0),
    /** PP-01: members must use MFA to access this company. */
    requireMfa: boolean('require_mfa').notNull().default(false),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex('companies_slug_uq').on(t.slug)],
);

export const memberships = pgTable(
  'memberships',
  {
    id: id(),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'cascade' }),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    role: text('role').notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('memberships_company_user_uq').on(t.companyId, t.userId),
    index('memberships_user_idx').on(t.userId),
  ],
);

/** Append-only. UPDATE/DELETE are blocked by trigger and grants. company_id NULL = platform event. */
export const auditEvents = pgTable(
  'audit_events',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    companyId: uuid('company_id'),
    actorUserId: uuid('actor_user_id'),
    action: text('action').notNull(),
    targetType: text('target_type'),
    targetId: text('target_id'),
    outcome: text('outcome', { enum: ['success', 'failure'] })
      .notNull()
      .default('success'),
    metadata: jsonb('metadata').$type<Record<string, unknown>>().notNull().default({}),
    requestId: text('request_id'),
    ipAddress: text('ip_address'),
    createdAt: createdAt(),
  },
  (t) => [index('audit_company_created_idx').on(t.companyId, t.createdAt)],
);

/** Envelope-encrypted third-party credentials (ADR-0007). Plaintext is never stored or returned. */
export const secrets = pgTable(
  'secrets',
  {
    id: id(),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'cascade' }),
    provider: text('provider').notNull(),
    label: text('label').notNull(),
    keyVersion: integer('key_version').notNull(),
    wrappedKey: bytea('wrapped_key').notNull(),
    ciphertext: bytea('ciphertext').notNull(),
    hint: text('hint').notNull(),
    createdBy: uuid('created_by'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('secrets_company_idx').on(t.companyId)],
);

// ---- Phase 02: AI orchestration & knowledge (RLS in 0003_ai_security.sql) ----------------------

const companyRef = () =>
  uuid('company_id')
    .notNull()
    .references(() => companies.id, { onDelete: 'cascade' });

/** Per-company AI configuration, budgets and kill switch. One row per company (created lazily). */
export const companyAiSettings = pgTable('company_ai_settings', {
  companyId: uuid('company_id')
    .primaryKey()
    .references(() => companies.id, { onDelete: 'cascade' }),
  enabled: boolean('enabled').notNull().default(true),
  provider: text('provider').notNull().default('mock'),
  model: text('model').notNull().default('mock-small'),
  monthlyTokenLimit: bigint('monthly_token_limit', { mode: 'number' }).notNull().default(200_000),
  monthlyCostLimitMicros: bigint('monthly_cost_limit_micros', { mode: 'number' })
    .notNull()
    .default(5_000_000),
  perRequestMaxTokens: integer('per_request_max_tokens').notNull().default(1_024),
  redactPii: boolean('redact_pii').notNull().default(true),
  credentialSecretId: uuid('credential_secret_id').references(() => secrets.id, {
    onDelete: 'set null',
  }),
  updatedAt: updatedAt(),
});

/** Metered AI consumption (append-only, used for budgets and cost reporting). */
export const aiUsage = pgTable(
  'ai_usage',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    companyId: companyRef(),
    userId: uuid('user_id'),
    provider: text('provider').notNull(),
    model: text('model').notNull(),
    feature: text('feature').notNull(),
    inputTokens: integer('input_tokens').notNull(),
    outputTokens: integer('output_tokens').notNull(),
    costMicros: bigint('cost_micros', { mode: 'number' }).notNull(),
    requestId: text('request_id'),
    createdAt: createdAt(),
  },
  (t) => [index('ai_usage_company_created_idx').on(t.companyId, t.createdAt)],
);

/**
 * In-flight budget holds: a model call reserves its worst-case tokens/cost under a per-company
 * advisory lock before it runs, and the reservation is replaced by the real usage row afterwards.
 * Concurrent calls therefore cannot jointly exceed the monthly limit (ADR-0011).
 */
export const aiBudgetReservations = pgTable(
  'ai_budget_reservations',
  {
    id: id(),
    companyId: companyRef(),
    tokens: integer('tokens').notNull(),
    costMicros: bigint('cost_micros', { mode: 'number' }).notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [index('ai_budget_reservations_company_idx').on(t.companyId, t.expiresAt)],
);

export const knowledgeDocuments = pgTable(
  'knowledge_documents',
  {
    id: id(),
    companyId: companyRef(),
    title: text('title').notNull(),
    sourceType: text('source_type').notNull(),
    contentHash: text('content_hash').notNull(),
    charCount: integer('char_count').notNull(),
    createdBy: uuid('created_by'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('knowledge_documents_company_idx').on(t.companyId)],
);

export const knowledgeChunks = pgTable(
  'knowledge_chunks',
  {
    id: id(),
    companyId: companyRef(),
    documentId: uuid('document_id')
      .notNull()
      .references(() => knowledgeDocuments.id, { onDelete: 'cascade' }),
    ordinal: integer('ordinal').notNull(),
    content: text('content').notNull(),
    // 'simple' configuration: language-neutral tokenisation that works for English and Arabic.
    searchVector: tsvector('search_vector')
      .notNull()
      .generatedAlwaysAs(sql`to_tsvector('simple', content)`),
    // Local embedding (ADR-0029); null until indexed. Similarity is computed in the API because
    // pgvector is not assumed to be installed.
    embedding: real('embedding').array(),
    embeddingModel: text('embedding_model'),
  },
  (t) => [
    index('knowledge_chunks_company_doc_idx').on(t.companyId, t.documentId),
    index('knowledge_chunks_search_idx').using('gin', t.searchVector),
  ],
);

/** Conversation memory: private to the user who created it, within one company. */
export const aiConversations = pgTable(
  'ai_conversations',
  {
    id: id(),
    companyId: companyRef(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    title: text('title').notNull(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('ai_conversations_company_user_idx').on(t.companyId, t.userId)],
);

export const aiMessages = pgTable(
  'ai_messages',
  {
    id: bigserial('id', { mode: 'number' }).primaryKey(),
    companyId: companyRef(),
    conversationId: uuid('conversation_id')
      .notNull()
      .references(() => aiConversations.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').notNull(),
    role: text('role', { enum: ['user', 'assistant'] }).notNull(),
    content: text('content').notNull(),
    createdAt: createdAt(),
  },
  (t) => [index('ai_messages_conversation_idx').on(t.conversationId, t.id)],
);

/** Human-approval queue for AI tool calls that are sensitive or exceed the autonomy level. */
export const approvals = pgTable(
  'approvals',
  {
    id: id(),
    companyId: companyRef(),
    requestedBy: uuid('requested_by').notNull(),
    source: text('source').notNull().default('ai'),
    actionType: text('action_type').notNull(),
    payload: jsonb('payload').$type<Record<string, unknown>>().notNull(),
    reason: text('reason').notNull(),
    status: text('status', {
      enum: ['pending', 'approved', 'rejected', 'expired', 'executed', 'failed'],
    })
      .notNull()
      .default('pending'),
    decidedBy: uuid('decided_by'),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    decisionNote: text('decision_note'),
    /** Four-eyes rule: when true the requester may not decide this approval. */
    requireSeparateApprover: boolean('require_separate_approver').notNull().default(false),
    result: jsonb('result').$type<Record<string, unknown>>(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [index('approvals_company_status_idx').on(t.companyId, t.status)],
);

/**
 * Typed document resources (ADR-0012): configuration/content entities validated per kind by Zod
 * schemas in `@amos/shared`. `version` provides optimistic concurrency control.
 */
export const resources = pgTable(
  'resources',
  {
    id: id(),
    companyId: companyRef(),
    kind: text('kind').notNull(),
    name: text('name').notNull(),
    status: text('status').notNull(),
    data: jsonb('data').$type<Record<string, unknown>>().notNull(),
    singleton: boolean('singleton').notNull().default(false),
    version: integer('version').notNull().default(1),
    createdBy: uuid('created_by'),
    updatedBy: uuid('updated_by'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index('resources_company_kind_idx').on(t.companyId, t.kind, t.updatedAt),
    uniqueIndex('resources_singleton_uq')
      .on(t.companyId, t.kind)
      .where(sql`singleton`),
  ],
);

/** Uploaded digital assets. Bytes live in the storage adapter; only metadata is stored here. */
export const assets = pgTable(
  'assets',
  {
    id: id(),
    companyId: companyRef(),
    filename: text('filename').notNull(),
    mimeType: text('mime_type').notNull(),
    category: text('category', { enum: ['image', 'video', 'audio', 'document', 'font'] }).notNull(),
    sizeBytes: integer('size_bytes').notNull(),
    sha256: text('sha256').notNull(),
    storageKey: text('storage_key').notNull(),
    scanStatus: text('scan_status', { enum: ['clean', 'unscanned'] }).notNull(),
    source: text('source', { enum: ['upload', 'generated'] })
      .notNull()
      .default('upload'),
    tags: jsonb('tags').$type<string[]>().notNull().default([]),
    description: text('description').notNull().default(''),
    uploadedBy: uuid('uploaded_by'),
    createdAt: createdAt(),
  },
  (t) => [index('assets_company_created_idx').on(t.companyId, t.createdAt)],
);

/** Connected ad-platform accounts (Phase 07, ADR-0017). Tokens are envelope-encrypted. */
export const adConnections = pgTable(
  'ad_connections',
  {
    id: id(),
    companyId: companyRef(),
    platform: text('platform', { enum: ['meta', 'tiktok', 'snapchat', 'google'] }).notNull(),
    mode: text('mode', { enum: ['mock', 'live'] }).notNull(),
    status: text('status', { enum: ['active', 'revoked', 'error'] }).notNull(),
    accountId: text('account_id').notNull(),
    accountName: text('account_name').notNull(),
    currency: text('currency').notNull(),
    scopes: jsonb('scopes').$type<string[]>().notNull().default([]),
    tokenKeyVersion: integer('token_key_version').notNull(),
    tokenWrappedKey: bytea('token_wrapped_key').notNull(),
    tokenCiphertext: bytea('token_ciphertext').notNull(),
    tokenExpiresAt: timestamp('token_expires_at', { withTimezone: true }),
    lastSyncAt: timestamp('last_sync_at', { withTimezone: true }),
    lastError: text('last_error').notNull().default(''),
    /** Platform identity ads run as (Meta Page id, Snapchat public profile id). */
    identityId: text('identity_id').notNull().default(''),
    /** Scheduled insights + lead sync (Phase 15). */
    autoSync: boolean('auto_sync').notNull().default(true),
    lastLeadSyncAt: timestamp('last_lead_sync_at', { withTimezone: true }),
    /**
     * Account-level daily budget cap (Phase 22), in the account's currency. Applies on top of the
     * company's spend controls; null = only the company limit applies.
     */
    maxDailyBudgetMicros: bigint('max_daily_budget_micros', { mode: 'number' }),
    createdBy: uuid('created_by'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex('ad_connections_account_uq').on(t.companyId, t.platform, t.accountId)],
);

/**
 * Developer-app credentials per ad platform (global, platform-admin managed, ADR-0028). The
 * client secret and developer token are envelope-encrypted; a platform with no enabled row runs
 * the clearly labelled mock adapter.
 */
export const adPlatformApps = pgTable('ad_platform_apps', {
  platform: text('platform', { enum: ['meta', 'tiktok', 'snapchat', 'google'] }).primaryKey(),
  enabled: boolean('enabled').notNull().default(false),
  clientId: text('client_id').notNull(),
  apiVersion: text('api_version').notNull(),
  loginCustomerId: text('login_customer_id').notNull().default(''),
  secretKeyVersion: integer('secret_key_version').notNull(),
  secretWrappedKey: bytea('secret_wrapped_key').notNull(),
  secretCiphertext: bytea('secret_ciphertext').notNull(),
  updatedBy: uuid('updated_by'),
  createdAt: createdAt(),
  updatedAt: updatedAt(),
});

/** One-time OAuth authorization requests: hashed state + encrypted PKCE verifier, 10 min TTL. */
export const oauthStates = pgTable(
  'oauth_states',
  {
    id: id(),
    companyId: companyRef(),
    userId: uuid('user_id').notNull(),
    platform: text('platform').notNull(),
    stateHash: text('state_hash').notNull(),
    verifierKeyVersion: integer('verifier_key_version').notNull(),
    verifierWrappedKey: bytea('verifier_wrapped_key').notNull(),
    verifierCiphertext: bytea('verifier_ciphertext').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    consumedAt: timestamp('consumed_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('oauth_states_hash_uq').on(t.stateHash)],
);

/** Daily campaign insights synced read-only from ad platforms (or synthetic, when mode=mock). */
export const adInsights = pgTable(
  'ad_insights',
  {
    id: id(),
    companyId: companyRef(),
    connectionId: uuid('connection_id')
      .notNull()
      .references(() => adConnections.id, { onDelete: 'cascade' }),
    platform: text('platform').notNull(),
    mock: boolean('mock').notNull(),
    campaignId: text('campaign_id').notNull(),
    campaignName: text('campaign_name').notNull(),
    objective: text('objective').notNull(),
    day: date('day', { mode: 'string' }).notNull(),
    currency: text('currency').notNull(),
    impressions: bigint('impressions', { mode: 'number' }).notNull().default(0),
    reach: bigint('reach', { mode: 'number' }).notNull().default(0),
    clicks: bigint('clicks', { mode: 'number' }).notNull().default(0),
    landingPageViews: bigint('landing_page_views', { mode: 'number' }).notNull().default(0),
    engagements: bigint('engagements', { mode: 'number' }).notNull().default(0),
    videoViews: bigint('video_views', { mode: 'number' }).notNull().default(0),
    thruplays: bigint('thruplays', { mode: 'number' }).notNull().default(0),
    leads: bigint('leads', { mode: 'number' }).notNull().default(0),
    purchases: bigint('purchases', { mode: 'number' }).notNull().default(0),
    installs: bigint('installs', { mode: 'number' }).notNull().default(0),
    spendMicros: bigint('spend_micros', { mode: 'number' }).notNull().default(0),
    revenueMicros: bigint('revenue_micros', { mode: 'number' }).notNull().default(0),
    syncedAt: timestamp('synced_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('ad_insights_day_uq').on(t.connectionId, t.campaignId, t.day),
    index('ad_insights_company_day_idx').on(t.companyId, t.day),
  ],
);

/** Daily insights per ad set (Phase 17): audience analysis; platforms that support it only. */
export const adSetInsights = pgTable(
  'ad_set_insights',
  {
    id: id(),
    companyId: companyRef(),
    connectionId: uuid('connection_id')
      .notNull()
      .references(() => adConnections.id, { onDelete: 'cascade' }),
    platform: text('platform').notNull(),
    mock: boolean('mock').notNull(),
    campaignId: text('campaign_id').notNull(),
    campaignName: text('campaign_name').notNull(),
    adSetId: text('ad_set_id').notNull(),
    adSetName: text('ad_set_name').notNull(),
    objective: text('objective').notNull(),
    day: date('day', { mode: 'string' }).notNull(),
    currency: text('currency').notNull(),
    impressions: bigint('impressions', { mode: 'number' }).notNull().default(0),
    reach: bigint('reach', { mode: 'number' }).notNull().default(0),
    clicks: bigint('clicks', { mode: 'number' }).notNull().default(0),
    landingPageViews: bigint('landing_page_views', { mode: 'number' }).notNull().default(0),
    engagements: bigint('engagements', { mode: 'number' }).notNull().default(0),
    videoViews: bigint('video_views', { mode: 'number' }).notNull().default(0),
    thruplays: bigint('thruplays', { mode: 'number' }).notNull().default(0),
    leads: bigint('leads', { mode: 'number' }).notNull().default(0),
    purchases: bigint('purchases', { mode: 'number' }).notNull().default(0),
    installs: bigint('installs', { mode: 'number' }).notNull().default(0),
    spendMicros: bigint('spend_micros', { mode: 'number' }).notNull().default(0),
    revenueMicros: bigint('revenue_micros', { mode: 'number' }).notNull().default(0),
    syncedAt: timestamp('synced_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('ad_set_insights_day_uq').on(t.connectionId, t.adSetId, t.day),
    index('ad_set_insights_company_day_idx').on(t.companyId, t.day),
  ],
);

/** Daily insights per ad (Phase 22, ADR-0035): creative-level fatigue. */
export const adLevelInsights = pgTable(
  'ad_level_insights',
  {
    id: id(),
    companyId: companyRef(),
    connectionId: uuid('connection_id')
      .notNull()
      .references(() => adConnections.id, { onDelete: 'cascade' }),
    platform: text('platform').notNull(),
    mock: boolean('mock').notNull(),
    campaignId: text('campaign_id').notNull(),
    campaignName: text('campaign_name').notNull(),
    adSetId: text('ad_set_id').notNull(),
    adId: text('ad_id').notNull(),
    adName: text('ad_name').notNull(),
    objective: text('objective').notNull(),
    day: date('day', { mode: 'string' }).notNull(),
    currency: text('currency').notNull(),
    impressions: bigint('impressions', { mode: 'number' }).notNull().default(0),
    clicks: bigint('clicks', { mode: 'number' }).notNull().default(0),
    leads: bigint('leads', { mode: 'number' }).notNull().default(0),
    purchases: bigint('purchases', { mode: 'number' }).notNull().default(0),
    installs: bigint('installs', { mode: 'number' }).notNull().default(0),
    spendMicros: bigint('spend_micros', { mode: 'number' }).notNull().default(0),
    revenueMicros: bigint('revenue_micros', { mode: 'number' }).notNull().default(0),
    syncedAt: timestamp('synced_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('ad_level_insights_day_uq').on(t.connectionId, t.adId, t.day),
    index('ad_level_insights_company_day_idx').on(t.companyId, t.day),
  ],
);

/** Per-company financial controls (Phase 08, ADR-0018). Absent row = not configured = no spend. */
export const spendControls = pgTable('spend_controls', {
  companyId: uuid('company_id')
    .primaryKey()
    .references(() => companies.id, { onDelete: 'cascade' }),
  currency: text('currency').notNull(),
  committedBudgetLimitMicros: bigint('committed_budget_limit_micros', { mode: 'number' }).notNull(),
  maxDailyBudgetMicros: bigint('max_daily_budget_micros', { mode: 'number' }).notNull(),
  requireSeparateApprover: boolean('require_separate_approver').notNull().default(false),
  emergencyStop: boolean('emergency_stop').notNull().default(false),
  emergencyReason: text('emergency_reason').notNull().default(''),
  emergencyAt: timestamp('emergency_at', { withTimezone: true }),
  emergencyBy: uuid('emergency_by'),
  version: integer('version').notNull().default(1),
  updatedBy: uuid('updated_by'),
  updatedAt: updatedAt(),
});

export const campaigns = pgTable(
  'campaigns',
  {
    id: id(),
    companyId: companyRef(),
    name: text('name').notNull(),
    objective: text('objective').notNull(),
    platform: text('platform', { enum: ['meta', 'tiktok', 'snapchat', 'google'] }).notNull(),
    connectionId: uuid('connection_id')
      .notNull()
      .references(() => adConnections.id, { onDelete: 'restrict' }),
    planId: uuid('plan_id'),
    creativeIds: jsonb('creative_ids').$type<string[]>().notNull(),
    currency: text('currency').notNull(),
    dailyBudgetMicros: bigint('daily_budget_micros', { mode: 'number' }).notNull(),
    totalBudgetMicros: bigint('total_budget_micros', { mode: 'number' }).notNull(),
    startAt: timestamp('start_at', { withTimezone: true }),
    endAt: timestamp('end_at', { withTimezone: true }),
    status: text('status', {
      enum: ['draft', 'pending_approval', 'scheduled', 'active', 'paused', 'completed', 'archived'],
    })
      .notNull()
      .default('draft'),
    approvalId: uuid('approval_id'),
    submittedBy: uuid('submitted_by'),
    externalCampaignId: text('external_campaign_id'),
    lastError: text('last_error').notNull().default(''),
    version: integer('version').notNull().default(1),
    createdBy: uuid('created_by'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('campaigns_company_status_idx').on(t.companyId, t.status)],
);

/**
 * Minimal job queue for time-based work across tenants (campaign start/end). Holds identifiers
 * only; the worker processes each job inside its own company's RLS context.
 */
export const scheduledJobs = pgTable(
  'scheduled_jobs',
  {
    id: id(),
    companyId: companyRef(),
    kind: text('kind').notNull(),
    targetId: uuid('target_id').notNull(),
    runAt: timestamp('run_at', { withTimezone: true }).notNull(),
    claimedAt: timestamp('claimed_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    index('scheduled_jobs_due_idx').on(t.runAt),
    uniqueIndex('scheduled_jobs_target_uq').on(t.kind, t.targetId),
  ],
);

/** Generated performance reports: an immutable snapshot of the analytics at generation time. */
export const reports = pgTable(
  'reports',
  {
    id: id(),
    companyId: companyRef(),
    title: text('title').notNull(),
    periodFrom: date('period_from', { mode: 'string' }).notNull(),
    periodTo: date('period_to', { mode: 'string' }).notNull(),
    filters: jsonb('filters').$type<Record<string, unknown>>().notNull().default({}),
    snapshot: jsonb('snapshot').$type<Record<string, unknown>>().notNull(),
    summary: text('summary').notNull().default(''),
    summaryProvider: text('summary_provider'),
    summaryMock: boolean('summary_mock').notNull().default(false),
    mock: boolean('mock').notNull(),
    scheduleId: uuid('schedule_id'),
    createdBy: uuid('created_by'),
    createdAt: createdAt(),
  },
  (t) => [index('reports_company_created_idx').on(t.companyId, t.createdAt)],
);

export const reportSchedules = pgTable('report_schedules', {
  id: id(),
  companyId: companyRef(),
  title: text('title').notNull(),
  frequency: text('frequency', { enum: ['weekly', 'monthly'] }).notNull(),
  filters: jsonb('filters').$type<Record<string, unknown>>().notNull().default({}),
  aiSummary: boolean('ai_summary').notNull().default(false),
  active: boolean('active').notNull().default(true),
  nextRunAt: timestamp('next_run_at', { withTimezone: true }).notNull(),
  lastRunAt: timestamp('last_run_at', { withTimezone: true }),
  lastError: text('last_error').notNull().default(''),
  createdBy: uuid('created_by').notNull(),
  createdAt: createdAt(),
});

// ---------------------------------------------------------------------------
// CRM & lead quality (Phase 10, ADR-0020). Contact details are envelope-encrypted personal data;
// the rest of the row is the non-identifying lead record kept after anonymisation.
/**
 * Inbound lead webhooks (Phase 19/20, ADR-0032). The URL carries a random token stored only as a
 * SHA-256 hash; deliveries are verified with an HMAC secret kept envelope-encrypted. "snapchat"
 * receives Snap Lead Generation webhooks for one ad connection; "generic" accepts the documented
 * AMOS lead-event format from any CRM or form tool.
 */
export const leadHooks = pgTable(
  'lead_hooks',
  {
    id: id(),
    companyId: companyRef(),
    kind: text('kind', { enum: ['snapchat', 'generic'] }).notNull(),
    name: text('name').notNull(),
    connectionId: uuid('connection_id').references(() => adConnections.id, { onDelete: 'cascade' }),
    mock: boolean('mock').notNull().default(false),
    currency: text('currency').notNull(),
    tokenHash: text('token_hash').notNull(),
    secretKeyVersion: integer('secret_key_version').notNull(),
    secretWrappedKey: bytea('secret_wrapped_key').notNull(),
    secretCiphertext: bytea('secret_ciphertext').notNull(),
    status: text('status', { enum: ['active', 'disabled'] })
      .notNull()
      .default('active'),
    receivedCount: integer('received_count').notNull().default(0),
    rejectedCount: integer('rejected_count').notNull().default(0),
    lastReceivedAt: timestamp('last_received_at', { withTimezone: true }),
    createdBy: uuid('created_by'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex('lead_hooks_token_uq').on(t.tokenHash)],
);

/**
 * CRM connectors (Phase 20, ADR-0033): HubSpot, Zoho CRM, Salesforce. Credentials are the
 * customer's own, envelope-encrypted; the mapping turns CRM fields into funnel stages.
 */
export const crmConnections = pgTable(
  'crm_connections',
  {
    id: id(),
    companyId: companyRef(),
    provider: text('provider', { enum: ['hubspot', 'zoho', 'salesforce'] }).notNull(),
    name: text('name').notNull(),
    status: text('status', { enum: ['active', 'error'] })
      .notNull()
      .default('active'),
    settings: jsonb('settings').$type<Record<string, string>>().notNull().default({}),
    mapping: jsonb('mapping').$type<Record<string, unknown>>().notNull().default({}),
    credKeyVersion: integer('cred_key_version').notNull(),
    credWrappedKey: bytea('cred_wrapped_key').notNull(),
    credCiphertext: bytea('cred_ciphertext').notNull(),
    autoSync: boolean('auto_sync').notNull().default(true),
    /** Modified-since watermark of the last successful sync. */
    cursor: timestamp('cursor', { withTimezone: true }),
    lastSyncAt: timestamp('last_sync_at', { withTimezone: true }),
    lastError: text('last_error').notNull().default(''),
    createdBy: uuid('created_by'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('crm_connections_company_idx').on(t.companyId)],
);

export const leads = pgTable(
  'leads',
  {
    id: id(),
    companyId: companyRef(),
    source: text('source', { enum: ['manual', 'import', 'crm', 'ads'] }).notNull(),
    provider: text('provider'),
    externalId: text('external_id'),
    mock: boolean('mock').notNull().default(false),
    status: text('status', {
      enum: ['new', 'contacted', 'qualified', 'unqualified', 'won', 'lost'],
    }).notNull(),
    platform: text('platform'),
    externalCampaignId: text('external_campaign_id'),
    piiKeyVersion: integer('pii_key_version'),
    piiWrappedKey: bytea('pii_wrapped_key'),
    piiCiphertext: bytea('pii_ciphertext'),
    anonymizedAt: timestamp('anonymized_at', { withTimezone: true }),
    score: integer('score').notNull().default(0),
    scoreReasons: jsonb('score_reasons')
      .$type<{ code: string; points: number }[]>()
      .notNull()
      .default([]),
    valueMicros: bigint('value_micros', { mode: 'number' }).notNull().default(0),
    currency: text('currency').notNull(),
    leadDate: date('lead_date', { mode: 'string' }).notNull(),
    qualifiedAt: timestamp('qualified_at', { withTimezone: true }),
    bookedAt: timestamp('booked_at', { withTimezone: true }),
    attendedAt: timestamp('attended_at', { withTimezone: true }),
    wonAt: timestamp('won_at', { withTimezone: true }),
    notes: text('notes').notNull().default(''),
    version: integer('version').notNull().default(1),
    createdBy: uuid('created_by'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex('leads_external_uq').on(t.companyId, t.source, t.externalId),
    index('leads_company_date_idx').on(t.companyId, t.leadDate),
    index('leads_campaign_idx').on(t.companyId, t.platform, t.externalCampaignId),
  ],
);

export const crmSettings = pgTable('crm_settings', {
  companyId: uuid('company_id')
    .primaryKey()
    .references(() => companies.id, { onDelete: 'cascade' }),
  piiRetentionDays: integer('pii_retention_days').notNull().default(365),
  lastPurgeAt: timestamp('last_purge_at', { withTimezone: true }),
  version: integer('version').notNull().default(1),
  updatedAt: updatedAt(),
});

// ---------------------------------------------------------------------------
// Continuous learning & optimisation (Phase 11, ADR-0021).
export const playbookRules = pgTable(
  'playbook_rules',
  {
    id: id(),
    companyId: companyRef(),
    source: text('source', { enum: ['starter', 'custom', 'import'] }).notNull(),
    rule: jsonb('rule').$type<Record<string, unknown>>().notNull(),
    enabled: boolean('enabled').notNull().default(true),
    version: integer('version').notNull().default(1),
    createdBy: uuid('created_by'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('playbook_rules_company_idx').on(t.companyId)],
);

export const recommendations = pgTable(
  'recommendations',
  {
    id: id(),
    companyId: companyRef(),
    ruleId: uuid('rule_id')
      .notNull()
      .references(() => playbookRules.id, { onDelete: 'cascade' }),
    connectionId: uuid('connection_id').notNull(),
    platform: text('platform').notNull(),
    campaignId: text('campaign_id').notNull(),
    campaignName: text('campaign_name').notNull(),
    action: text('action').notNull(),
    actionPercent: integer('action_percent'),
    confidence: text('confidence', { enum: ['low', 'medium', 'high'] }).notNull(),
    mock: boolean('mock').notNull(),
    evidence: jsonb('evidence').$type<Record<string, unknown>>().notNull(),
    status: text('status', {
      enum: ['open', 'accepted', 'dismissed', 'applied', 'expired'],
    }).notNull(),
    decidedBy: text('decided_by'),
    decidedAt: timestamp('decided_at', { withTimezone: true }),
    approvalId: uuid('approval_id'),
    useful: boolean('useful'),
    feedbackNote: text('feedback_note').notNull().default(''),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('recommendations_open_uq')
      .on(t.companyId, t.ruleId, t.connectionId, t.campaignId)
      .where(sql`status = 'open'`),
    index('recommendations_company_created_idx').on(t.companyId, t.createdAt),
  ],
);

export const optimizationSettings = pgTable('optimization_settings', {
  companyId: uuid('company_id')
    .primaryKey()
    .references(() => companies.id, { onDelete: 'cascade' }),
  lookbackDays: integer('lookback_days').notNull().default(7),
  autoApplyEnabled: boolean('auto_apply_enabled').notNull().default(false),
  maxAutoActionsPerDay: integer('max_auto_actions_per_day').notNull().default(3),
  lastRunAt: timestamp('last_run_at', { withTimezone: true }),
  version: integer('version').notNull().default(1),
  updatedAt: updatedAt(),
});

export const experiments = pgTable(
  'experiments',
  {
    id: id(),
    companyId: companyRef(),
    name: text('name').notNull(),
    hypothesis: text('hypothesis').notNull(),
    metric: text('metric').notNull(),
    variants: jsonb('variants')
      .$type<{ label: string; connectionId: string; campaignId: string }[]>()
      .notNull(),
    periodFrom: date('period_from', { mode: 'string' }).notNull(),
    periodTo: date('period_to', { mode: 'string' }).notNull(),
    status: text('status', { enum: ['running', 'completed', 'stopped'] }).notNull(),
    decision: text('decision').notNull().default(''),
    createdBy: uuid('created_by'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('experiments_company_idx').on(t.companyId)],
);

// ---------------------------------------------------------------------------
// In-app notifications (Phase 12, ADR-0022): readable only by their recipient (RLS on user).
export const notifications = pgTable(
  'notifications',
  {
    id: id(),
    companyId: companyRef(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    kind: text('kind').notNull(),
    params: jsonb('params')
      .$type<Record<string, string | number | boolean>>()
      .notNull()
      .default({}),
    link: text('link').notNull().default(''),
    readAt: timestamp('read_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [index('notifications_user_idx').on(t.companyId, t.userId, t.createdAt)],
);

// ---- Phase 13: account security (PP-01…PP-05) ---------------------------------------------------

/** Single-use, hashed, expiring tokens: password reset, email verification, MFA challenge. Global (like sessions). */
export const userTokens = pgTable(
  'user_tokens',
  {
    id: id(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    purpose: text('purpose', {
      enum: ['password_reset', 'email_verify', 'mfa_challenge'],
    }).notNull(),
    tokenHash: text('token_hash').notNull(),
    data: jsonb('data').$type<Record<string, string>>().notNull().default({}),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    usedAt: timestamp('used_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('user_tokens_hash_uq').on(t.tokenHash),
    index('user_tokens_user_idx').on(t.userId, t.purpose),
  ],
);

export const mfaRecoveryCodes = pgTable(
  'mfa_recovery_codes',
  {
    id: id(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    codeHash: text('code_hash').notNull(),
    usedAt: timestamp('used_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [index('mfa_recovery_codes_user_idx').on(t.userId)],
);

/** Company invitations (tenant RLS; the invitee reads by token hash via a session setting). */
export const invitations = pgTable(
  'invitations',
  {
    id: id(),
    companyId: companyRef(),
    email: text('email').notNull(),
    role: text('role').notNull(),
    tokenHash: text('token_hash').notNull(),
    status: text('status', { enum: ['pending', 'accepted', 'revoked'] })
      .notNull()
      .default('pending'),
    invitedBy: uuid('invited_by'),
    acceptedBy: uuid('accepted_by'),
    acceptedAt: timestamp('accepted_at', { withTimezone: true }),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('invitations_token_hash_uq').on(t.tokenHash),
    index('invitations_company_idx').on(t.companyId, t.status),
  ],
);

// ---- Phase 13: data retention (PP-07) -----------------------------------------------------------

/** Per-company retention windows (days). Purged by the maintenance role (`pnpm retention:run`). */
export const retentionSettings = pgTable('retention_settings', {
  companyId: uuid('company_id')
    .primaryKey()
    .references(() => companies.id, { onDelete: 'cascade' }),
  auditDays: integer('audit_days').notNull().default(730),
  aiUsageDays: integer('ai_usage_days').notNull().default(400),
  conversationDays: integer('conversation_days').notNull().default(365),
  notificationDays: integer('notification_days').notNull().default(180),
  /** null = keep knowledge documents until deleted by a user. */
  knowledgeDays: integer('knowledge_days'),
  lastPurgeAt: timestamp('last_purge_at', { withTimezone: true }),
  version: integer('version').notNull().default(1),
  updatedBy: uuid('updated_by'),
  updatedAt: updatedAt(),
});

/**
 * OAuth 2.1 for external MCP clients (PP-13, ADR-0024). Global account tables like sessions:
 * no tenant data beyond the company the grant is bound to; accessed only by OAuthService.
 * Codes and tokens are stored as SHA-256 hashes.
 */
export const oauthClients = pgTable(
  'oauth_clients',
  {
    id: id(),
    clientId: text('client_id').notNull(),
    name: text('name').notNull(),
    redirectUris: text('redirect_uris').array().notNull(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex('oauth_clients_client_id_uq').on(t.clientId)],
);

export const oauthCodes = pgTable('oauth_codes', {
  codeHash: text('code_hash').primaryKey(),
  clientId: text('client_id').notNull(),
  userId: uuid('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' }),
  companyId: uuid('company_id')
    .notNull()
    .references(() => companies.id, { onDelete: 'cascade' }),
  scopes: text('scopes').array().notNull(),
  redirectUri: text('redirect_uri').notNull(),
  codeChallenge: text('code_challenge').notNull(),
  resource: text('resource').notNull(),
  familyId: uuid('family_id').notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  usedAt: timestamp('used_at', { withTimezone: true }),
  createdAt: createdAt(),
});

export const oauthTokens = pgTable(
  'oauth_tokens',
  {
    id: id(),
    tokenHash: text('token_hash').notNull(),
    kind: text('kind', { enum: ['access', 'refresh'] }).notNull(),
    familyId: uuid('family_id').notNull(),
    clientId: text('client_id').notNull(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    companyId: uuid('company_id')
      .notNull()
      .references(() => companies.id, { onDelete: 'cascade' }),
    scopes: text('scopes').array().notNull(),
    resource: text('resource').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    lastUsedAt: timestamp('last_used_at', { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('oauth_tokens_hash_uq').on(t.tokenHash),
    index('oauth_tokens_family_idx').on(t.familyId),
    index('oauth_tokens_user_idx').on(t.userId),
  ],
);

/**
 * Media buying intelligence (Phase 21, ADR-0034): the founder's editable expertise base with an
 * append-only revision history, the decision journal with judged outcomes, and append-only
 * recommendation reports (the evidence behind every recommendation shown).
 */
export const expertiseEntries = pgTable(
  'expertise_entries',
  {
    id: id(),
    companyId: companyRef(),
    kind: text('kind', { enum: ['principle', 'rule_of_thumb', 'warning', 'benchmark'] }).notNull(),
    title: text('title').notNull(),
    body: text('body').notNull(),
    tags: jsonb('tags').$type<Record<string, string[]>>().notNull(),
    benchmark: jsonb('benchmark').$type<{ kpi: string; good: number; poor: number } | null>(),
    enabled: boolean('enabled').notNull().default(true),
    source: text('source', { enum: ['manual', 'import', 'starter'] }).notNull(),
    version: integer('version').notNull().default(1),
    createdBy: uuid('created_by'),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index('expertise_entries_company_idx').on(t.companyId)],
);

export const expertiseRevisions = pgTable(
  'expertise_revisions',
  {
    id: id(),
    companyId: companyRef(),
    entryId: uuid('entry_id').notNull(),
    version: integer('version').notNull(),
    /** Full entry as saved, or {"deleted":true} for a deletion. */
    snapshot: jsonb('snapshot').$type<Record<string, unknown>>().notNull(),
    changedBy: uuid('changed_by'),
    changedAt: createdAt(),
  },
  (t) => [index('expertise_revisions_entry_idx').on(t.companyId, t.entryId)],
);

export const decisions = pgTable(
  'decisions',
  {
    id: id(),
    companyId: companyRef(),
    category: text('category').notNull(),
    action: text('action').notNull(),
    title: text('title').notNull(),
    rationale: text('rationale').notNull(),
    platform: text('platform'),
    campaignId: text('campaign_id'),
    campaignName: text('campaign_name'),
    kpi: text('kpi').notNull(),
    expected: text('expected', { enum: ['up', 'down'] }).notNull(),
    reviewAfterDays: integer('review_after_days').notNull(),
    reportId: uuid('report_id'),
    recommendationKey: text('recommendation_key'),
    expertiseIds: jsonb('expertise_ids').$type<string[]>().notNull().default([]),
    decidedBy: uuid('decided_by'),
    decidedAt: timestamp('decided_at', { withTimezone: true }).notNull().defaultNow(),
    reviewAt: timestamp('review_at', { withTimezone: true }).notNull(),
    baseline: doublePrecision('baseline'),
    after: doublePrecision('after'),
    changePct: doublePrecision('change_pct'),
    outcome: text('outcome', { enum: ['pending', 'success', 'failure', 'inconclusive'] })
      .notNull()
      .default('pending'),
    judgedBy: text('judged_by', { enum: ['auto', 'manual'] }),
    outcomeNote: text('outcome_note').notNull().default(''),
    mock: boolean('mock').notNull().default(false),
  },
  (t) => [
    index('decisions_company_idx').on(t.companyId, t.decidedAt),
    index('decisions_review_idx').on(t.outcome, t.reviewAt),
  ],
);

export const intelligenceReports = pgTable(
  'intelligence_reports',
  {
    id: id(),
    companyId: companyRef(),
    createdBy: uuid('created_by'),
    rangeFrom: date('range_from').notNull(),
    rangeTo: date('range_to').notNull(),
    mock: boolean('mock').notNull(),
    /** 'live' = connected accounts; 'historical_import' = an uploaded past-performance file. */
    source: text('source', { enum: ['live', 'historical_import'] })
      .notNull()
      .default('live'),
    label: text('label').notNull().default(''),
    body: jsonb('body').$type<Record<string, unknown>>().notNull(),
    createdAt: createdAt(),
  },
  (t) => [index('intelligence_reports_company_idx').on(t.companyId, t.createdAt)],
);

/** Founder verdicts on recommendations (Phase 23): append-only, versioned per recommendation. */
export const recommendationFeedback = pgTable(
  'recommendation_feedback',
  {
    id: id(),
    companyId: companyRef(),
    reportId: uuid('report_id')
      .notNull()
      .references(() => intelligenceReports.id, { onDelete: 'cascade' }),
    recommendationKey: text('recommendation_key').notNull(),
    category: text('category').notNull(),
    action: text('action').notNull(),
    verdict: text('verdict', { enum: ['agree', 'partly', 'disagree'] }).notNull(),
    correctedAction: text('corrected_action').notNull().default(''),
    reasoning: text('reasoning').notNull(),
    version: integer('version').notNull(),
    createdBy: uuid('created_by'),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex('recommendation_feedback_version_uq').on(
      t.companyId,
      t.recommendationKey,
      t.version,
    ),
  ],
);

export const intelligenceSettings = pgTable('intelligence_settings', {
  companyId: uuid('company_id')
    .primaryKey()
    .references(() => companies.id, { onDelete: 'cascade' }),
  grossMarginPct: doublePrecision('gross_margin_pct'),
  updatedAt: updatedAt(),
});

/**
 * Every platform change applied through an approval (Phase 22, ADR-0035), with the state before
 * it, so it can be rolled back through a new approval. Append-only except the rollback link.
 */
export const adChanges = pgTable(
  'ad_changes',
  {
    id: id(),
    companyId: companyRef(),
    connectionId: uuid('connection_id')
      .notNull()
      .references(() => adConnections.id, { onDelete: 'cascade' }),
    platform: text('platform').notNull(),
    mock: boolean('mock').notNull(),
    level: text('level').notNull(),
    entityId: text('entity_id').notNull(),
    entityName: text('entity_name').notNull().default(''),
    change: jsonb('change')
      .$type<{ status?: 'paused' | 'active'; dailyBudget?: number }>()
      .notNull(),
    /** State before the change, read from the platform; null when it could not be read. */
    before: jsonb('before').$type<{ status?: string; dailyBudget?: number | null } | null>(),
    applied: boolean('applied').notNull(),
    approvalId: uuid('approval_id'),
    appliedBy: uuid('applied_by'),
    /** Set once a rollback approval has been requested for this change. */
    rollbackApprovalId: uuid('rollback_approval_id'),
    /** The change this one rolls back, if it is a rollback. */
    rollbackOf: uuid('rollback_of'),
    createdAt: createdAt(),
  },
  (t) => [index('ad_changes_company_created_idx').on(t.companyId, t.createdAt)],
);

/** Stored daily action plans (Phase 22): monitoring signals and what to do about them. */
export const actionPlans = pgTable(
  'action_plans',
  {
    id: id(),
    companyId: companyRef(),
    day: date('day', { mode: 'string' }).notNull(),
    mock: boolean('mock').notNull(),
    signals: jsonb('signals').$type<unknown[]>().notNull(),
    items: jsonb('items').$type<unknown[]>().notNull(),
    trigger: text('trigger', { enum: ['schedule', 'manual'] }).notNull(),
    createdBy: uuid('created_by'),
    createdAt: createdAt(),
  },
  (t) => [index('action_plans_company_created_idx').on(t.companyId, t.createdAt)],
);
