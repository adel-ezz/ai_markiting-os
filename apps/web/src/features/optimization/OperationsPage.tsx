import { useState } from 'react';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import {
  Permission,
  type ActionPlanSummary,
  type ActionPlanView,
  type AdChangeView,
  type OpsSignal,
  type PlanItem,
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
  MockBadge,
  PageHeader,
  SuccessAlert,
  formatDate,
} from '../../ui';

const SEVERITY_TONE = { critical: 'danger', warning: 'warn', info: 'neutral' } as const;
const PRIORITY_TONE = { 1: 'danger', 2: 'warn', 3: 'neutral' } as const;

/**
 * Autonomous operations (Phase 22, ADR-0035): monitoring signals, the daily action plan and the
 * log of applied platform changes with rollback. Nothing here changes an ad account by itself:
 * a rollback is a new approval request, checked again when it is approved.
 */
export function OperationsPage({
  companyId,
  can,
}: {
  companyId: string;
  can: (p: Permission) => boolean;
}) {
  const { t, i18n } = useTranslation();
  const base = `/companies/${companyId}/operations`;
  const manage = can(Permission.OPTIMIZATION_MANAGE);
  const rollbackAllowed = can(Permission.CAMPAIGNS_MANAGE);
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState('');
  const [selected, setSelected] = useState<string | null>(null);
  const [running, setRunning] = useState(false);
  const list = useAsync(() => api.get<{ data: ActionPlanSummary[] }>(`${base}/plans`), [base]);
  const planId =
    selected ?? (list.state.status === 'ready' ? (list.state.data.data[0]?.id ?? null) : null);
  const plan = useAsync(
    () =>
      planId
        ? api.get<{ data: ActionPlanView }>(`${base}/plans/${planId}`).then((r) => r.data)
        : Promise.resolve(null),
    [base, planId],
  );
  const changes = useAsync(
    () => api.get<{ data: AdChangeView[] }>(`/companies/${companyId}/integrations/changes`),
    [companyId],
  );

  const run = () => {
    setRunning(true);
    setError(null);
    api.post<{ data: ActionPlanView }>(`${base}/plans`).then(
      (r) => {
        setRunning(false);
        setSelected(r.data.id);
        setNotice(t('ops.planBuilt'));
        list.reload();
      },
      (e: unknown) => {
        setRunning(false);
        setError(e);
      },
    );
  };
  const rollback = (c: AdChangeView) => {
    setError(null);
    api.post(`/companies/${companyId}/integrations/changes/${c.id}/rollback`).then(() => {
      setNotice(t('ops.rollbackRequested'));
      changes.reload();
    }, setError);
  };

  return (
    <>
      <PageHeader
        title={t('nav.operations')}
        subtitle={t('ops.subtitle')}
        actions={
          manage && (
            <button type="button" className="btn-primary" disabled={running} onClick={run}>
              {running ? t('ops.building') : t('ops.build')}
            </button>
          )
        }
      />
      {notice && <SuccessAlert message={notice} />}
      {error !== null && <ErrorAlert error={error} />}
      <AsyncView state={list.state} onRetry={list.reload}>
        {(l) =>
          l.data.length === 0 ? (
            <EmptyState message={t('ops.noPlans')} />
          ) : (
            <label className="inline-field">
              {t('ops.plan')}{' '}
              <select
                value={planId ?? ''}
                onChange={(e) => {
                  setSelected(e.target.value);
                }}
              >
                {l.data.map((p) => (
                  <option key={p.id} value={p.id}>
                    {formatDate(p.createdAt, i18n.language)} · {t(`ops.trigger.${p.trigger}`)} ·{' '}
                    {t('ops.criticalCount', { count: p.critical })}
                  </option>
                ))}
              </select>
            </label>
          )
        }
      </AsyncView>
      <AsyncView state={plan.state} onRetry={plan.reload}>
        {(p) => p && <PlanView plan={p} companyId={companyId} />}
      </AsyncView>
      <Card title={t('ops.changes')}>
        <p className="muted small">{t('ops.changesHelp')}</p>
        <AsyncView state={changes.state} onRetry={changes.reload}>
          {(c) =>
            c.data.length === 0 ? (
              <EmptyState message={t('ops.noChanges')} />
            ) : (
              <div className="table-wrap">
                <table data-testid="ops-changes">
                  <thead>
                    <tr>
                      <th scope="col">{t('ops.when')}</th>
                      <th scope="col">{t('ops.entity')}</th>
                      <th scope="col">{t('ops.change')}</th>
                      <th scope="col">{t('ops.before')}</th>
                      <th scope="col">{t('ops.rollback')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {c.data.map((ch) => (
                      <tr key={ch.id}>
                        <td>{formatDate(ch.createdAt, i18n.language)}</td>
                        <th scope="row">
                          {ch.entityName || ch.entityId}{' '}
                          <span className="muted small">
                            ({ch.platform}, {t(`ops.levels.${ch.level}`)})
                          </span>{' '}
                          {ch.mock && <MockBadge />}
                          {ch.rollbackOf && (
                            <div className="muted small">{t('ops.isRollback')}</div>
                          )}
                        </th>
                        <td>{describeChange(t, ch.change)}</td>
                        <td>{ch.before ? describeChange(t, ch.before) : t('ops.unknown')}</td>
                        <td>
                          {ch.rollback ? (
                            <Badge tone="info">
                              {t('ops.rollbackStatus', {
                                status: t(`ops.approval.${ch.rollback.status}`, ch.rollback.status),
                              })}
                            </Badge>
                          ) : 'unavailable' in ch.reverse ? (
                            <span className="muted small">
                              {t(`ops.unavailable.${ch.reverse.unavailable}`)}
                            </span>
                          ) : null}
                          {rollbackAllowed &&
                            !('unavailable' in ch.reverse) &&
                            (!ch.rollback ||
                              ['rejected', 'expired', 'failed'].includes(ch.rollback.status)) && (
                              <button
                                type="button"
                                className="btn-secondary"
                                onClick={() => {
                                  rollback(ch);
                                }}
                              >
                                {t('ops.requestRollback')}
                              </button>
                            )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )
          }
        </AsyncView>
      </Card>
    </>
  );
}

function describeChange(t: TFunction, c: { status?: string; dailyBudget?: number | null }): string {
  if (c.status && c.dailyBudget !== undefined && c.dailyBudget !== null)
    return `${t(`ops.status.${c.status}`, c.status)} · ${t('ops.budget', { value: c.dailyBudget })}`;
  if (c.status) return t(`ops.status.${c.status}`, c.status);
  if (c.dailyBudget !== undefined && c.dailyBudget !== null)
    return t('ops.budget', { value: c.dailyBudget });
  return '—';
}

function PlanView({ plan, companyId }: { plan: ActionPlanView; companyId: string }) {
  const { t, i18n } = useTranslation();
  const n = (v: number | null) =>
    v === null ? '—' : new Intl.NumberFormat(i18n.language, { maximumFractionDigits: 2 }).format(v);
  const subject = (i: PlanItem | OpsSignal) =>
    i.adName ? `${i.adName} (${i.campaignName ?? ''})` : (i.campaignName ?? '');
  return (
    <>
      {plan.mock && (
        <p className="alert alert-warn" role="note">
          {t('mediaBuying.mockNotice')}
        </p>
      )}
      <Card title={t('ops.today')}>
        {plan.items.length === 0 ? (
          <EmptyState message={t('ops.nothingToDo')} />
        ) : (
          <ol className="plain-list" data-testid="ops-plan">
            {plan.items.map((i, k) => (
              <li key={`${i.action}-${String(k)}`} className="card">
                <div className="card-head">
                  <h4>
                    {t(`ops.actions.${i.action}`, { subject: subject(i), count: i.count ?? 0 })}
                  </h4>
                  <div className="toolbar">
                    <Badge tone={PRIORITY_TONE[i.priority]}>
                      {t(`ops.priority.${String(i.priority)}`)}
                    </Badge>
                    <Badge tone="info">{t(`ops.requires.${i.requires}`)}</Badge>
                    <Badge
                      tone={
                        i.confidence === 'high'
                          ? 'ok'
                          : i.confidence === 'medium'
                            ? 'info'
                            : 'neutral'
                      }
                    >
                      {t(`intel.confidence.${i.confidence}`)}
                    </Badge>
                  </div>
                </div>
                <p className="small">{t(`ops.why.${i.action}`)}</p>
                {i.signalIds.length > 0 && (
                  <p className="muted small">
                    {t('ops.evidence', {
                      signals: plan.signals
                        .filter((s) => i.signalIds.includes(s.id))
                        .map((s) => t(`ops.kinds.${s.kind}`))
                        .join(', '),
                    })}
                  </p>
                )}
                <ExplanationBlock explanation={{ impact: i.impact, risks: i.risks }} />
                <a className="small" href={`#/c/${companyId}/${i.link}`}>
                  {t(`nav.${i.link}`, i.link)}
                </a>
              </li>
            ))}
          </ol>
        )}
      </Card>
      <Card title={t('ops.signals')}>
        {plan.signals.length === 0 ? (
          <EmptyState message={t('ops.noSignals')} />
        ) : (
          <div className="table-wrap">
            <table data-testid="ops-signals">
              <thead>
                <tr>
                  <th scope="col">{t('ops.signal')}</th>
                  <th scope="col">{t('ops.subject')}</th>
                  <th scope="col">{t('ops.metric')}</th>
                  <th scope="col">{t('ops.value')}</th>
                  <th scope="col">{t('ops.baseline')}</th>
                  <th scope="col">{t('ops.changePct')}</th>
                </tr>
              </thead>
              <tbody>
                {plan.signals.map((s) => (
                  <tr key={s.id}>
                    <th scope="row">
                      <Badge tone={SEVERITY_TONE[s.severity]}>
                        {t(`ops.severity.${s.severity}`)}
                      </Badge>{' '}
                      {t(`ops.kinds.${s.kind}`)} {s.mock && <MockBadge />}
                    </th>
                    <td>
                      {subject(s)} <span className="muted small">({s.platform})</span>
                    </td>
                    <td>{t(`ops.metrics.${s.metric}`)}</td>
                    <td>{n(s.value)}</td>
                    <td>{n(s.baseline)}</td>
                    <td>{s.changePct === null ? '—' : `${n(s.changePct)}%`}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </>
  );
}
