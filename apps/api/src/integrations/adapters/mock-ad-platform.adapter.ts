import { createHash, randomBytes } from 'node:crypto';
import type { AdPlatform } from '@amos/shared';
import { verifyS256 } from '../pkce.js';
import type {
  AdAccount,
  AdapterCapabilities,
  AdPlatformAdapter,
  AdSetSpec,
  AdSpec,
  EntityLevel,
  AdSetInsightRecord,
  AdLevelInsightRecord,
  InsightRecord,
  LeadRecord,
  MediaUpload,
  StructureEntity,
  TokenSet,
} from './ad-platform.adapter.js';

interface PendingCode {
  platform: AdPlatform;
  challenge: string;
  redirectUri: string;
  expiresAt: number;
}

/**
 * In-process simulation of a platform's OAuth server (mock mode only). It enforces the same rules
 * a real server does: single-use codes, 5-minute expiry, exact redirect URI match and PKCE S256.
 */
export class MockOAuthServer {
  private readonly codes = new Map<string, PendingCode>();
  private readonly tokens = new Set<string>();

  issueCode(p: Omit<PendingCode, 'expiresAt'>): string {
    const code = randomBytes(24).toString('base64url');
    this.codes.set(code, { ...p, expiresAt: Date.now() + 5 * 60_000 });
    return code;
  }

  redeem(platform: AdPlatform, code: string, verifier: string, redirectUri: string): TokenSet {
    const pending = this.codes.get(code);
    this.codes.delete(code); // single use, even when the checks below fail
    if (!pending || pending.platform !== platform || pending.expiresAt < Date.now())
      throw new Error('invalid_grant');
    if (pending.redirectUri !== redirectUri) throw new Error('invalid_grant: redirect_uri');
    if (!verifyS256(verifier, pending.challenge)) throw new Error('invalid_grant: pkce');
    return this.mint();
  }

  mint(): TokenSet {
    const accessToken = `mock_at_${randomBytes(24).toString('base64url')}`;
    this.tokens.add(accessToken);
    return {
      accessToken,
      refreshToken: `mock_rt_${randomBytes(24).toString('base64url')}`,
      expiresInSec: 3600,
      scopes: ['ads_read', 'ads_management'],
    };
  }

  valid(token: string): boolean {
    return this.tokens.has(token);
  }
}

const CAMPAIGNS = [
  { suffix: '001', name: 'Brand awareness — always on', objective: 'awareness' },
  { suffix: '002', name: 'Website traffic — spring', objective: 'traffic' },
  { suffix: '003', name: 'Lead generation — demo requests', objective: 'lead_generation' },
  { suffix: '004', name: 'Sales — best sellers', objective: 'sales' },
  { suffix: '005', name: 'Video views — product story', objective: 'video_views' },
];

function rng(seed: string): () => number {
  let h = createHash('sha256').update(seed).digest();
  let i = 0;
  return () => {
    if (i + 4 > h.length) {
      h = createHash('sha256').update(h).digest();
      i = 0;
    }
    const v = h.readUInt32BE(i) / 0xffffffff;
    i += 4;
    return v;
  };
}

function days(from: string, to: string): string[] {
  const out: string[] = [];
  for (let t = Date.parse(`${from}T00:00:00Z`); t <= Date.parse(`${to}T00:00:00Z`); t += 86_400_000)
    out.push(new Date(t).toISOString().slice(0, 10));
  return out;
}

/** Deterministic synthetic daily metrics, shaped by objective (e.g. leads only for lead gen). */
export function syntheticInsights(
  platform: string,
  accountId: string,
  range: { from: string; to: string },
  paused: ReadonlySet<string> = new Set(),
  created: readonly { id: string; name: string; objective: string }[] = [],
): InsightRecord[] {
  const rows: InsightRecord[] = [];
  const all = [
    ...CAMPAIGNS.map((c) => ({ ...c, id: `${platform}-${accountId}-${c.suffix}` })),
    ...created.map((c) => ({ ...c, suffix: c.id })),
  ];
  for (const c of all) {
    const campaignId = c.id;
    for (const day of days(range.from, range.to)) {
      const r = rng(`${campaignId}:${day}`);
      const off = paused.has(campaignId);
      const spend = off ? 0 : Math.round((40 + r() * 160) * 1_000_000);
      const impressions = off ? 0 : Math.round((spend / 1_000_000) * (90 + r() * 60));
      const reach = Math.round(impressions * (0.55 + r() * 0.25));
      const ctr = c.objective === 'awareness' ? 0.004 : 0.008 + r() * 0.012;
      const clicks = Math.round(impressions * ctr);
      const leads =
        c.objective === 'lead_generation' ? Math.round(clicks * (0.06 + r() * 0.08)) : 0;
      const purchases = c.objective === 'sales' ? Math.round(clicks * (0.02 + r() * 0.03)) : 0;
      const videoViews =
        c.objective === 'video_views' || c.objective === 'awareness'
          ? Math.round(impressions * (0.2 + r() * 0.2))
          : 0;
      rows.push({
        campaignId,
        campaignName: c.name,
        objective: c.objective,
        day,
        impressions,
        reach,
        clicks,
        landingPageViews: Math.round(clicks * 0.8),
        engagements: Math.round(impressions * (0.01 + r() * 0.02)),
        videoViews,
        thruplays: Math.round(videoViews * 0.35),
        leads,
        purchases,
        installs: 0,
        spendMicros: spend,
        revenueMicros: purchases * Math.round((35 + r() * 40) * 1_000_000),
      });
    }
  }
  return rows;
}

/**
 * Mock adapter for one platform: synthetic accounts and insights, simulated OAuth with PKCE.
 * It never contacts a real platform and cannot spend money; write operations only change
 * in-memory state (clearly labelled mode 'mock').
 */
export class MockAdPlatformAdapter implements AdPlatformAdapter {
  readonly mode = 'mock' as const;
  readonly capabilities: AdapterCapabilities = {
    leads: true,
    budgetLevel: 'campaign',
    requiresIdentity: false,
  };
  readonly paused = new Set<string>();
  readonly adSets = new Map<string, { id: string; campaignId: string; name: string }[]>();
  readonly ads = new Map<string, { id: string; adSetId: string; name: string }[]>();
  readonly media = new Set<string>();
  readonly budgets = new Map<string, number>();
  /** Campaigns created through this mock, per ad account. */
  readonly created = new Map<string, { id: string; name: string; objective: string }[]>();

  constructor(
    readonly platform: AdPlatform,
    private readonly server: MockOAuthServer,
    private readonly authorizeEndpoint: string,
  ) {}

  authorizeUrl(p: { state: string; codeChallenge: string; redirectUri: string }): string {
    const u = new URL(this.authorizeEndpoint);
    u.searchParams.set('platform', this.platform);
    u.searchParams.set('response_type', 'code');
    u.searchParams.set('state', p.state);
    u.searchParams.set('code_challenge', p.codeChallenge);
    u.searchParams.set('code_challenge_method', 'S256');
    u.searchParams.set('redirect_uri', p.redirectUri);
    return u.toString();
  }

  exchangeCode(p: { code: string; codeVerifier: string; redirectUri: string }): Promise<TokenSet> {
    try {
      return Promise.resolve(
        this.server.redeem(this.platform, p.code, p.codeVerifier, p.redirectUri),
      );
    } catch (err) {
      return Promise.reject(err instanceof Error ? err : new Error('invalid_grant'));
    }
  }

  refresh(refreshToken: string): Promise<TokenSet> {
    if (!refreshToken.startsWith('mock_rt_')) return Promise.reject(new Error('invalid_grant'));
    return Promise.resolve(this.server.mint());
  }

  private check(token: string) {
    if (!this.server.valid(token)) throw new Error('invalid_token');
  }

  accounts(accessToken: string): Promise<AdAccount[]> {
    this.check(accessToken);
    const id = createHash('sha256').update(accessToken).digest('hex').slice(0, 10);
    return Promise.resolve([
      { id: `act_${id}`, name: `Mock ${this.platform} ad account`, currency: 'USD' },
    ]);
  }

  insights(accessToken: string, accountId: string, range: { from: string; to: string }) {
    this.check(accessToken);
    return Promise.resolve(
      syntheticInsights(
        this.platform,
        accountId,
        range,
        this.paused,
        this.created.get(accountId) ?? [],
      ),
    );
  }

  /**
   * Synthetic per-ad-set split of each synthetic campaign: "audience 1" takes 60% of spend and
   * converts better than "audience 2", so audience analysis has a visible (synthetic) difference.
   */
  adSetInsights(accessToken: string, accountId: string, range: { from: string; to: string }) {
    this.check(accessToken);
    const names = new Set<string>(
      CAMPAIGNS.map((c) => `${this.platform}-${accountId}-${c.suffix}`),
    );
    const rows = syntheticInsights(this.platform, accountId, range, this.paused).filter((r) =>
      names.has(r.campaignId),
    );
    const out: AdSetInsightRecord[] = [];
    const share = (r: InsightRecord, spendShare: number, resultShare: number, n: number) => {
      const k = (v: number, f: number) => Math.round(v * f);
      out.push({
        ...r,
        adSetId: `${r.campaignId}-as${n}`,
        adSetName: `${r.campaignName} — audience ${n}`,
        impressions: k(r.impressions, spendShare),
        reach: k(r.reach, spendShare),
        clicks: k(r.clicks, spendShare),
        landingPageViews: k(r.landingPageViews, spendShare),
        engagements: k(r.engagements, spendShare),
        videoViews: k(r.videoViews, spendShare),
        thruplays: k(r.thruplays, spendShare),
        leads: k(r.leads, resultShare),
        purchases: k(r.purchases, resultShare),
        installs: k(r.installs, resultShare),
        spendMicros: k(r.spendMicros, spendShare),
        revenueMicros: k(r.revenueMicros, resultShare),
      });
    };
    for (const r of rows) {
      if (this.paused.has(`${r.campaignId}-as1`)) share(r, 0, 0, 1);
      else share(r, 0.6, 0.75, 1);
      if (this.paused.has(`${r.campaignId}-as2`)) share(r, 0, 0, 2);
      else share(r, 0.4, 0.25, 2);
    }
    return Promise.resolve(out);
  }

  /**
   * Synthetic per-ad split of "audience 1": "ad 1" is an ageing creative whose click-through rate
   * falls steadily across the window (synthetic creative fatigue); "ad 2" stays steady.
   */
  async adInsights(accessToken: string, accountId: string, range: { from: string; to: string }) {
    const sets = (await this.adSetInsights(accessToken, accountId, range)).filter((r) =>
      r.adSetId.endsWith('-as1'),
    );
    const days = [...new Set(sets.map((r) => r.day))].sort();
    const out: AdLevelInsightRecord[] = [];
    for (const r of sets) {
      const pos = days.length > 1 ? days.indexOf(r.day) / (days.length - 1) : 0;
      const ctrFactor = 1.3 - 0.8 * pos; // 1.3 → 0.5 of the ad-set average CTR
      const half = (v: number) => Math.round(v / 2);
      const clicks1 = Math.min(r.clicks, Math.round((r.clicks / 2) * ctrFactor));
      const parts: [string, number, number][] = [
        ['1', clicks1, 0.5],
        ['2', r.clicks - clicks1, 0.5],
      ];
      for (const [n, clicks] of parts)
        out.push({
          ...r,
          adId: `${r.campaignId}-ad${n}`,
          adName: `${r.campaignName} — ad ${n}`,
          impressions: half(r.impressions),
          reach: half(r.reach),
          clicks,
          landingPageViews: half(r.landingPageViews),
          engagements: half(r.engagements),
          videoViews: half(r.videoViews),
          thruplays: half(r.thruplays),
          leads: n === '1' ? half(r.leads) : r.leads - half(r.leads),
          purchases: n === '1' ? half(r.purchases) : r.purchases - half(r.purchases),
          installs: n === '1' ? half(r.installs) : r.installs - half(r.installs),
          spendMicros: n === '1' ? half(r.spendMicros) : r.spendMicros - half(r.spendMicros),
          revenueMicros:
            n === '1' ? half(r.revenueMicros) : r.revenueMicros - half(r.revenueMicros),
        });
    }
    return out;
  }

  setStatus(
    accessToken: string,
    _accountId: string,
    ref: { level: EntityLevel; id: string },
    status: 'paused' | 'active',
  ) {
    this.check(accessToken);
    if (status === 'paused') this.paused.add(ref.id);
    else this.paused.delete(ref.id);
    return Promise.resolve({ applied: true });
  }

  setDailyBudget(
    accessToken: string,
    _accountId: string,
    campaignId: string,
    amountMicros: number,
  ) {
    this.check(accessToken);
    this.budgets.set(campaignId, amountMicros);
    return Promise.resolve({ applied: true });
  }

  createCampaign(
    accessToken: string,
    accountId: string,
    spec: { name: string; objective: string; dailyBudgetMicros: number },
  ) {
    this.check(accessToken);
    const id = `mock_cmp_${randomBytes(8).toString('hex')}`;
    const list = this.created.get(accountId) ?? [];
    list.push({ id, name: spec.name, objective: spec.objective });
    this.created.set(accountId, list);
    this.paused.add(id); // created paused, activated separately
    this.budgets.set(id, spec.dailyBudgetMicros);
    return Promise.resolve({ externalId: id });
  }

  structure(accessToken: string, accountId: string): Promise<StructureEntity[]> {
    this.check(accessToken);
    const status = (id: string): 'paused' | 'active' => (this.paused.has(id) ? 'paused' : 'active');
    const out: StructureEntity[] = [];
    const campaigns = [
      ...CAMPAIGNS.map((c) => ({ ...c, id: `${this.platform}-${accountId}-${c.suffix}` })),
      ...(this.created.get(accountId) ?? []),
    ];
    for (const c of campaigns)
      out.push({
        level: 'campaign',
        id: c.id,
        parentId: null,
        name: c.name,
        status: status(c.id),
        dailyBudgetMicros: this.budgets.get(c.id) ?? 50_000_000,
        objective: c.objective,
      });
    // Each synthetic campaign has two synthetic ad sets (audiences); the first has two ads.
    for (const c of campaigns.slice(0, CAMPAIGNS.length)) {
      const adSetId = `${c.id}-as1`;
      for (const n of [1, 2])
        out.push({
          level: 'ad_set',
          id: `${c.id}-as${n}`,
          parentId: c.id,
          name: `${c.name} — audience ${n}`,
          status: status(`${c.id}-as${n}`),
          dailyBudgetMicros: null,
          objective: null,
        });
      for (const n of [1, 2])
        out.push({
          level: 'ad',
          id: `${c.id}-ad${n}`,
          parentId: adSetId,
          name: `${c.name} — ad ${n}`,
          status: status(`${c.id}-ad${n}`),
          dailyBudgetMicros: null,
          objective: null,
        });
    }
    for (const a of this.adSets.get(accountId) ?? [])
      out.push({
        level: 'ad_set',
        id: a.id,
        parentId: a.campaignId,
        name: a.name,
        status: status(a.id),
        dailyBudgetMicros: null,
        objective: null,
      });
    for (const a of this.ads.get(accountId) ?? [])
      out.push({
        level: 'ad',
        id: a.id,
        parentId: a.adSetId,
        name: a.name,
        status: status(a.id),
        dailyBudgetMicros: null,
        objective: null,
      });
    return Promise.resolve(out);
  }

  createAdSet(accessToken: string, accountId: string, spec: AdSetSpec) {
    this.check(accessToken);
    const id = `mock_adset_${randomBytes(8).toString('hex')}`;
    const list = this.adSets.get(accountId) ?? [];
    list.push({ id, campaignId: spec.campaignId, name: spec.name });
    this.adSets.set(accountId, list);
    this.paused.add(id);
    return Promise.resolve({ externalId: id });
  }

  uploadMedia(accessToken: string, _accountId: string, media: MediaUpload) {
    this.check(accessToken);
    const ref = `mock_media_${createHash('sha256').update(media.bytes).digest('hex').slice(0, 16)}`;
    this.media.add(ref);
    return Promise.resolve({ mediaRef: ref });
  }

  createAd(accessToken: string, accountId: string, spec: AdSpec) {
    this.check(accessToken);
    if (!this.media.has(spec.mediaRef)) return Promise.reject(new Error('unknown media'));
    const id = `mock_ad_${randomBytes(8).toString('hex')}`;
    const list = this.ads.get(accountId) ?? [];
    list.push({ id, adSetId: spec.adSetId, name: spec.name });
    this.ads.set(accountId, list);
    this.paused.add(id);
    return Promise.resolve({ externalId: id });
  }

  /** Synthetic lead-form submissions (example.test addresses), deterministic per day. */
  leads(accessToken: string, accountId: string, since: Date): Promise<LeadRecord[]> {
    this.check(accessToken);
    const out: LeadRecord[] = [];
    const campaignId = `${this.platform}-${accountId}-003`;
    const from = Math.max(since.getTime(), Date.now() - 30 * 86_400_000);
    for (const day of days(
      new Date(from).toISOString().slice(0, 10),
      new Date().toISOString().slice(0, 10),
    )) {
      const r = rng(`${campaignId}:leads:${day}`);
      const n = Math.floor(r() * 3);
      for (let i = 0; i < n; i++) {
        const tag = `${day.replaceAll('-', '')}${String(i)}`;
        out.push({
          externalId: `mock_lead_${this.platform}_${accountId}_${tag}`,
          createdAt: `${day}T12:00:00.000Z`,
          campaignId,
          adId: null,
          formId: 'mock_form',
          fields: { full_name: `Mock Lead ${tag}`, email: `lead${tag}@example.test` },
        });
      }
    }
    return Promise.resolve(out);
  }
}
