import { Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import {
  AD_PLATFORMS,
  ErrorCode,
  type AdAppInput,
  type AdAppView,
  type AdPlatform,
} from '@amos/shared';
import { AppException } from '../common/errors/app.exception.js';
import type { RequestMeta } from '../common/http/request-meta.js';
import { AuditService } from '../audit/audit.service.js';
import { Db } from '../database/db.service.js';
import { adPlatformApps } from '../database/schema/index.js';
import { SecretVault } from '../security/secret-vault.service.js';
import {
  API_VERSION_PATTERN,
  DEFAULT_API_VERSIONS,
  type AdAppConfig,
} from './adapters/live/common.js';

type Row = typeof adPlatformApps.$inferSelect;
interface SealedSecrets {
  clientSecret: string;
  developerToken?: string;
}

export const appSecretContext = (platform: string) => `ad_platform_app:${platform}`;

/** Capabilities of the live adapters (kept here so the admin UI can show them without a call). */
export const LIVE_CAPABILITIES: Record<AdPlatform, AdAppView['capabilities']> = {
  meta: { leads: true, createAdSet: true, createAd: true, budgetLevel: 'campaign' },
  tiktok: { leads: false, createAdSet: false, createAd: false, budgetLevel: 'campaign' },
  snapchat: { leads: false, createAdSet: true, createAd: true, budgetLevel: 'ad_set' },
  google: { leads: true, createAdSet: true, createAd: false, budgetLevel: 'campaign' },
};

/**
 * Developer-app credentials for the live ad adapters (ADR-0028). Platform-admin only; the
 * secret and the Google developer token are envelope-encrypted and never returned. Changes are
 * written to the platform audit log.
 */
@Injectable()
export class AdAppsService {
  private cache: { at: number; rows: Map<AdPlatform, Row> } | null = null;

  constructor(
    private readonly db: Db,
    private readonly vault: SecretVault,
    private readonly audit: AuditService,
  ) {}

  private async rows(): Promise<Map<AdPlatform, Row>> {
    if (this.cache && Date.now() - this.cache.at < 30_000) return this.cache.rows;
    const rows = await this.db.tx({}, (tx) => tx.select().from(adPlatformApps));
    const map = new Map(rows.map((r) => [r.platform, r]));
    this.cache = { at: Date.now(), rows: map };
    return map;
  }

  /** Decrypted config of an enabled app, or null (the platform then runs in mock mode). */
  async config(platform: AdPlatform): Promise<(AdAppConfig & { updatedAt: number }) | null> {
    const r = (await this.rows()).get(platform);
    if (!r?.enabled) return null;
    const s = JSON.parse(
      this.vault.decrypt(
        {
          keyVersion: r.secretKeyVersion,
          wrappedKey: r.secretWrappedKey,
          ciphertext: r.secretCiphertext,
        },
        appSecretContext(platform),
      ),
    ) as SealedSecrets;
    return {
      clientId: r.clientId,
      clientSecret: s.clientSecret,
      apiVersion: r.apiVersion,
      ...(s.developerToken ? { developerToken: s.developerToken } : {}),
      ...(r.loginCustomerId ? { loginCustomerId: r.loginCustomerId } : {}),
      updatedAt: r.updatedAt.getTime(),
    };
  }

  async list(): Promise<AdAppView[]> {
    const rows = await this.rows();
    return AD_PLATFORMS.map((p) => {
      const r = rows.get(p);
      let secrets: SealedSecrets | null = null;
      if (r)
        secrets = JSON.parse(
          this.vault.decrypt(
            {
              keyVersion: r.secretKeyVersion,
              wrappedKey: r.secretWrappedKey,
              ciphertext: r.secretCiphertext,
            },
            appSecretContext(p),
          ),
        ) as SealedSecrets;
      return {
        platform: p,
        configured: Boolean(r),
        enabled: r?.enabled ?? false,
        clientId: r?.clientId ?? '',
        apiVersion: r?.apiVersion ?? DEFAULT_API_VERSIONS[p],
        defaultApiVersion: DEFAULT_API_VERSIONS[p],
        loginCustomerId: r?.loginCustomerId ?? '',
        hasClientSecret: Boolean(secrets?.clientSecret),
        hasDeveloperToken: Boolean(secrets?.developerToken),
        updatedAt: r?.updatedAt.toISOString() ?? null,
        capabilities: LIVE_CAPABILITIES[p],
      };
    });
  }

  async upsert(
    actor: { userId: string; meta: RequestMeta },
    platform: AdPlatform,
    input: AdAppInput,
  ): Promise<AdAppView> {
    if (!API_VERSION_PATTERN[platform].test(input.apiVersion))
      throw new AppException(
        ErrorCode.VALIDATION_FAILED,
        'This API version format does not match the platform.',
        [{ path: 'apiVersion', message: `e.g. ${DEFAULT_API_VERSIONS[platform]}` }],
      );
    if (platform !== 'google' && (input.developerToken || input.loginCustomerId))
      throw new AppException(
        ErrorCode.VALIDATION_FAILED,
        'Developer token and manager id are Google Ads only.',
      );
    const current = (await this.rows()).get(platform);
    let prev: SealedSecrets | null = null;
    if (current)
      prev = JSON.parse(
        this.vault.decrypt(
          {
            keyVersion: current.secretKeyVersion,
            wrappedKey: current.secretWrappedKey,
            ciphertext: current.secretCiphertext,
          },
          appSecretContext(platform),
        ),
      ) as SealedSecrets;
    const clientSecret = input.clientSecret ?? prev?.clientSecret;
    if (!clientSecret)
      throw new AppException(ErrorCode.VALIDATION_FAILED, 'The client secret is required.', [
        { path: 'clientSecret', message: 'Required' },
      ]);
    const developerToken = input.developerToken ?? prev?.developerToken;
    if (platform === 'google' && input.enabled && !developerToken)
      throw new AppException(ErrorCode.VALIDATION_FAILED, 'Google Ads needs a developer token.', [
        { path: 'developerToken', message: 'Required' },
      ]);
    const sealed = this.vault.encrypt(
      JSON.stringify({ clientSecret, ...(developerToken ? { developerToken } : {}) }),
      appSecretContext(platform),
    );
    const values = {
      enabled: input.enabled,
      clientId: input.clientId,
      apiVersion: input.apiVersion,
      loginCustomerId: (input.loginCustomerId ?? current?.loginCustomerId ?? '').replace(/-/g, ''),
      secretKeyVersion: sealed.keyVersion,
      secretWrappedKey: sealed.wrappedKey,
      secretCiphertext: sealed.ciphertext,
      updatedBy: actor.userId,
    };
    await this.db.tx({}, async (tx) => {
      await tx
        .insert(adPlatformApps)
        .values({ platform, ...values })
        .onConflictDoUpdate({
          target: adPlatformApps.platform,
          set: { ...values, updatedAt: sql`now()` },
        });
      await this.audit.record(
        tx,
        {
          action: 'admin.ad_app_update',
          companyId: null,
          actorUserId: actor.userId,
          targetType: 'ad_platform',
          targetId: platform,
          metadata: {
            enabled: input.enabled,
            apiVersion: input.apiVersion,
            secretChanged: Boolean(input.clientSecret),
            developerTokenChanged: Boolean(input.developerToken),
          },
        },
        actor.meta,
      );
    });
    this.cache = null;
    const view = (await this.list()).find((v) => v.platform === platform);
    if (!view) throw new AppException(ErrorCode.INTERNAL_ERROR, 'Saved configuration not found.');
    return view;
  }
}
