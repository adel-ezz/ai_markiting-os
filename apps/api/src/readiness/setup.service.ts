import { Injectable, Logger } from '@nestjs/common';
import type { SetupStatus, SetupStep, SetupStepId, SetupStepState } from '@amos/shared';
import type { AuthContext, TenantContext } from '../auth/auth.context.js';
import type { RequestMeta } from '../common/http/request-meta.js';
import { SpendControlsService } from '../campaigns/spend-controls.service.js';
import { CompaniesService } from '../companies/companies.service.js';
import { InvitationsService } from '../companies/invitations.service.js';
import { IntegrationsService } from '../integrations/integrations.service.js';
import { LicenseService } from '../licensing/license.service.js';
import { ResourcesService } from '../resources/resources.service.js';
import { AiReadinessService } from './ai-readiness.service.js';

const SECTIONS: Record<SetupStepId, string> = {
  profile: 'profile',
  brand: 'brand',
  product: 'products',
  audience: 'audiences',
  team: 'members',
  ai: 'ai-settings',
  ads: 'integrations',
  spend: 'spend-controls',
  targets: 'media-buying-targets',
  license: 'overview',
};
/** Needed before real campaigns; the rest improve results but are optional. */
const REQUIRED = new Set<SetupStepId>(['profile', 'brand', 'ai', 'ads', 'spend', 'license']);

/**
 * Computes a company's setup checklist from live state (ADR-0031). Read-only: it never calls an
 * external provider and never reports a live integration as verified — `done` for AI or ads
 * means a non-mock adapter is configured, nothing more.
 */
@Injectable()
export class SetupService {
  private readonly log = new Logger(SetupService.name);

  constructor(
    private readonly resources: ResourcesService,
    private readonly companies: CompaniesService,
    private readonly invitations: InvitationsService,
    private readonly ai: AiReadinessService,
    private readonly integrations: IntegrationsService,
    private readonly spend: SpendControlsService,
    private readonly license: LicenseService,
  ) {}

  async status(tenant: TenantContext, auth: AuthContext, meta: RequestMeta): Promise<SetupStatus> {
    const actor = {
      companyId: tenant.companyId,
      userId: auth.userId,
      permissions: tenant.permissions,
    };
    // One failing check marks its own step for attention instead of failing the checklist.
    const safe = async <T>(id: SetupStepId, f: () => Promise<T>): Promise<T | Error> => {
      try {
        return await f();
      } catch (e) {
        this.log.warn(`setup check ${id} failed: ${e instanceof Error ? e.message : 'unknown'}`);
        return e instanceof Error ? e : new Error('unknown');
      }
    };
    const [profile, brand, products, audiences, members, invites, ai, ads, spend, targets] =
      await Promise.all([
        safe('profile', () => this.resources.getSingleton(actor, 'company_profile')),
        safe('brand', () => this.resources.getSingleton(actor, 'brand_kit')),
        safe('product', () => this.resources.list(actor, 'product', { limit: 1 })),
        safe('audience', () => this.resources.list(actor, 'audience', { limit: 1 })),
        safe('team', () => this.companies.listMembers(tenant, auth)),
        safe('team', () => this.invitations.list(tenant, auth)),
        safe('ai', () => this.ai.readiness({ ...actor, meta })),
        safe('ads', () => this.integrations.list(actor)),
        safe('spend', () => this.spend.view(actor)),
        safe('targets', () => this.resources.getSingleton(actor, 'media_buying_targets')),
      ]);

    const steps: SetupStep[] = [];
    const add = (id: SetupStepId, state: SetupStepState, detail: string | null = null) =>
      steps.push({ id, state, required: REQUIRED.has(id), section: SECTIONS[id], detail });
    const failed = (v: unknown): v is Error => v instanceof Error;

    if (failed(profile)) add('profile', 'attention', 'check_failed');
    else add('profile', profile?.status === 'complete' ? 'done' : 'todo');
    if (failed(brand)) add('brand', 'attention', 'check_failed');
    else add('brand', brand ? 'done' : 'todo');
    if (failed(products)) add('product', 'attention', 'check_failed');
    else add('product', products.length > 0 ? 'done' : 'todo');
    if (failed(audiences)) add('audience', 'attention', 'check_failed');
    else add('audience', audiences.length > 0 ? 'done' : 'todo');

    if (failed(members) || failed(invites)) add('team', 'attention', 'check_failed');
    else {
      const pending = invites.filter((i) => i.status === 'pending').length;
      add('team', members.length > 1 || pending > 0 ? 'done' : 'todo');
    }

    if (failed(ai)) add('ai', 'attention', 'check_failed');
    else {
      const text = ai.capabilities.find((c) => c.capability === 'text');
      if (!text) add('ai', 'attention', 'check_failed');
      else if (text.ready) add('ai', 'done');
      else if (text.mock) add('ai', 'mock', 'mock_provider_selected');
      else add('ai', 'attention', text.issues[0] ?? null);
    }

    if (failed(ads)) add('ads', 'attention', 'check_failed');
    else {
      const active = ads.filter((c) => c.status === 'active');
      if (active.some((c) => c.mode === 'live')) add('ads', 'done');
      else if (active.length > 0) add('ads', 'mock', 'mock_connection_only');
      else if (ads.length > 0) add('ads', 'attention', 'connection_not_active');
      else add('ads', 'todo');
    }

    if (failed(spend)) add('spend', 'attention', 'check_failed');
    else if (spend.emergencyStop) add('spend', 'attention', 'emergency_stop_active');
    else add('spend', spend.configured ? 'done' : 'todo');

    if (failed(targets)) add('targets', 'attention', 'check_failed');
    else add('targets', targets ? 'done' : 'todo');

    const lic = this.license.status();
    if (lic.state === 'valid') add('license', 'done');
    else if (lic.state === 'development') add('license', 'mock', 'development');
    else add('license', 'attention', lic.state);

    const required = steps.filter((s) => s.required);
    const done = required.filter((s) => s.state === 'done').length;
    return {
      steps,
      progress: { done, total: required.length },
      readyForLive: done === required.length,
    };
  }
}
