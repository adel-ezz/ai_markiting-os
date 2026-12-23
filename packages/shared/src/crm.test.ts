import { describe, expect, it } from 'vitest';
import {
  addToFunnel,
  emptyFunnel,
  eventsToRows,
  stageToLead,
  funnelRates,
  mapLeadCsv,
  maskContact,
  parseCsv,
  scoreLead,
} from './crm.js';
import { computeKpis, emptyTotals } from './analytics.js';

describe('lead scoring', () => {
  it('is explainable: score equals the clamped sum of its reasons', () => {
    const s = scoreLead({
      contact: { email: 'a@acme.example.com', phone: '+1 555 0100', company: 'Acme', name: 'A' },
      status: 'qualified',
      attributed: true,
      value: 5,
    });
    expect(s.score).toBe(100); // 20+15+10+5+10+10+30 = 100
    expect(s.reasons.map((r) => r.code)).toContain('business_email');
  });
  it('ranks personal email below business email and never goes negative', () => {
    const p = scoreLead({
      contact: { email: 'x@gmail.com' },
      status: 'new',
      attributed: false,
      value: 0,
    });
    const b = scoreLead({
      contact: { email: 'x@acme.io' },
      status: 'new',
      attributed: false,
      value: 0,
    });
    expect(p.score).toBeLessThan(b.score);
    expect(
      scoreLead({ contact: null, status: 'unqualified', attributed: false, value: 0 }).score,
    ).toBe(0);
  });
});

describe('masking', () => {
  it('hides identifying parts of contact details', () => {
    expect(maskContact({ name: 'Ada', email: 'ada@x.org', phone: '+44 1234 5678' })).toEqual({
      name: 'A***',
      email: 'a***@x.org',
      phone: '***78',
    });
  });
});

describe('CSV parsing', () => {
  it('handles BOM, quotes, escaped quotes, CRLF and blank lines', () => {
    expect(parseCsv('﻿a,b\r\n"x, y","say ""hi"""\n\n1,\n')).toEqual([
      ['a', 'b'],
      ['x, y', 'say "hi"'],
      ['1', ''],
    ]);
  });
  it('maps rows, reports invalid lines and rejects unknown columns', () => {
    const r = mapLeadCsv(parseCsv('email,status\nok@x.org,won\nbad,new\n,maybe'));
    expect(r.ok).toHaveLength(1);
    expect(r.ok[0]?.row.statusProvided).toBe(true);
    expect(r.errors.map((e) => e.line)).toEqual([3, 4]);
    expect(mapLeadCsv(parseCsv('password\nx')).errors[0]?.message).toMatch(/Unknown/);
  });
});

describe('funnel and CRM KPIs', () => {
  it('counts won as qualified and computes rates without dividing by zero', () => {
    const f = emptyFunnel();
    addToFunnel(f, { status: 'new', qualified: false, valueMicros: 0 });
    addToFunnel(f, { status: 'won', qualified: true, valueMicros: 2_000_000 });
    addToFunnel(f, { status: 'qualified', qualified: true, valueMicros: 0 });
    addToFunnel(f, { status: 'unqualified', qualified: false, valueMicros: 0 });
    expect(f).toMatchObject({
      leads: 4,
      contacted: 3,
      qualified: 2,
      won: 1,
      wonValueMicros: 2_000_000,
    });
    expect(funnelRates(f, 1_000_000)).toEqual({
      leadQualityRate: 50,
      closeRate: 50,
      leadToCustomerRate: 25,
      cacMicros: 1_000_000,
      crmRoas: 2,
      bookingRate: 0,
      showRate: null,
      costPerAttendanceMicros: null,
    });
    expect(funnelRates(emptyFunnel(), 0)).toMatchObject({
      leadQualityRate: null,
      cacMicros: null,
      crmRoas: null,
    });
  });
  it('counts attended as booked and reports booking and show-up rates', () => {
    const f = emptyFunnel();
    addToFunnel(f, { status: 'qualified', qualified: true, valueMicros: 0, booked: true });
    addToFunnel(f, { status: 'won', qualified: true, valueMicros: 0, attended: true });
    addToFunnel(f, { status: 'new', qualified: false, valueMicros: 0 });
    addToFunnel(f, { status: 'new', qualified: false, valueMicros: 0 });
    expect(f).toMatchObject({ leads: 4, booked: 2, attended: 1 });
    expect(funnelRates(f, 3_000_000)).toMatchObject({
      bookingRate: 50,
      showRate: 50,
      costPerAttendanceMicros: 3_000_000,
    });
  });
  it('maps CRM stages and webhook events to import rows', () => {
    expect(stageToLead('attended')).toEqual({ booked: true, attended: true });
    expect(stageToLead('won')).toEqual({ status: 'won' });
    const [row] = eventsToRows(
      [{ externalId: 'e1', stage: 'booked', email: 'a@b.co', occurredAt: '2026-02-03T10:00:00Z' }],
      'EUR',
    );
    expect(row).toEqual({
      externalId: 'e1',
      statusProvided: false,
      lead: {
        contact: { email: 'a@b.co' },
        status: 'new',
        currency: 'EUR',
        leadDate: '2026-02-03',
        booked: true,
      },
    });
  });
  it('uses CRM leads as the lead-quality denominator when present', () => {
    const t = {
      ...emptyTotals(),
      leads: 100,
      spendMicros: 50_000_000,
      crmLeads: 40,
      qualifiedLeads: 10,
      newCustomers: 5,
    };
    const k = computeKpis(t);
    expect(k.lead_quality_rate).toBe(25);
    expect(k.cac).toBe(10);
  });
});
