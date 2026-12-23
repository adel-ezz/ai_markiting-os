import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { ConversionAnalysis, ConversionRow, FunnelCounts } from '@amos/shared';
import { api } from '../../lib/api-client';
import { useAsync } from '../../lib/use-async';
import { AsyncView, Card, EmptyState, Field, MockBadge, PageHeader, formatMoney } from '../../ui';
import { day } from '../analytics/AnalyticsPage';

const pct = (v: number | null) => (v === null ? '—' : `${String(v)}%`);

/** Funnel per campaign: leads → qualified → booked → attended → won, with CRM-based CAC and ROAS (ADR-0020). */
export function LeadQualityPage({ companyId }: { companyId: string }) {
  const { t, i18n } = useTranslation();
  const [range, setRange] = useState({ from: day(-30), to: day(0) });
  const url = `/companies/${companyId}/crm/conversion?from=${range.from}&to=${range.to}`;
  const r = useAsync(() => api.get<ConversionAnalysis>(url), [url]);
  const money = (m: number | null, c: string) =>
    m === null || c === 'MIXED' ? '—' : formatMoney(m, i18n.language, c);
  return (
    <>
      <PageHeader title={t('nav.lead-quality')} subtitle={t('crm.qualitySubtitle')} />
      <div className="filter-bar">
        <Field label={t('integrations.from')} htmlFor="lq-from">
          <input
            id="lq-from"
            type="date"
            value={range.from}
            max={range.to}
            onChange={(e) => {
              setRange({ ...range, from: e.target.value });
            }}
          />
        </Field>
        <Field label={t('integrations.to')} htmlFor="lq-to">
          <input
            id="lq-to"
            type="date"
            value={range.to}
            min={range.from}
            onChange={(e) => {
              setRange({ ...range, to: e.target.value });
            }}
          />
        </Field>
      </div>
      <AsyncView state={r.state} onRetry={r.reload}>
        {(d) =>
          d.totals.counts.leads === 0 ? (
            <EmptyState message={t('crm.noLeadsInPeriod')} />
          ) : (
            <>
              {d.mock && (
                <p data-testid="crm-synthetic-note">
                  <MockBadge /> <span className="muted">{t('crm.syntheticNote')}</span>
                </p>
              )}
              <p className="muted small">{t('crm.attribution')}</p>
              <Card title={t('crm.funnelTitle')}>
                <Funnel counts={d.totals.counts} />
                <div className="kpi-grid" data-testid="crm-kpis">
                  <Kpi
                    label={t('crm.kpi.leadQualityRate')}
                    value={pct(d.totals.rates.leadQualityRate)}
                  />
                  <Kpi label={t('crm.kpi.closeRate')} value={pct(d.totals.rates.closeRate)} />
                  <Kpi label={t('crm.kpi.bookingRate')} value={pct(d.totals.rates.bookingRate)} />
                  <Kpi label={t('crm.kpi.showRate')} value={pct(d.totals.rates.showRate)} />
                  <Kpi
                    label={t('crm.kpi.costPerAttendance')}
                    value={money(d.totals.rates.costPerAttendanceMicros, d.totals.currency)}
                  />
                  <Kpi
                    label={t('crm.kpi.leadToCustomer')}
                    value={pct(d.totals.rates.leadToCustomerRate)}
                  />
                  <Kpi
                    label={t('crm.kpi.cac')}
                    value={money(d.totals.rates.cacMicros, d.totals.currency)}
                  />
                  <Kpi
                    label={t('crm.kpi.crmRoas')}
                    value={d.totals.rates.crmRoas === null ? '—' : String(d.totals.rates.crmRoas)}
                  />
                  <Kpi
                    label={t('crm.kpi.wonRevenue')}
                    value={money(d.totals.counts.wonValueMicros, d.totals.currency)}
                  />
                </div>
                {d.totals.currency === 'MIXED' && (
                  <p className="muted small">{t('crm.mixedCurrencies')}</p>
                )}
              </Card>
              <Card title={t('crm.byCampaign')}>
                <div className="table-wrap">
                  <table>
                    <thead>
                      <tr>
                        <th scope="col">{t('crm.campaign')}</th>
                        <th scope="col">{t('crm.kpi.leads')}</th>
                        <th scope="col">{t('crm.kpi.qualified')}</th>
                        <th scope="col">{t('crm.kpi.won')}</th>
                        <th scope="col">{t('crm.kpi.leadQualityRate')}</th>
                        <th scope="col">{t('crm.kpi.cac')}</th>
                        <th scope="col">{t('crm.kpi.crmRoas')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {d.byCampaign.map((c) => (
                        <CampaignRow
                          key={`${c.platform ?? ''}:${c.externalCampaignId ?? ''}`}
                          row={c}
                          money={money}
                        />
                      ))}
                    </tbody>
                  </table>
                </div>
              </Card>
            </>
          )
        }
      </AsyncView>
    </>
  );
}

function CampaignRow({
  row: c,
  money,
}: {
  row: ConversionRow;
  money: (m: number | null, c: string) => string;
}) {
  const { t } = useTranslation();
  return (
    <tr>
      <th scope="row">{c.campaignName ?? c.externalCampaignId ?? t('crm.unattributed')}</th>
      <td>{c.counts.leads}</td>
      <td>{c.counts.qualified}</td>
      <td>{c.counts.won}</td>
      <td>{pct(c.rates.leadQualityRate)}</td>
      <td>{money(c.rates.cacMicros, c.currency)}</td>
      <td>{c.rates.crmRoas === null ? '—' : c.rates.crmRoas}</td>
    </tr>
  );
}

function Kpi({ label, value }: { label: string; value: string }) {
  return (
    <div className="kpi-tile">
      <span className="kpi-label">{label}</span>
      <span className="kpi-value">{value}</span>
    </div>
  );
}

/** Text funnel with proportional bars; numbers are always visible (no colour-only meaning). */
function Funnel({ counts }: { counts: FunnelCounts }) {
  const { t } = useTranslation();
  const steps: [string, number][] = [
    [t('crm.kpi.leads'), counts.leads],
    [t('crm.kpi.contacted'), counts.contacted],
    [t('crm.kpi.qualified'), counts.qualified],
    [t('crm.kpi.booked'), counts.booked],
    [t('crm.kpi.attended'), counts.attended],
    [t('crm.kpi.won'), counts.won],
  ];
  return (
    <ol className="funnel" aria-label={t('crm.funnelTitle')}>
      {steps.map(([label, n]) => (
        <li key={label}>
          <span className="funnel-label">{label}</span>
          <span className="funnel-track">
            <span
              className="funnel-bar"
              style={{
                inlineSize: `${String(counts.leads ? Math.max(2, (n / counts.leads) * 100) : 0)}%`,
              }}
            />
          </span>
          <span className="funnel-value">{n}</span>
        </li>
      ))}
    </ol>
  );
}
