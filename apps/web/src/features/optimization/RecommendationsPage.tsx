import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  KPIS,
  Permission,
  RECOMMENDATION_STATUSES,
  type OptimizationSettingsView,
  type RecommendationStatus,
  type RecommendationView,
  type RulePerformance,
} from '@amos/shared';
import { api } from '../../lib/api-client';
import { ExplanationBlock } from './ExplanationBlock';
import { useAsync } from '../../lib/use-async';
import {
  AsyncView,
  Badge,
  Card,
  EmptyState,
  ErrorAlert,
  Field,
  MockBadge,
  PageHeader,
  SuccessAlert,
} from '../../ui';

export function RecommendationsPage({
  companyId,
  can,
}: {
  companyId: string;
  can: (p: Permission) => boolean;
}) {
  const { t } = useTranslation();
  const base = `/companies/${companyId}/optimization`;
  const [status, setStatus] = useState<RecommendationStatus>('open');
  const list = useAsync(
    () => api.get<{ data: RecommendationView[] }>(`${base}/recommendations?status=${status}`),
    [base, status],
  );
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState('');
  const [tick, setTick] = useState(0);
  const manage = can(Permission.OPTIMIZATION_MANAGE);
  const done = (msg: string) => {
    setError(null);
    setNotice(msg);
    setTick((n) => n + 1);
    list.reload();
  };
  return (
    <>
      <PageHeader title={t('nav.optimization')} subtitle={t('optimization.subtitle')} />
      {notice && <SuccessAlert message={notice} />}
      {error !== null && <ErrorAlert error={error} />}
      <SettingsCard base={base} canEdit={can(Permission.SPEND_APPROVE)} />
      {manage && (
        <p>
          <button
            type="button"
            className="btn-primary"
            onClick={() => {
              setError(null);
              api
                .post<{ created: number; expired: number; autoApplied: number }>(`${base}/run`)
                .then((r) => {
                  done(t('optimization.ran', r));
                }, setError);
            }}
          >
            {t('optimization.runNow')}
          </button>
        </p>
      )}
      <Card title={t('optimization.listTitle')}>
        <Field label={t('optimization.statusFilter')} htmlFor="rec-status">
          <select
            id="rec-status"
            value={status}
            onChange={(e) => {
              setStatus(e.target.value as RecommendationStatus);
            }}
          >
            {RECOMMENDATION_STATUSES.map((s) => (
              <option key={s} value={s}>
                {t(`optimization.status.${s}`)}
              </option>
            ))}
          </select>
        </Field>
        <AsyncView state={list.state} onRetry={list.reload}>
          {(d) =>
            d.data.length === 0 ? (
              <EmptyState message={t('optimization.empty')} />
            ) : (
              <ul className="plain-list">
                {d.data.map((r) => (
                  <RecommendationCard
                    key={r.id}
                    rec={r}
                    base={base}
                    manage={manage}
                    onDone={done}
                    onError={setError}
                  />
                ))}
              </ul>
            )
          }
        </AsyncView>
      </Card>
      <PerformanceCard base={base} refresh={tick} />
    </>
  );
}

function fmt(v: number | null, kpi: string, lang: string): string {
  if (v === null) return '—';
  const unit = (KPIS as Record<string, { unit: string } | undefined>)[kpi]?.unit;
  const n = new Intl.NumberFormat(lang, { maximumFractionDigits: 2 }).format(v);
  return unit === 'percent' ? `${n}%` : n;
}

/** One recommendation with its full evidence: what was measured, against which rule, and why. */
function RecommendationCard({
  rec: r,
  base,
  manage,
  onDone,
  onError,
}: {
  rec: RecommendationView;
  base: string;
  manage: boolean;
  onDone: (msg: string) => void;
  onError: (e: unknown) => void;
}) {
  const { t, i18n } = useTranslation();
  const ev = r.evidence;
  const budgetAction = r.action === 'increase_budget' || r.action === 'decrease_budget';
  const [budget, setBudget] = useState('');
  const kpi = t(`kpis.${ev.kpi}`, { defaultValue: ev.kpi });
  const observed =
    ev.mode === 'change_pct'
      ? t('optimization.evidenceChange', {
          kpi,
          change: fmt(ev.observed, 'pct', i18n.language),
          previous: fmt(ev.previousValue, ev.kpi, i18n.language),
          value: fmt(ev.value, ev.kpi, i18n.language),
        })
      : t('optimization.evidenceValue', { kpi, value: fmt(ev.value, ev.kpi, i18n.language) });
  const condition = t(`optimization.op.${ev.operator}`, {
    threshold:
      ev.mode === 'change_pct'
        ? `${String(ev.threshold)}%`
        : fmt(ev.threshold, ev.kpi, i18n.language),
  });
  return (
    <li className="card" aria-label={`${r.campaignName}: ${t(`optimization.action.${r.action}`)}`}>
      <div className="row-actions">
        <strong>{t(`optimization.action.${r.action}`)}</strong>
        {r.actionPercent !== null && <span>({r.actionPercent}%)</span>}
        <Badge
          tone={r.confidence === 'high' ? 'ok' : r.confidence === 'medium' ? 'info' : 'neutral'}
        >
          {t(`optimization.confidence.${r.confidence}`)}
        </Badge>
        {r.mock && <MockBadge />}
        {r.decidedBy === 'auto' && <Badge tone="warn">{t('optimization.autoApplied')}</Badge>}
      </div>
      <p>
        {r.campaignName} ·{' '}
        <span className="muted">
          {t(`integrations.platform.${r.platform}`, { defaultValue: r.platform })}
        </span>
      </p>
      <p data-testid="evidence">
        {observed} {t('optimization.rule', { rule: r.ruleName, condition })}
      </p>
      <p className="muted small">
        {t('optimization.sample', {
          spend: ev.spend,
          days: ev.days,
          from: ev.from,
          to: ev.to,
          min: ev.minSpend,
        })}
      </p>
      <blockquote className="muted">{r.rationale}</blockquote>
      <ExplanationBlock explanation={r.explanation} />
      {r.approvalId && <p className="small">{t('optimization.approvalSent')}</p>}
      {manage && r.status === 'open' && (
        <form
          className="inline-form"
          onSubmit={(e) => {
            e.preventDefault();
            onError(null);
            api
              .post(
                `${base}/recommendations/${r.id}/accept`,
                budgetAction ? { dailyBudget: Number(budget) } : {},
              )
              .then(() => {
                onDone(
                  t(
                    budgetAction || r.action === 'pause'
                      ? 'optimization.acceptedApproval'
                      : 'optimization.accepted',
                  ),
                );
              }, onError);
          }}
        >
          {budgetAction && (
            <Field label={t('optimization.newDailyBudget')} htmlFor={`budget-${r.id}`}>
              <input
                id={`budget-${r.id}`}
                type="number"
                min={0.01}
                step="0.01"
                required
                value={budget}
                onChange={(e) => {
                  setBudget(e.target.value);
                }}
              />
            </Field>
          )}
          <button type="submit" className="btn-primary">
            {t('optimization.accept')}
          </button>
          <button
            type="button"
            className="btn-secondary"
            onClick={() => {
              api.post(`${base}/recommendations/${r.id}/dismiss`, {}).then(() => {
                onDone(t('optimization.dismissed'));
              }, onError);
            }}
          >
            {t('optimization.dismiss')}
          </button>
        </form>
      )}
      {manage && r.status !== 'open' && r.status !== 'expired' && (
        <div className="row-actions" role="group" aria-label={t('optimization.wasUseful')}>
          <span className="small">{t('optimization.wasUseful')}</span>
          {[true, false].map((useful) => (
            <button
              key={String(useful)}
              type="button"
              className={r.useful === useful ? 'btn-primary' : 'btn-secondary'}
              aria-pressed={r.useful === useful}
              onClick={() => {
                api.post(`${base}/recommendations/${r.id}/feedback`, { useful }).then(() => {
                  onDone(t('optimization.thanks'));
                }, onError);
              }}
            >
              {t(useful ? 'common.yes' : 'common.no')}
            </button>
          ))}
        </div>
      )}
    </li>
  );
}

function SettingsCard({ base, canEdit }: { base: string; canEdit: boolean }) {
  const { t } = useTranslation();
  const s = useAsync(() => api.get<OptimizationSettingsView>(`${base}/settings`), [base]);
  const [draft, setDraft] = useState<Partial<OptimizationSettingsView>>({});
  const [error, setError] = useState<unknown>(null);
  const [saved, setSaved] = useState(false);
  return (
    <Card title={t('optimization.settingsTitle')}>
      <AsyncView state={s.state} onRetry={s.reload}>
        {(v) => {
          const cur = { ...v, ...draft };
          return (
            <form
              className="inline-form"
              onSubmit={(e) => {
                e.preventDefault();
                setError(null);
                api
                  .put(`${base}/settings`, {
                    lookbackDays: cur.lookbackDays,
                    autoApplyEnabled: cur.autoApplyEnabled,
                    maxAutoActionsPerDay: cur.maxAutoActionsPerDay,
                    version: v.version,
                  })
                  .then(() => {
                    setDraft({});
                    setSaved(true);
                    s.reload();
                  }, setError);
              }}
            >
              <p className="small" data-testid="autonomy-explainer">
                {t('optimization.autonomy', { level: v.autonomyLevel })}{' '}
                {v.effectiveAutoApply ? t('optimization.autoOn') : t('optimization.autoOff')}
              </p>
              {error !== null && <ErrorAlert error={error} />}
              {saved && <SuccessAlert message={t('optimization.settingsSaved')} />}
              <Field label={t('optimization.lookback')} htmlFor="opt-lookback">
                <select
                  id="opt-lookback"
                  disabled={!canEdit}
                  value={cur.lookbackDays}
                  onChange={(e) => {
                    setDraft({ ...draft, lookbackDays: Number(e.target.value) as 7 | 14 | 30 });
                  }}
                >
                  {[7, 14, 30].map((d) => (
                    <option key={d} value={d}>
                      {t('optimization.daysOption', { count: d })}
                    </option>
                  ))}
                </select>
              </Field>
              <label className="checkbox">
                <input
                  type="checkbox"
                  disabled={!canEdit}
                  checked={cur.autoApplyEnabled}
                  onChange={(e) => {
                    setDraft({ ...draft, autoApplyEnabled: e.target.checked });
                  }}
                />{' '}
                {t('optimization.autoApply')}
              </label>
              <Field label={t('optimization.maxAuto')} htmlFor="opt-max">
                <input
                  id="opt-max"
                  type="number"
                  min={0}
                  max={20}
                  disabled={!canEdit}
                  value={cur.maxAutoActionsPerDay}
                  onChange={(e) => {
                    setDraft({ ...draft, maxAutoActionsPerDay: Number(e.target.value) });
                  }}
                />
              </Field>
              {canEdit && (
                <button type="submit" className="btn-secondary">
                  {t('common.save')}
                </button>
              )}
            </form>
          );
        }}
      </AsyncView>
    </Card>
  );
}

function PerformanceCard({ base, refresh }: { base: string; refresh: number }) {
  const { t } = useTranslation();
  const p = useAsync(
    () => api.get<{ data: RulePerformance[] }>(`${base}/performance`),
    [base, refresh],
  );
  return (
    <Card title={t('optimization.performanceTitle')}>
      <p className="muted small">{t('optimization.performanceHint')}</p>
      <AsyncView state={p.state} onRetry={p.reload}>
        {(d) => (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th scope="col">{t('optimization.ruleName')}</th>
                  <th scope="col">{t('optimization.fired')}</th>
                  <th scope="col">{t('optimization.status.accepted')}</th>
                  <th scope="col">{t('optimization.status.applied')}</th>
                  <th scope="col">{t('optimization.status.dismissed')}</th>
                  <th scope="col">{t('optimization.useful')}</th>
                  <th scope="col">{t('optimization.outcome')}</th>
                </tr>
              </thead>
              <tbody>
                {d.data.map((r) => (
                  <tr key={r.ruleId}>
                    <th scope="row">{r.name}</th>
                    <td>{r.fired}</td>
                    <td>{r.accepted}</td>
                    <td>{r.applied}</td>
                    <td>{r.dismissed}</td>
                    <td>
                      {r.usefulYes} / {r.usefulNo}
                    </td>
                    <td>
                      {r.meanOutcomeChangePct === null
                        ? '—'
                        : t('optimization.outcomeValue', {
                            change: r.meanOutcomeChangePct,
                            n: r.outcomes,
                          })}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </AsyncView>
    </Card>
  );
}
