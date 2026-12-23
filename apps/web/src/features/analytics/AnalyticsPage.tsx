import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  AD_PLATFORMS,
  OBJECTIVES,
  type AdPlatform,
  type AnalyticsOverview,
  type Objective,
} from '@amos/shared';
import { api } from '../../lib/api-client';
import { useAsync } from '../../lib/use-async';
import { AsyncView, Card, EmptyState, Field, MockBadge, PageHeader } from '../../ui';
import { DailyChart } from './DailyChart';
import { ObjectiveScorecard } from './Scorecards';
import { formatKpi } from './kpi-format';

export const day = (offset: number) =>
  new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

export interface AnalyticsFilters {
  from: string;
  to: string;
  platform: AdPlatform | '';
  objective: Objective | '';
}

export const filterQuery = (f: AnalyticsFilters) =>
  new URLSearchParams({
    from: f.from,
    to: f.to,
    ...(f.platform ? { platform: f.platform } : {}),
    ...(f.objective ? { objective: f.objective } : {}),
  }).toString();

/** Filters in one row above the content. */
export function FilterBar({
  value,
  onChange,
}: {
  value: AnalyticsFilters;
  onChange: (f: AnalyticsFilters) => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="filter-bar">
      <Field label={t('integrations.from')} htmlFor="an-from">
        <input
          id="an-from"
          type="date"
          value={value.from}
          max={value.to}
          onChange={(e) => {
            if (e.target.value) onChange({ ...value, from: e.target.value });
          }}
        />
      </Field>
      <Field label={t('integrations.to')} htmlFor="an-to">
        <input
          id="an-to"
          type="date"
          value={value.to}
          min={value.from}
          onChange={(e) => {
            if (e.target.value) onChange({ ...value, to: e.target.value });
          }}
        />
      </Field>
      <Field label={t('integrations.col.platform')} htmlFor="an-platform">
        <select
          id="an-platform"
          value={value.platform}
          onChange={(e) => {
            onChange({ ...value, platform: e.target.value as AdPlatform | '' });
          }}
        >
          <option value="">{t('common.all')}</option>
          {AD_PLATFORMS.map((p) => (
            <option key={p} value={p}>
              {t(`integrations.platform.${p}`)}
            </option>
          ))}
        </select>
      </Field>
      <Field label={t('campaigns.objective')} htmlFor="an-objective">
        <select
          id="an-objective"
          value={value.objective}
          onChange={(e) => {
            onChange({ ...value, objective: e.target.value as Objective | '' });
          }}
        >
          <option value="">{t('common.all')}</option>
          {OBJECTIVES.map((o) => (
            <option key={o} value={o}>
              {t(`objectives.${o}`)}
            </option>
          ))}
        </select>
      </Field>
    </div>
  );
}

/** Read-only rendering of an overview (used live and for stored report snapshots). */
export function OverviewView({ data }: { data: AnalyticsOverview }) {
  const { t, i18n } = useTranslation();
  if (data.campaigns.length === 0) return <EmptyState message={t('analytics.empty')} />;
  const currency = data.currencies[0] ?? 'USD';
  return (
    <>
      {data.mock && (
        <p data-testid="synthetic-note">
          <MockBadge /> <span className="muted">{t('integrations.syntheticData')}</span>
        </p>
      )}
      {data.currencies.length > 1 && (
        <div role="alert" className="alert alert-error">
          {t('analytics.mixedCurrencies', { list: data.currencies.join(', ') })}
        </div>
      )}
      {data.previousRange && (
        <p className="muted small">{t('analytics.comparedWith', data.previousRange)}</p>
      )}
      <div className="scorecards" data-testid="scorecards">
        {data.byObjective.map((c) => (
          <ObjectiveScorecard key={c.objective ?? 'other'} card={c} currency={currency} />
        ))}
      </div>
      <Card>
        <DailyChart points={data.daily} currency={currency} />
      </Card>
      <Card title={t('analytics.campaignsTitle')}>
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th scope="col">{t('integrations.col.campaign')}</th>
                <th scope="col">{t('campaigns.objective')}</th>
                <th scope="col">{t('analytics.primaryKpis')}</th>
                <th scope="col">{t('kpis.spend')}</th>
              </tr>
            </thead>
            <tbody>
              {data.campaigns.map((c) => (
                <tr key={`${c.connectionId}:${c.campaignId}`}>
                  <td>
                    {c.campaignName}{' '}
                    <span className="muted">· {t(`integrations.platform.${c.platform}`)}</span>
                  </td>
                  <td>{c.objective ? t(`objectives.${c.objective}`) : '—'}</td>
                  <td>
                    {c.scorecard.primary
                      .map((i) => `${t(`kpis.${i.id}`)} ${formatKpi(i, i18n.language, c.currency)}`)
                      .join(' · ')}
                  </td>
                  <td>
                    {formatKpi(
                      { value: c.totals.spendMicros / 1e6, unit: 'currency' },
                      i18n.language,
                      c.currency,
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
    </>
  );
}

export function AnalyticsPage({ companyId }: { companyId: string }) {
  const { t } = useTranslation();
  const [filters, setFilters] = useState<AnalyticsFilters>({
    from: day(-14),
    to: day(-1),
    platform: '',
    objective: '',
  });
  const q = filterQuery(filters);
  const base = `/companies/${companyId}/analytics`;
  const data = useAsync(() => api.get<AnalyticsOverview>(`${base}/overview?${q}`), [base, q]);
  return (
    <>
      <PageHeader
        title={t('nav.analytics')}
        subtitle={t('analytics.subtitle')}
        actions={
          <a className="btn-secondary" href={`/api/v1${base}/export.csv?${q}`} download>
            {t('analytics.exportCsv')}
          </a>
        }
      />
      <FilterBar value={filters} onChange={setFilters} />
      <AsyncView state={data.state} onRetry={data.reload}>
        {(d) => <OverviewView data={d} />}
      </AsyncView>
    </>
  );
}
