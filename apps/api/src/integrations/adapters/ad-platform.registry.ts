import { Inject, Injectable } from '@nestjs/common';
import { AD_PLATFORMS, ErrorCode, type AdPlatform } from '@amos/shared';
import { AppException } from '../../common/errors/app.exception.js';
import { ENV, type Env } from '../../config/env.js';
import { AdAppsService } from '../ad-apps.service.js';
import type { FetchLike } from '../http/ad-http.js';
import type { AdPlatformAdapter } from './ad-platform.adapter.js';
import type { AdAppConfig } from './live/common.js';
import { GoogleAdsAdapter } from './live/google.adapter.js';
import { MetaAdapter } from './live/meta.adapter.js';
import { SnapchatAdapter } from './live/snapchat.adapter.js';
import { TikTokAdapter } from './live/tiktok.adapter.js';
import { MockAdPlatformAdapter, MockOAuthServer } from './mock-ad-platform.adapter.js';

const LIVE: Record<
  AdPlatform,
  new (app: AdAppConfig, deps: { fetch?: FetchLike; timeoutMs?: number }) => AdPlatformAdapter
> = {
  meta: MetaAdapter,
  tiktok: TikTokAdapter,
  snapchat: SnapchatAdapter,
  google: GoogleAdsAdapter,
};

/**
 * Ad-platform adapters (ADR-0017, ADR-0028). A platform whose developer app is configured and
 * enabled by a platform admin uses its live adapter; otherwise the clearly labelled mock.
 * Existing connections keep the mode they were created with. Live adapters are rebuilt when the
 * app configuration changes.
 */
@Injectable()
export class AdPlatformRegistry {
  readonly mockServer = new MockOAuthServer();
  readonly appBaseUrl: string;
  private readonly mocks = new Map<AdPlatform, MockAdPlatformAdapter>();
  private readonly live = new Map<AdPlatform, { at: number; adapter: AdPlatformAdapter }>();
  /** Test seam: replaces `fetch` for live adapters. */
  liveFetch: FetchLike | undefined;

  constructor(
    @Inject(ENV) env: Env,
    private readonly apps: AdAppsService,
  ) {
    this.appBaseUrl = (env.APP_BASE_URL ?? env.CORS_ORIGINS[0] ?? 'http://localhost:5173').replace(
      /\/$/,
      '',
    );
    for (const p of AD_PLATFORMS)
      this.mocks.set(
        p,
        new MockAdPlatformAdapter(
          p,
          this.mockServer,
          `${this.appBaseUrl}/api/v1/integrations/mock-oauth/authorize`,
        ),
      );
  }

  private platform(platform: string): AdPlatform {
    if (!(AD_PLATFORMS as readonly string[]).includes(platform))
      throw new AppException(ErrorCode.NOT_FOUND, 'Unknown ad platform.');
    return platform as AdPlatform;
  }

  mock(platform: string): MockAdPlatformAdapter {
    const m = this.mocks.get(this.platform(platform));
    if (!m) throw new AppException(ErrorCode.NOT_FOUND, 'Unknown ad platform.');
    return m;
  }

  /** The adapter for a mode. Live fails closed when the app is not (or no longer) enabled. */
  async get(platform: string, mode: 'mock' | 'live'): Promise<AdPlatformAdapter> {
    const p = this.platform(platform);
    if (mode === 'mock') return this.mock(p);
    const cfg = await this.apps.config(p);
    if (!cfg)
      throw new AppException(
        ErrorCode.INTEGRATION_NOT_CONFIGURED,
        'The live integration for this platform is not enabled on this installation.',
      );
    const cached = this.live.get(p);
    if (cached && cached.at === cfg.updatedAt) return cached.adapter;
    const adapter = new LIVE[p](cfg, {
      ...(this.liveFetch ? { fetch: this.liveFetch } : {}),
      timeoutMs: 30_000,
    });
    this.live.set(p, { at: cfg.updatedAt, adapter });
    return adapter;
  }

  /** Mode used for new connections: live when the developer app is enabled. */
  async modeFor(platform: string): Promise<'mock' | 'live'> {
    return (await this.apps.config(this.platform(platform))) ? 'live' : 'mock';
  }

  get redirectUri(): string {
    return `${this.appBaseUrl}/api/v1/integrations/oauth/callback`;
  }

  async list() {
    return Promise.all(
      AD_PLATFORMS.map(async (p) => ({ platform: p, mode: await this.modeFor(p) })),
    );
  }
}
