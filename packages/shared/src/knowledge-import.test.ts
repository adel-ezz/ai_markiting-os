import { describe, expect, it } from 'vitest';
import {
  campaignsFromPerformanceTable,
  expertiseFromTable,
  expertiseFromText,
  importDate,
} from './knowledge-import.js';

describe('founder knowledge import mapping', () => {
  it('maps table rows to disabled drafts and reports invalid rows', () => {
    const { entries, errors } = expertiseFromTable([
      ['Title', 'Body', 'Platforms', 'Benchmark KPI', 'Benchmark good', 'Benchmark poor'],
      ['CPL range', 'Typical clinic cost per lead.', 'meta|tiktok', 'cpl', '8', '25'],
      ['Bad benchmark', 'Good worse than poor.', '', 'cpl', '30', '10'],
      ['x', 'too short', '', '', '', ''],
    ]);
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      kind: 'benchmark',
      enabled: false,
      tags: { platforms: ['meta', 'tiktok'] },
      benchmark: { kpi: 'cpl', good: 8, poor: 25 },
    });
    expect(errors.map((e) => e.row)).toEqual([2, 3]);
    expect(expertiseFromTable([['body']]).errors[0]?.row).toBe(0);
  });

  it('splits long document text into numbered drafts within the body limit', () => {
    const para = 'A'.repeat(3000);
    const drafts = expertiseFromText('Playbook.pdf', `${para}\n\n${para}\n\n${para}`);
    expect(drafts.map((d) => d.title)).toEqual([
      'Playbook (1/3)',
      'Playbook (2/3)',
      'Playbook (3/3)',
    ]);
    expect(drafts.every((d) => d.body.length <= 4000 && !d.enabled)).toBe(true);
    expect(expertiseFromText('x', 'tiny')).toEqual([]);
  });

  it('aggregates performance rows per campaign with CRM columns and date range', () => {
    const r = campaignsFromPerformanceTable([
      ['campaign', 'from', 'to', 'currency', 'spend', 'leads', 'won', 'won_value', 'objective'],
      ['A', '2026-01-01', '2026-01-31', 'usd', '1,000', '10', '1', '500', 'lead generation'],
      ['A', '46054', '2026-02-28', 'USD', '1000', '20', '2', '900', ''],
      ['A', '2026-03-01', '2026-03-31', 'EUR', '5', '1', '0', '0', ''],
      ['B', '2026-01-01', '2026-01-31', 'USD', '-3', '1', '0', '0', ''],
    ]);
    expect(r.range).toEqual({ from: '2026-01-01', to: '2026-02-28' });
    expect(r.campaigns).toHaveLength(1);
    expect(r.campaigns[0]).toMatchObject({
      campaignId: 'hist-a',
      platform: 'imported',
      objective: 'lead_generation',
      mock: false,
      totals: { spendMicros: 2000e6, leads: 30 },
      crm: { leads: 30, won: 3, wonValueMicros: 1400e6 },
    });
    expect(r.errors.map((e) => e.row)).toEqual([3, 4]);
    expect(importDate('46054')).toBe('2026-02-01');
    expect(importDate('2026-02-30')).toBe(null);
  });
});
