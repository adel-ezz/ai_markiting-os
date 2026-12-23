import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Permission,
  type AllocationProposal,
  type Health,
  type MediaBuyingAnalysis,
} from '@amos/shared';
import { api } from '../../lib/api-client';
import { useAsync } from '../../lib/use-async';
import {
  AsyncView,
  Badge,
  Card,
  EmptyState,
  ErrorAlert,
  MockBadge,
  PageHeader,
  SuccessAlert,
  formatMoney,
} from '../../ui';

const HEALTH_TONE: Record<Health, 'ok' | 'warn' | 'danger' | 'neutral'> = {
  good: 'ok',
  watch: 'warn',
  poor: 'danger',
  no_target: 'neutral',
  insufficient_data: 'neutral',
};

/**
 * Media-buying cockpit: objective-aware health vs targets, fatigue, audiences and budget-neutral
 * reallocation proposals. Read-only; a proposal becomes an approval request only on click.
 */
export function MediaBuyingPage({
  companyId,
  can,
}: {
  companyId: string;
  can: (p: Permission) => boolean;
}) {
  const { t, i18n } = useTranslation();
  const [days, setDays] = useState(14);
  const state = useAsync(
    () =>
      api.get<MediaBuyingAnalysis>(
        `/companies/${companyId}/optimization/media-buying?days=${days}`,
      ),
    [companyId, days],
  );
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState('');
  const n = (v: number | null, d = 2) =>
    v === null ? '—' : new Intl.NumberFormat(i18n.language, { maximumFractionDigits: d }).format(v);

  const request = (p: AllocationProposal) => {
    setError(null);
    api
      .post(`/companies/${companyId}/integrations/connections/${p.connectionId}/actions`, {
        action: 'set_daily_budget',
        campaignId: p.campaignId,
        dailyBudget: p.proposedDailyBudgetMicros / 1_000_000,
      })
      .then(() => {
        setNotice(t('mediaBuying.requested', { name: p.campaignName }));
      }, setError);
  };

  return (
    <>
      <PageHeader
        title={t('nav.media-buying')}
        subtitle={t('mediaBuying.subtitle')}
        actions={
          <label className="inline-field">
            {t('mediaBuying.window')}{' '}
            <select
              value={days}
              onChange={(e) => {
                setDays(Number(e.target.value));
              }}
            >
              {[7, 14, 30].map((d) => (
                <option key={d} value={d}>
                  {t('mediaBuying.days', { count: d })}
                </option>
              ))}
            </select>
          </label>
        }
      />
      {notice && <SuccessAlert message={notice} />}
      {error !== null && <ErrorAlert error={error} />}
      <AsyncView state={state.state} onRetry={state.reload}>
        {(a) =>
          a.campaigns.length === 0 ? (
            <EmptyState message={t('mediaBuying.empty')} />
          ) : (
            <>
              {a.mock && (
                <p className="alert alert-warn" role="note">
                  {t('mediaBuying.mockNotice')}
                </p>
              )}
              <Card title={t('mediaBuying.campaigns')}>
                <div className="table-wrap">
                  <table data-testid="media-buying-campaigns">
                    <thead>
                      <tr>
                        <th scope="col">{t('mediaBuying.campaign')}</th>
                        <th scope="col">{t('mediaBuying.objective')}</th>
                        <th scope="col">{t('kpis.spend')}</th>
                        <th scope="col">{t('mediaBuying.efficiency')}</th>
                        <th scope="col">{t('kpis.ctr')}</th>
                        <th scope="col">{t('kpis.frequency')}</th>
                        <th scope="col">{t('mediaBuying.health')}</th>
                        <th scope="col">{t('mediaBuying.fatigue')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {a.campaigns.map((c) => (
                        <tr key={`${c.connectionId}:${c.campaignId}`}>
                          <th scope="row">
                            {c.campaignName} <span className="muted small">({c.platform})</span>{' '}
                            {c.mock && <MockBadge />}
                          </th>
                          <td>{c.objective ? t(`objectives.${c.objective}`) : '—'}</td>
                          <td>
                            {c.kpis.spend === null
                              ? '—'
                              : formatMoney(c.kpis.spend * 1_000_000, i18n.language, c.currency)}
                          </td>
                          <td>
                            {t(`kpis.${c.health.kpi}`)}: {n(c.health.value)}
                            {c.health.target !== null && (
                              <span className="muted small">
                                {' '}
                                ({t('mediaBuying.target')} {n(c.health.target)})
                              </span>
                            )}
                          </td>
                          <td>{c.kpis.ctr === null ? '—' : `${n(c.kpis.ctr)}%`}</td>
                          <td>{n(c.kpis.frequency)}</td>
                          <td>
                            <Badge tone={HEALTH_TONE[c.health.status]}>
                              {t(`mediaBuying.healthStatus.${c.health.status}`)}
                            </Badge>
                          </td>
                          <td>
                            {c.fatigue ? (
                              <Badge tone="warn">
                                {t('mediaBuying.fatigueSignal', {
                                  drop: n(c.fatigue.ctrDropPct, 0),
                                })}
                                {c.fatigue.frequencyHigh
                                  ? ` · ${t('mediaBuying.highFrequency')}`
                                  : ''}
                              </Badge>
                            ) : (
                              '—'
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <p className="muted small">{t('mediaBuying.fatigueHint')}</p>
              </Card>

              <Card title={t('mediaBuying.audiences')}>
                {a.audienceUnavailable.length > 0 && (
                  <p className="muted small">
                    {t('mediaBuying.audienceUnavailable', {
                      platforms: a.audienceUnavailable.join(', '),
                    })}
                  </p>
                )}
                <div className="table-wrap">
                  <table data-testid="media-buying-audiences">
                    <thead>
                      <tr>
                        <th scope="col">{t('mediaBuying.audience')}</th>
                        <th scope="col">{t('mediaBuying.spendShare')}</th>
                        <th scope="col">{t('mediaBuying.resultShare')}</th>
                        <th scope="col">{t('mediaBuying.index')}</th>
                        <th scope="col">{t('mediaBuying.verdict')}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {a.campaigns.flatMap((c) =>
                        c.audiences.map((x) => (
                          <tr key={`${c.connectionId}:${x.adSetId}`}>
                            <th scope="row">{x.adSetName}</th>
                            <td>{n(x.spendShare * 100, 0)}%</td>
                            <td>{n(x.resultShare * 100, 0)}%</td>
                            <td>{n(x.efficiencyIndex)}</td>
                            <td>{t(`mediaBuying.verdicts.${x.verdict}`)}</td>
                          </tr>
                        )),
                      )}
                    </tbody>
                  </table>
                </div>
              </Card>

              <Card title={t('mediaBuying.allocation')}>
                <p className="muted small">{t('mediaBuying.allocationHint')}</p>
                {a.allocation.length === 0 ? (
                  <EmptyState message={t('mediaBuying.noAllocation')} />
                ) : (
                  <div className="table-wrap">
                    <table data-testid="media-buying-allocation">
                      <thead>
                        <tr>
                          <th scope="col">{t('mediaBuying.campaign')}</th>
                          <th scope="col">{t('mediaBuying.change')}</th>
                          <th scope="col">{t('mediaBuying.current')}</th>
                          <th scope="col">{t('mediaBuying.proposed')}</th>
                          <th scope="col">{t('mediaBuying.reason')}</th>
                          <th scope="col">
                            <span className="sr-only">{t('common.actions')}</span>
                          </th>
                        </tr>
                      </thead>
                      <tbody>
                        {a.allocation.map((p) => (
                          <tr key={`${p.connectionId}:${p.campaignId}:${p.direction}`}>
                            <th scope="row">
                              {p.campaignName} {p.mock && <MockBadge />}
                            </th>
                            <td>{t(`mediaBuying.direction.${p.direction}`)}</td>
                            <td>
                              {formatMoney(p.currentDailyBudgetMicros, i18n.language, p.currency)}
                            </td>
                            <td>
                              {formatMoney(p.proposedDailyBudgetMicros, i18n.language, p.currency)}
                            </td>
                            <td>
                              {t('mediaBuying.reasonText', {
                                kpi: t(`kpis.${p.kpi}`),
                                value: n(p.value),
                                other: p.pairedWith,
                              })}
                            </td>
                            <td>
                              {can(Permission.CAMPAIGNS_MANAGE) &&
                                can(Permission.SPEND_APPROVE) && (
                                  <button
                                    type="button"
                                    className="btn"
                                    onClick={() => {
                                      request(p);
                                    }}
                                    aria-label={t('mediaBuying.requestFor', {
                                      name: p.campaignName,
                                    })}
                                  >
                                    {t('mediaBuying.request')}
                                  </button>
                                )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </Card>
            </>
          )
        }
      </AsyncView>
    </>
  );
}
