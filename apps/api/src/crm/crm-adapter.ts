import type { LeadContact, LeadStatus } from '@amos/shared';

/** A lead as delivered by a CRM. Adapters never write to the CRM in Phase 10 (read-only sync). */
export interface CrmLead {
  externalId: string;
  contact: LeadContact;
  status: LeadStatus;
  platform: string | null;
  externalCampaignId: string | null;
  valueMicros: number;
  currency: string;
  leadDate: string;
}

export interface CrmCampaignHint {
  platform: string;
  campaignId: string;
  leads: number;
  currency: string;
}

/**
 * Provider-neutral contract for the demo CRM sync (ADR-0020); only the mock below implements it.
 * The real HubSpot / Zoho / Salesforce connectors live in `connectors/` (ADR-0033).
 */
export interface CrmAdapter {
  readonly provider: string;
  readonly mock: boolean;
  fetchLeads(input: { campaigns: CrmCampaignHint[]; today: string }): Promise<CrmLead[]>;
}

/** Deterministic pseudo-random in [0,1) from a string (stable synthetic data across syncs). */
function unit(seed: string): number {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i++) h = Math.imul(h ^ seed.charCodeAt(i), 16777619);
  return ((h >>> 0) % 10000) / 10000;
}

/**
 * MOCK CRM: synthesises leads for campaigns that reported platform leads, so lead quality and
 * attribution can be exercised end to end. Contacts use the reserved example.com domain.
 * Never presented as real CRM data (`mock: true` on every lead).
 */
export class MockCrmAdapter implements CrmAdapter {
  readonly provider = 'mock_crm';
  readonly mock = true;

  fetchLeads(input: { campaigns: CrmCampaignHint[]; today: string }): Promise<CrmLead[]> {
    const out: CrmLead[] = [];
    for (const c of input.campaigns) {
      const n = Math.min(40, Math.max(0, Math.round(c.leads * 0.8)));
      for (let i = 0; i < n; i++) {
        const key = `${c.platform}:${c.campaignId}:${String(i)}`;
        const r = unit(key);
        const status: LeadStatus =
          r < 0.08
            ? 'won'
            : r < 0.25
              ? 'qualified'
              : r < 0.45
                ? 'contacted'
                : r < 0.6
                  ? 'unqualified'
                  : r < 0.68
                    ? 'lost'
                    : 'new';
        const business = unit(`${key}:mail`) < 0.6;
        const day = new Date(`${input.today}T00:00:00Z`);
        day.setUTCDate(day.getUTCDate() - Math.floor(unit(`${key}:d`) * 28));
        out.push({
          externalId: `mock-${c.platform}-${c.campaignId}-${String(i)}`,
          contact: {
            name: `Sample Lead ${String(i + 1)}`,
            email: business
              ? `lead${String(i + 1)}@company${String(i % 7)}.example.com`
              : `lead${String(i + 1)}@example.com`,
            ...(unit(`${key}:p`) < 0.7
              ? { phone: `+1 555 01${String(i % 100).padStart(2, '0')}` }
              : {}),
            ...(business ? { company: `Example Co ${String(i % 7)}` } : {}),
          },
          status,
          platform: c.platform,
          externalCampaignId: c.campaignId,
          valueMicros: status === 'won' ? Math.round(200 + unit(`${key}:v`) * 1800) * 1_000_000 : 0,
          currency: c.currency,
          leadDate: day.toISOString().slice(0, 10),
        });
      }
    }
    return Promise.resolve(out);
  }
}
