import { useTranslation } from 'react-i18next';
import { Permission, type AnalyticsOverview, type ResourceRecord } from '@amos/shared';
import { api } from '../../lib/api-client';
import { useAsync } from '../../lib/use-async';
import { AsyncView, Card, MockBadge, PageHeader, formatMoney } from '../../ui';

const isoDay = (offset: number) =>
  new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

export function OverviewPage({
  companyId,
  can,
}: {
  companyId: string;
  can: (p: Permission) => boolean;
}) {
  const { t, i18n } = useTranslation();
  const { state, reload } = useAsync(async () => {
    const r = (kind: string) => `/companies/${companyId}/resources/${kind}`;
    const c = `/companies/${companyId}`;
    // Each widget is fetched only when the role may see it (the server enforces it anyway).
    // A failing widget hides itself instead of breaking the whole overview.
    const when = <T,>(p: Permission, load: () => Promise<T>) =>
      can(p) ? load().catch(() => null) : Promise.resolve(null);
    const [profile, brand, products, audiences, approvals, recs, kpis, inbox] = await Promise.all([
      api.get<{ data: ResourceRecord | null }>(`${r('company_profile')}/singleton`),
      api.get<{ data: ResourceRecord | null }>(`${r('brand_kit')}/singleton`),
      api.get<{ data: ResourceRecord[] }>(r('product')),
      api.get<{ data: ResourceRecord[] }>(r('audience')),
      when(Permission.APPROVALS_READ, () =>
        api.get<{ data: unknown[] }>(`${c}/approvals?status=pending`),
      ),
      when(Permission.CAMPAIGNS_READ, () =>
        api.get<{ data: unknown[] }>(`${c}/optimization/recommendations?status=open`),
      ),
      when(Permission.ANALYTICS_READ, () =>
        api.get<AnalyticsOverview>(`${c}/analytics/overview?from=${isoDay(-7)}&to=${isoDay(-1)}`),
      ),
      when(Permission.COMPANY_READ, () =>
        api.get<{ unread: number }>(`${c}/notifications?unread=true`),
      ),
    ]);
    return {
      approvals: approvals?.data.length ?? null,
      recommendations: recs?.data.length ?? null,
      kpis,
      unread: inbox?.unread ?? null,
      profile: profile.data,
      brand: brand.data,
      products: products.data.length,
      audiences: audiences.data.length,
    };
  }, [companyId]);
  return (
    <div>
      <PageHeader title={t('nav.overview')} subtitle={t('overview.subtitle')} />
      <AsyncView state={state} onRetry={reload}>
        {(d) => {
          const steps = [
            { key: 'profile', done: d.profile !== null, href: 'profile' },
            { key: 'brand', done: d.brand !== null, href: 'brand' },
            { key: 'products', done: d.products > 0, href: 'products' },
            { key: 'audiences', done: d.audiences > 0, href: 'audiences' },
          ];
          const complete = steps.every((s) => s.done);
          return (
            <>
              {!complete && can(Permission.WORKSPACE_MANAGE) && (
                <Card title={t('overview.setupTitle')}>
                  <p className="muted">{t('overview.setupHint')}</p>
                  <a className="btn" href={`#/c/${companyId}/onboarding`}>
                    {t('overview.startSetup')}
                  </a>
                </Card>
              )}
              <h2 className="section-title">{t('overview.attention')}</h2>
              <ul className="kpis" data-testid="dashboard">
                {d.unread !== null && (
                  <li className="kpi">
                    <a href={`#/c/${companyId}/notifications`}>
                      <span className="kpi-label">{t('overview.unread')}</span>
                      <span className="kpi-value">{d.unread}</span>
                    </a>
                  </li>
                )}
                {d.approvals !== null && (
                  <li className="kpi">
                    <a href={`#/c/${companyId}/approvals`}>
                      <span className="kpi-label">{t('overview.pendingApprovals')}</span>
                      <span className="kpi-value">{d.approvals}</span>
                    </a>
                  </li>
                )}
                {d.recommendations !== null && (
                  <li className="kpi">
                    <a href={`#/c/${companyId}/optimization`}>
                      <span className="kpi-label">{t('overview.openRecommendations')}</span>
                      <span className="kpi-value">{d.recommendations}</span>
                    </a>
                  </li>
                )}
              </ul>
              {d.kpis && (
                <>
                  <h2 className="section-title">
                    {t('overview.last7')} {d.kpis.mock && <MockBadge />}
                  </h2>
                  <ul className="kpis">
                    <li className="kpi">
                      <span className="kpi-label">{t('overview.spend')}</span>
                      <span className="kpi-value">
                        {formatMoney(
                          d.kpis.totals.spendMicros,
                          i18n.language,
                          d.kpis.currencies[0] ?? 'USD',
                        )}
                      </span>
                    </li>
                    <li className="kpi">
                      <span className="kpi-label">{t('overview.impressions')}</span>
                      <span className="kpi-value">
                        {d.kpis.totals.impressions.toLocaleString(i18n.language)}
                      </span>
                    </li>
                    <li className="kpi">
                      <span className="kpi-label">{t('overview.clicks')}</span>
                      <span className="kpi-value">
                        {d.kpis.totals.clicks.toLocaleString(i18n.language)}
                      </span>
                    </li>
                    <li className="kpi">
                      <span className="kpi-label">{t('overview.leads')}</span>
                      <span className="kpi-value">
                        {d.kpis.totals.leads.toLocaleString(i18n.language)}
                      </span>
                    </li>
                  </ul>
                  <a href={`#/c/${companyId}/analytics`}>{t('overview.openAnalytics')}</a>
                </>
              )}
              <h2 className="section-title">{t('overview.setup')}</h2>
              <ul className="kpis">
                {steps.map((s) => (
                  <li key={s.key} className="kpi">
                    <a href={`#/c/${companyId}/${s.href}`}>
                      <span className="kpi-label">{t(`nav.${s.key}`)}</span>
                      <span className="kpi-value">
                        {s.key === 'products'
                          ? d.products
                          : s.key === 'audiences'
                            ? d.audiences
                            : s.done
                              ? '✓'
                              : '—'}
                      </span>
                    </a>
                  </li>
                ))}
              </ul>
            </>
          );
        }}
      </AsyncView>
    </div>
  );
}
