import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Permission,
  type AdConnectionView,
  type AdInsightRow,
  type AdPlatform,
} from '@amos/shared';
import { api } from '../../lib/api-client';
import { AdManager } from './AdManager';
import { useAsync } from '../../lib/use-async';
import {
  AsyncView,
  Badge,
  Card,
  ConfirmButton,
  EmptyState,
  ErrorAlert,
  Field,
  MockBadge,
  PageHeader,
  SuccessAlert,
  formatDate,
  formatMoney,
} from '../../ui';

const day = (offset: number) =>
  new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
const RESULTS = ['connected', 'denied', 'failed', 'invalid'] as const;

interface Props {
  companyId: string;
  can: (p: Permission) => boolean;
  result?: string | undefined;
}

export function IntegrationsPage({ companyId, can, result }: Props) {
  const { t, i18n } = useTranslation();
  const base = `/companies/${companyId}/integrations`;
  const platforms = useAsync(
    () => api.get<{ data: { platform: AdPlatform; mode: 'mock' | 'live' }[] }>(`${base}/platforms`),
    [base],
  );
  const connections = useAsync(
    () => api.get<{ data: AdConnectionView[] }>(`${base}/connections`),
    [base],
  );
  const [from, setFrom] = useState(day(-14));
  const [to, setTo] = useState(day(-1));
  const insights = useAsync(
    () =>
      can(Permission.ANALYTICS_READ)
        ? api.get<{ data: AdInsightRow[] }>(`${base}/insights?from=${from}&to=${to}`)
        : Promise.resolve({ data: [] as AdInsightRow[] }),
    [base, from, to],
  );
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState('');
  const [selected, setSelected] = useState<AdConnectionView | null>(null);
  const managed = selected?.id ?? '';
  // While the list reloads, keep showing the selected connection, so the ad manager stays
  // mounted and keeps its messages.
  const managedConnection =
    connections.state.status === 'ready'
      ? (connections.state.data.data.find((c) => c.id === managed && c.status !== 'revoked') ??
        null)
      : selected;
  const manage = can(Permission.INTEGRATIONS_MANAGE);
  const canAds = can(Permission.ANALYTICS_READ);
  const shownResult = RESULTS.find((r) => r === result);

  const act = (p: Promise<unknown>, message: string) => {
    setError(null);
    setNotice('');
    p.then(() => {
      setNotice(message);
      connections.reload();
      insights.reload();
    }, setError);
  };

  return (
    <>
      <PageHeader title={t('nav.integrations')} subtitle={t('integrations.subtitle')} />
      {shownResult && (
        <div
          role={shownResult === 'connected' ? 'status' : 'alert'}
          className={`alert ${shownResult === 'connected' ? 'alert-ok' : 'alert-error'}`}
        >
          {t(`integrations.result.${shownResult}`)}
        </div>
      )}
      {notice && <SuccessAlert message={notice} />}
      {error !== null && <ErrorAlert error={error} />}

      <Card title={t('integrations.platformsTitle')}>
        <p className="muted">{t('integrations.mockNotice')}</p>
        <AsyncView state={platforms.state} onRetry={platforms.reload}>
          {(d) => (
            <ul className="platform-list">
              {d.data.map((p) => (
                <li key={p.platform}>
                  <strong>{t(`integrations.platform.${p.platform}`)}</strong>{' '}
                  {p.mode === 'mock' && <MockBadge />}
                  {manage && (
                    <button
                      type="button"
                      className="btn-secondary"
                      onClick={() => {
                        setError(null);
                        api
                          .post<{ authorizeUrl: string }>(`${base}/${p.platform}/connect`)
                          .then((r) => {
                            window.location.assign(r.authorizeUrl);
                          }, setError);
                      }}
                    >
                      {t('integrations.connect', {
                        platform: t(`integrations.platform.${p.platform}`),
                      })}
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
        </AsyncView>
      </Card>

      <Card title={t('integrations.connectionsTitle')}>
        <AsyncView state={connections.state} onRetry={connections.reload}>
          {(d) =>
            d.data.length === 0 ? (
              <EmptyState message={t('integrations.noConnections')} />
            ) : (
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th scope="col">{t('integrations.col.platform')}</th>
                      <th scope="col">{t('integrations.col.account')}</th>
                      <th scope="col">{t('integrations.col.status')}</th>
                      <th scope="col">{t('integrations.col.lastSync')}</th>
                      {(manage || canAds) && <th scope="col">{t('common.actions')}</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {d.data.map((c) => (
                      <tr key={c.id}>
                        <td>
                          {t(`integrations.platform.${c.platform}`)}{' '}
                          {c.mode === 'mock' && <MockBadge />}
                        </td>
                        <td>
                          {c.accountName} <span className="muted">({c.currency})</span>
                        </td>
                        <td>
                          <Badge
                            tone={
                              c.status === 'active'
                                ? 'ok'
                                : c.status === 'error'
                                  ? 'danger'
                                  : 'neutral'
                            }
                          >
                            {t(`integrations.status.${c.status}`)}
                          </Badge>
                        </td>
                        <td>{c.lastSyncAt ? formatDate(c.lastSyncAt, i18n.language) : '—'}</td>
                        {(manage || canAds) && (
                          <td>
                            {c.status !== 'revoked' && (
                              <span className="row-actions">
                                {canAds && (
                                  <button
                                    type="button"
                                    className="btn-secondary"
                                    aria-pressed={managed === c.id}
                                    aria-label={t('ads.manageFor', { name: c.accountName })}
                                    onClick={() => {
                                      setSelected(managed === c.id ? null : c);
                                    }}
                                  >
                                    {t('ads.manage')}
                                  </button>
                                )}
                                {manage && (
                                  <button
                                    type="button"
                                    className="btn-secondary"
                                    aria-label={t('integrations.syncFor', { name: c.accountName })}
                                    onClick={() => {
                                      act(
                                        api.post(`${base}/connections/${c.id}/sync`, { from, to }),
                                        t('integrations.synced'),
                                      );
                                    }}
                                  >
                                    {t('integrations.sync')}
                                  </button>
                                )}
                                {manage && (
                                  <ConfirmButton
                                    label={t('integrations.disconnect')}
                                    confirm={t('integrations.disconnectConfirm')}
                                    onConfirm={() => {
                                      act(
                                        api.del(`${base}/connections/${c.id}`),
                                        t('integrations.disconnected'),
                                      );
                                    }}
                                  />
                                )}
                              </span>
                            )}
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )
          }
        </AsyncView>
      </Card>

      {managedConnection && (
        <AdManager
          key={managedConnection.id}
          base={base}
          companyId={companyId}
          connection={managedConnection}
          can={can}
          onChanged={connections.reload}
        />
      )}

      {can(Permission.ANALYTICS_READ) && (
        <Card title={t('integrations.insightsTitle')}>
          <div className="grid-2">
            <Field label={t('integrations.from')} htmlFor="ins-from">
              <input
                id="ins-from"
                type="date"
                value={from}
                max={to}
                onChange={(e) => {
                  if (e.target.value) setFrom(e.target.value);
                }}
              />
            </Field>
            <Field label={t('integrations.to')} htmlFor="ins-to">
              <input
                id="ins-to"
                type="date"
                value={to}
                min={from}
                onChange={(e) => {
                  if (e.target.value) setTo(e.target.value);
                }}
              />
            </Field>
          </div>
          <AsyncView state={insights.state} onRetry={insights.reload}>
            {(d) => <InsightsTable rows={d.data} />}
          </AsyncView>
        </Card>
      )}

      {can(Permission.CAMPAIGNS_MANAGE) && connections.state.status === 'ready' && (
        <ChangeRequest
          base={base}
          canSpend={can(Permission.SPEND_APPROVE)}
          connections={connections.state.data.data.filter((c) => c.status === 'active')}
          campaigns={insights.state.status === 'ready' ? insights.state.data.data : []}
        />
      )}
    </>
  );
}

function InsightsTable({ rows }: { rows: AdInsightRow[] }) {
  const { t, i18n } = useTranslation();
  const campaigns = useMemo(() => {
    const m = new Map<string, AdInsightRow>();
    for (const r of rows) {
      const k = `${r.connectionId}:${r.campaignId}`;
      const acc = m.get(k);
      if (!acc) {
        m.set(k, { ...r });
        continue;
      }
      for (const f of [
        'impressions',
        'clicks',
        'leads',
        'purchases',
        'videoViews',
        'spendMicros',
      ] as const)
        acc[f] += r[f];
    }
    return [...m.values()];
  }, [rows]);
  if (campaigns.length === 0) return <EmptyState message={t('integrations.noInsights')} />;
  const n = (v: number) => new Intl.NumberFormat(i18n.language).format(v);
  return (
    <>
      {rows.some((r) => r.mock) && (
        <p>
          <MockBadge /> <span className="muted">{t('integrations.syntheticData')}</span>
        </p>
      )}
      <div className="table-wrap">
        <table className="table">
          <thead>
            <tr>
              <th scope="col">{t('integrations.col.campaign')}</th>
              <th scope="col">{t('integrations.col.objective')}</th>
              <th scope="col">{t('kpis.impressions')}</th>
              <th scope="col">{t('kpis.clicks')}</th>
              <th scope="col">{t('kpis.video_views')}</th>
              <th scope="col">{t('kpis.leads')}</th>
              <th scope="col">{t('kpis.purchases')}</th>
              <th scope="col">{t('integrations.col.spend')}</th>
            </tr>
          </thead>
          <tbody>
            {campaigns.map((c) => (
              <tr key={`${c.connectionId}:${c.campaignId}`}>
                <td>
                  {c.campaignName}{' '}
                  <span className="muted">· {t(`integrations.platform.${c.platform}`)}</span>
                </td>
                <td>{t(`objectives.${c.objective}`, { defaultValue: c.objective })}</td>
                <td>{n(c.impressions)}</td>
                <td>{n(c.clicks)}</td>
                <td>{n(c.videoViews)}</td>
                <td>{n(c.leads)}</td>
                <td>{n(c.purchases)}</td>
                <td>{formatMoney(c.spendMicros, i18n.language, c.currency)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}

function ChangeRequest({
  base,
  canSpend,
  connections,
  campaigns,
}: {
  base: string;
  canSpend: boolean;
  connections: AdConnectionView[];
  campaigns: AdInsightRow[];
}) {
  const { t } = useTranslation();
  const [connectionId, setConnection] = useState('');
  const [campaignId, setCampaign] = useState('');
  const [action, setAction] = useState<'pause' | 'resume' | 'budget'>('pause');
  const [budget, setBudget] = useState(50);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [sent, setSent] = useState(false);
  const conn = connectionId || connections[0]?.id || '';
  const options = useMemo(() => {
    const seen = new Map<string, string>();
    for (const c of campaigns) if (c.connectionId === conn) seen.set(c.campaignId, c.campaignName);
    return [...seen.entries()];
  }, [campaigns, conn]);
  const campaign = campaignId || options[0]?.[0] || '';
  if (connections.length === 0) return null;
  return (
    <Card title={t('integrations.changeTitle')}>
      <p className="muted">{t('integrations.changeHint')}</p>
      {sent && <SuccessAlert message={t('integrations.sentForApproval')} />}
      {error !== null && <ErrorAlert error={error} />}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          setBusy(true);
          setError(null);
          setSent(false);
          const body =
            action === 'budget'
              ? { action: 'set_daily_budget', campaignId: campaign, dailyBudget: budget }
              : {
                  action: 'set_status',
                  campaignId: campaign,
                  status: action === 'pause' ? 'paused' : 'active',
                };
          api
            .post(`${base}/connections/${conn}/actions`, body)
            .then(() => {
              setSent(true);
            }, setError)
            .finally(() => {
              setBusy(false);
            });
        }}
      >
        <div className="grid-3">
          <Field label={t('integrations.col.account')} htmlFor="chg-conn">
            <select
              id="chg-conn"
              value={conn}
              onChange={(e) => {
                setConnection(e.target.value);
                setCampaign('');
              }}
            >
              {connections.map((c) => (
                <option key={c.id} value={c.id}>
                  {t(`integrations.platform.${c.platform}`)} · {c.accountName}
                </option>
              ))}
            </select>
          </Field>
          <Field label={t('integrations.col.campaign')} htmlFor="chg-campaign">
            {options.length > 0 ? (
              <select
                id="chg-campaign"
                value={campaign}
                onChange={(e) => {
                  setCampaign(e.target.value);
                }}
              >
                {options.map(([id, name]) => (
                  <option key={id} value={id}>
                    {name}
                  </option>
                ))}
              </select>
            ) : (
              <input
                id="chg-campaign"
                required
                maxLength={100}
                value={campaignId}
                onChange={(e) => {
                  setCampaign(e.target.value);
                }}
              />
            )}
          </Field>
          <Field label={t('integrations.change')} htmlFor="chg-action">
            <select
              id="chg-action"
              value={action}
              onChange={(e) => {
                setAction(e.target.value as 'pause' | 'resume' | 'budget');
              }}
            >
              <option value="pause">{t('integrations.pause')}</option>
              <option value="resume">{t('integrations.resume')}</option>
              {canSpend && <option value="budget">{t('integrations.setBudget')}</option>}
            </select>
          </Field>
        </div>
        {action === 'budget' && (
          <Field label={t('integrations.dailyBudget')} htmlFor="chg-budget">
            <input
              id="chg-budget"
              type="number"
              min={1}
              step="0.01"
              required
              value={budget}
              onChange={(e) => {
                setBudget(Number(e.target.value));
              }}
            />
          </Field>
        )}
        <button type="submit" className="btn-primary" disabled={busy || !campaign}>
          {t('integrations.requestApproval')}
        </button>
      </form>
    </Card>
  );
}
