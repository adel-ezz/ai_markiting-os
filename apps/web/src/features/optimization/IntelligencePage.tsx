import { useState, type ReactNode, type SyntheticEvent } from 'react';
import { useTranslation } from 'react-i18next';
import {
  AD_PLATFORMS,
  EXPERTISE_KINDS,
  INTEL_CATEGORIES,
  KPIS,
  OBJECTIVES,
  Permission,
  decisionDraftFor,
  type DecisionView,
  type ExpertiseInput,
  type ExpertiseKind,
  type ExpertiseRevisionView,
  type ExpertiseView,
  type IntelCategory,
  type IntelFactor,
  type IntelRecommendation,
  type IntelReportSummary,
  type IntelReportView,
  type IntelSettings,
  type KpiId,
} from '@amos/shared';
import { api } from '../../lib/api-client';
import { ExplanationBlock } from './ExplanationBlock';
import { AccuracyView, ExpertiseFileImport, FeedbackBlock, HistoryImport } from './KnowledgeTools';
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
  TagInput,
  formatDate,
} from '../../ui';

type Tab = 'report' | 'decisions' | 'expertise' | 'accuracy';
const KPI_IDS = Object.keys(KPIS) as KpiId[];
const OUTCOME_TONE = {
  pending: 'neutral',
  success: 'ok',
  failure: 'danger',
  inconclusive: 'warn',
} as const;

/**
 * Media buying intelligence (Phase 21, ADR-0034): explainable recommendations judged by CRM
 * outcomes, the decision journal with automatically judged results, and the founder's editable
 * expertise base. Nothing here changes a campaign: decisions are a record, not an action.
 */
export function IntelligencePage({
  companyId,
  can,
}: {
  companyId: string;
  can: (p: Permission) => boolean;
}) {
  const { t } = useTranslation();
  const base = `/companies/${companyId}/intelligence`;
  const manage = can(Permission.OPTIMIZATION_MANAGE);
  const [tab, setTab] = useState<Tab>('report');
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState('');
  const [draft, setDraft] = useState<{ rec: IntelRecommendation; reportId: string } | null>(null);
  const ok = (msg: string) => {
    setError(null);
    setNotice(msg);
  };
  const fail = (e: unknown) => {
    setNotice('');
    setError(e);
  };

  return (
    <>
      <PageHeader title={t('nav.intelligence')} subtitle={t('intel.subtitle')} />
      <div className="toolbar" role="group" aria-label={t('intel.views')}>
        {(['report', 'decisions', 'expertise', 'accuracy'] as const).map((v) => (
          <button
            key={v}
            type="button"
            className={tab === v ? 'btn-primary' : 'btn-secondary'}
            aria-pressed={tab === v}
            onClick={() => {
              setTab(v);
            }}
          >
            {t(`intel.tabs.${v}`)}
          </button>
        ))}
      </div>
      {notice && <SuccessAlert message={notice} />}
      {error !== null && <ErrorAlert error={error} />}
      {tab === 'report' && (
        <ReportView
          base={base}
          manage={manage}
          onFail={fail}
          onDecide={(rec, reportId) => {
            setDraft({ rec, reportId });
            setTab('decisions');
          }}
        />
      )}
      {tab === 'decisions' && (
        <DecisionsView
          base={base}
          manage={manage}
          draft={draft}
          onDone={(msg) => {
            setDraft(null);
            ok(msg);
          }}
          onFail={fail}
        />
      )}
      {tab === 'expertise' && (
        <ExpertiseViewPanel base={base} manage={manage} onOk={ok} onFail={fail} />
      )}
      {tab === 'accuracy' && <AccuracyView base={base} />}
    </>
  );
}

// ---- report ------------------------------------------------------------------------------------

function ReportView({
  base,
  manage,
  onFail,
  onDecide,
}: {
  base: string;
  manage: boolean;
  onFail: (e: unknown) => void;
  onDecide: (r: IntelRecommendation, reportId: string) => void;
}) {
  const { t, i18n } = useTranslation();
  const [days, setDays] = useState(14);
  const [running, setRunning] = useState(false);
  const [selected, setSelected] = useState<string | null>(null);
  const list = useAsync(() => api.get<{ data: IntelReportSummary[] }>(`${base}/reports`), [base]);
  const reportId =
    selected ?? (list.state.status === 'ready' ? (list.state.data.data[0]?.id ?? null) : null);
  const report = useAsync(
    () =>
      reportId
        ? api.get<{ data: IntelReportView }>(`${base}/reports/${reportId}`).then((r) => r.data)
        : Promise.resolve(null),
    [base, reportId],
  );
  const run = () => {
    setRunning(true);
    api.post<{ data: IntelReportView }>(`${base}/reports`, { days }).then(
      (r) => {
        setRunning(false);
        setSelected(r.data.id);
        list.reload();
      },
      (e: unknown) => {
        setRunning(false);
        onFail(e);
      },
    );
  };

  return (
    <>
      <Card
        title={t('intel.reports')}
        actions={
          <div className="toolbar">
            <label className="inline-field">
              {t('mediaBuying.window')}{' '}
              <select
                value={days}
                onChange={(e) => {
                  setDays(Number(e.target.value));
                }}
              >
                {[7, 14, 30, 90].map((d) => (
                  <option key={d} value={d}>
                    {t('mediaBuying.days', { count: d })}
                  </option>
                ))}
              </select>
            </label>
            <button type="button" className="btn-primary" disabled={running} onClick={run}>
              {running ? t('intel.running') : t('intel.run')}
            </button>
          </div>
        }
      >
        <AsyncView state={list.state} onRetry={list.reload}>
          {(l) =>
            l.data.length === 0 ? (
              <EmptyState message={t('intel.noReports')} />
            ) : (
              <label className="inline-field">
                {t('intel.report')}{' '}
                <select
                  value={reportId ?? ''}
                  onChange={(e) => {
                    setSelected(e.target.value);
                  }}
                >
                  {l.data.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.source === 'historical_import'
                        ? `${t('kb.historical')}: ${r.label} · `
                        : ''}
                      {formatDate(r.createdAt, i18n.language)} · {r.range.from} – {r.range.to} (
                      {t('intel.recCount', { count: r.recommendations })})
                    </option>
                  ))}
                </select>
              </label>
            )
          }
        </AsyncView>
        <SettingsForm base={base} manage={manage} onFail={onFail} />
        {manage && (
          <HistoryImport
            base={base}
            onDone={(r) => {
              setSelected(r.id);
              list.reload();
            }}
            onFail={onFail}
          />
        )}
      </Card>
      <AsyncView state={report.state} onRetry={report.reload}>
        {(r) =>
          r && (
            <>
              {r.mock && (
                <p className="alert alert-warn" role="note">
                  {t('mediaBuying.mockNotice')}
                </p>
              )}
              {r.source === 'historical_import' && (
                <p className="alert alert-info" role="note" data-testid="historical-notice">
                  {t('kb.historicalNotice', { label: r.label })}
                </p>
              )}
              <Card title={t('intel.recommendations')}>
                {r.recommendations.length === 0 ? (
                  <EmptyState message={t('intel.noRecommendations')} />
                ) : (
                  <ol className="plain-list" data-testid="intel-recommendations">
                    {r.recommendations.map((rec) => (
                      <RecommendationItem
                        key={rec.key}
                        rec={rec}
                        feedback={
                          <FeedbackBlock
                            base={base}
                            reportId={r.id}
                            rec={rec}
                            manage={manage}
                            onSaved={report.reload}
                            onFail={onFail}
                          />
                        }
                        {...(manage
                          ? {
                              onDecide: () => {
                                onDecide(rec, r.id);
                              },
                            }
                          : {})}
                      />
                    ))}
                  </ol>
                )}
              </Card>
              <EconomicsTable report={r} />
            </>
          )
        }
      </AsyncView>
    </>
  );
}

function SettingsForm({
  base,
  manage,
  onFail,
}: {
  base: string;
  manage: boolean;
  onFail: (e: unknown) => void;
}) {
  const { t } = useTranslation();
  const settings = useAsync(() => api.get<{ data: IntelSettings }>(`${base}/settings`), [base]);
  const [margin, setMargin] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  if (settings.state.status !== 'ready') return null;
  const current = settings.state.data.data.grossMarginPct;
  const value = margin ?? (current === null ? '' : String(current));
  const save = (e: SyntheticEvent) => {
    e.preventDefault();
    setSaved(false);
    api
      .put(`${base}/settings`, { grossMarginPct: value === '' ? null : Number(value) })
      .then(() => {
        setSaved(true);
        settings.reload();
      }, onFail);
  };
  return (
    <form className="inline-form" onSubmit={save}>
      <Field
        label={t('intel.grossMargin')}
        hint={t('intel.grossMarginHint')}
        htmlFor="intel-margin"
      >
        <input
          id="intel-margin"
          type="number"
          min={1}
          max={100}
          step="0.1"
          value={value}
          disabled={!manage}
          onChange={(e) => {
            setMargin(e.target.value);
          }}
        />
      </Field>
      {manage && (
        <button type="submit" className="btn-secondary">
          {t('common.save')}
        </button>
      )}
      {saved && <span className="muted small">{t('intel.saved')}</span>}
    </form>
  );
}

function FactorValue({ f }: { f: IntelFactor }) {
  const { i18n } = useTranslation();
  if (f.value === null) return <>—</>;
  const n = new Intl.NumberFormat(i18n.language, { maximumFractionDigits: 2 }).format(f.value);
  return <>{f.unit === 'pct' ? `${n}%` : f.unit === 'ratio' ? `${n}×` : n}</>;
}

function RecommendationItem({
  rec,
  onDecide,
  feedback,
}: {
  rec: IntelRecommendation;
  onDecide?: () => void;
  feedback?: ReactNode;
}) {
  const { t, i18n } = useTranslation();
  const factorName = (id: string) =>
    i18n.exists(`intel.factors.${id}`) ? t(`intel.factors.${id}`) : t(`kpis.${id}`, id);
  return (
    <li className="card" data-testid="intel-rec">
      <div className="card-head">
        <h4>
          {t(`intel.actions.${rec.action}`, {
            subject: rec.subject?.campaignName ?? '',
            counterpart: rec.counterpart?.campaignName ?? '',
            pct: rec.shiftPct ?? 0,
          })}{' '}
          {rec.mock && <MockBadge />}
        </h4>
        <div className="toolbar">
          <Badge tone="info">{t(`intel.categories.${rec.category}`)}</Badge>
          <Badge
            tone={
              rec.confidence === 'high' ? 'ok' : rec.confidence === 'medium' ? 'warn' : 'neutral'
            }
          >
            {t(`intel.confidence.${rec.confidence}`)}
          </Badge>
          <span className="muted small">{t('intel.score', { score: rec.score })}</span>
        </div>
      </div>
      {rec.metric && (
        <p className="muted small">{t('intel.judgedBy', { metric: factorName(rec.metric) })}</p>
      )}
      <ExplanationBlock explanation={rec.explanation} />
      <details>
        <summary>{t('intel.why')}</summary>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th scope="col">{t('intel.factor')}</th>
                <th scope="col">{t('intel.campaign')}</th>
                <th scope="col">{t('intel.value')}</th>
                <th scope="col">{t('intel.benchmark')}</th>
                <th scope="col">{t('intel.source')}</th>
              </tr>
            </thead>
            <tbody>
              {rec.factors.map((f, i) => (
                <tr key={`${f.id}-${f.subject}-${String(i)}`}>
                  <th scope="row">{factorName(f.id)}</th>
                  <td>
                    {f.subject === 'self'
                      ? (rec.subject?.campaignName ?? t('intel.group'))
                      : f.subject === 'counterpart'
                        ? (rec.counterpart?.campaignName ?? '—')
                        : t('intel.group')}
                  </td>
                  <td>
                    <FactorValue f={f} />
                  </td>
                  <td>{f.benchmark ?? '—'}</td>
                  <td>{t(`intel.sources.${f.source}`)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {rec.expertise.length > 0 && (
          <>
            <h5>{t('intel.appliedExpertise')}</h5>
            <ul>
              {rec.expertise.map((e) => (
                <li key={e.id}>
                  {e.title} <span className="muted small">({t(`intel.kinds.${e.kind}`)})</span>
                </li>
              ))}
            </ul>
          </>
        )}
        {rec.history && (
          <p className="muted small">
            {t('intel.history', {
              success: rec.history.success,
              failure: rec.history.failure,
              rate: Math.round(rec.history.successRate * 100),
            })}
          </p>
        )}
      </details>
      {feedback}
      {onDecide && (
        <div className="row-actions">
          <button type="button" className="btn-secondary" onClick={onDecide}>
            {t('intel.recordDecision')}
          </button>
        </div>
      )}
    </li>
  );
}

function EconomicsTable({ report }: { report: IntelReportView }) {
  const { t, i18n } = useTranslation();
  if (report.economics.length === 0) return null;
  const n = (v: number | null) =>
    v === null ? '—' : new Intl.NumberFormat(i18n.language, { maximumFractionDigits: 2 }).format(v);
  const money = (v: number | null, c: string) =>
    v === null
      ? '—'
      : new Intl.NumberFormat(i18n.language, { style: 'currency', currency: c }).format(v);
  return (
    <Card title={t('intel.economics')}>
      <div className="table-wrap">
        <table data-testid="intel-economics">
          <thead>
            <tr>
              <th scope="col">{t('intel.campaign')}</th>
              <th scope="col">{t('kpis.spend')}</th>
              <th scope="col">{t('intel.factors.crm_leads')}</th>
              <th scope="col">{t('intel.factors.cpl')}</th>
              <th scope="col">{t('intel.factors.cost_per_qualified')}</th>
              <th scope="col">{t('intel.factors.cac')}</th>
              <th scope="col">{t('intel.crmRoas')}</th>
              <th scope="col">{t('intel.factors.poas')}</th>
            </tr>
          </thead>
          <tbody>
            {report.economics.map((row) => (
              <tr key={`${row.platform}:${row.campaignId}`}>
                <th scope="row">
                  {row.campaignName} <span className="muted small">({row.platform})</span>
                </th>
                <td>{money(row.e.spend, row.currency)}</td>
                <td>{row.e.leads}</td>
                <td>{money(row.e.costPerLead, row.currency)}</td>
                <td>{money(row.e.costPerQualified, row.currency)}</td>
                <td>{money(row.e.cac, row.currency)}</td>
                <td>{n(row.e.roas)}</td>
                <td>{n(row.e.poas)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

// ---- decisions ---------------------------------------------------------------------------------

function DecisionsView({
  base,
  manage,
  draft,
  onDone,
  onFail,
}: {
  base: string;
  manage: boolean;
  draft: { rec: IntelRecommendation; reportId: string } | null;
  onDone: (msg: string) => void;
  onFail: (e: unknown) => void;
}) {
  const { t, i18n } = useTranslation();
  const list = useAsync(() => api.get<{ data: DecisionView[] }>(`${base}/decisions`), [base]);
  const review = () => {
    api.post<{ data: { judged: number } }>(`${base}/decisions/review`).then((r) => {
      onDone(t('intel.reviewed', { count: r.data.judged }));
      list.reload();
    }, onFail);
  };
  return (
    <>
      {manage && (
        <DecisionForm
          key={draft?.rec.key ?? 'blank'}
          base={base}
          draft={draft}
          onDone={(msg) => {
            onDone(msg);
            list.reload();
          }}
          onFail={onFail}
        />
      )}
      <Card
        title={t('intel.journal')}
        actions={
          manage && (
            <button type="button" className="btn-secondary" onClick={review}>
              {t('intel.reviewDue')}
            </button>
          )
        }
      >
        <AsyncView state={list.state} onRetry={list.reload}>
          {(l) =>
            l.data.length === 0 ? (
              <EmptyState message={t('intel.noDecisions')} />
            ) : (
              <div className="table-wrap">
                <table data-testid="intel-decisions">
                  <thead>
                    <tr>
                      <th scope="col">{t('intel.decision')}</th>
                      <th scope="col">{t('intel.kpi')}</th>
                      <th scope="col">{t('intel.baseline')}</th>
                      <th scope="col">{t('intel.after')}</th>
                      <th scope="col">{t('intel.outcome')}</th>
                      <th scope="col">{t('intel.reviewAt')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {l.data.map((d) => (
                      <DecisionRow
                        key={d.id}
                        d={d}
                        base={base}
                        manage={manage}
                        locale={i18n.language}
                        onDone={(msg) => {
                          onDone(msg);
                          list.reload();
                        }}
                        onFail={onFail}
                      />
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

function DecisionRow({
  d,
  base,
  manage,
  locale,
  onDone,
  onFail,
}: {
  d: DecisionView;
  base: string;
  manage: boolean;
  locale: string;
  onDone: (msg: string) => void;
  onFail: (e: unknown) => void;
}) {
  const { t } = useTranslation();
  const [outcome, setOutcome] = useState<'success' | 'failure' | 'inconclusive'>('success');
  const [note, setNote] = useState('');
  const n = (v: number | null) =>
    v === null ? '—' : new Intl.NumberFormat(locale, { maximumFractionDigits: 4 }).format(v);
  const save = (e: SyntheticEvent) => {
    e.preventDefault();
    api.put(`${base}/decisions/${d.id}/outcome`, { outcome, note }).then(() => {
      onDone(t('intel.outcomeSaved'));
    }, onFail);
  };
  return (
    <tr>
      <th scope="row">
        {d.title} {d.mock && <MockBadge />}
        <div className="muted small">
          {t(`intel.categories.${d.category}`)} ·{' '}
          {d.campaignName ?? d.campaignId ?? t('intel.group')} · {formatDate(d.decidedAt, locale)}
        </div>
        <div className="small">{d.rationale}</div>
      </th>
      <td>
        {t(`kpis.${d.kpi}`, d.kpi)} {d.expected === 'up' ? '↑' : '↓'}
      </td>
      <td>{n(d.baseline)}</td>
      <td>
        {n(d.after)}
        {d.changePct !== null && <span className="muted small"> ({d.changePct}%)</span>}
      </td>
      <td>
        <Badge tone={OUTCOME_TONE[d.outcome]}>{t(`intel.outcomes.${d.outcome}`)}</Badge>
        {d.judgedBy && <div className="muted small">{t(`intel.judged.${d.judgedBy}`)}</div>}
        {d.outcomeNote && <div className="small">{d.outcomeNote}</div>}
        {manage && (
          <details>
            <summary>{t('intel.setOutcome')}</summary>
            <form onSubmit={save}>
              <label className="block">
                {t('intel.outcome')}
                <select
                  value={outcome}
                  onChange={(e) => {
                    setOutcome(e.target.value as typeof outcome);
                  }}
                >
                  {(['success', 'failure', 'inconclusive'] as const).map((o) => (
                    <option key={o} value={o}>
                      {t(`intel.outcomes.${o}`)}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block">
                {t('intel.note')}
                <textarea
                  required
                  minLength={3}
                  maxLength={2000}
                  value={note}
                  onChange={(e) => {
                    setNote(e.target.value);
                  }}
                />
              </label>
              <button type="submit" className="btn-secondary">
                {t('common.save')}
              </button>
            </form>
          </details>
        )}
      </td>
      <td>{formatDate(d.reviewAt, locale)}</td>
    </tr>
  );
}

function DecisionForm({
  base,
  draft,
  onDone,
  onFail,
}: {
  base: string;
  draft: { rec: IntelRecommendation; reportId: string } | null;
  onDone: (msg: string) => void;
  onFail: (e: unknown) => void;
}) {
  const { t } = useTranslation();
  const rec = draft?.rec;
  const d = rec ? decisionDraftFor(rec) : null;
  const [category, setCategory] = useState<IntelCategory>(d?.category ?? 'budget');
  const [action, setAction] = useState(d?.action ?? '');
  const [title, setTitle] = useState(
    rec
      ? t(`intel.actions.${rec.action}`, {
          subject: rec.subject?.campaignName ?? '',
          counterpart: rec.counterpart?.campaignName ?? '',
          pct: rec.shiftPct ?? 0,
        })
      : '',
  );
  const [rationale, setRationale] = useState('');
  const [campaignId, setCampaignId] = useState(rec?.subject?.campaignId ?? '');
  const [kpi, setKpi] = useState<KpiId>(d?.kpi ?? 'cpl');
  const [expected, setExpected] = useState<'up' | 'down'>(d?.expected ?? 'down');
  const [reviewAfterDays, setReviewAfterDays] = useState(7);

  const submit = (e: SyntheticEvent) => {
    e.preventDefault();
    const platform = rec?.subject?.platform;
    api
      .post(`${base}/decisions`, {
        category,
        action,
        title,
        rationale,
        kpi,
        expected,
        reviewAfterDays,
        ...(campaignId ? { campaignId } : {}),
        ...(rec?.subject && campaignId === rec.subject.campaignId
          ? { campaignName: rec.subject.campaignName }
          : {}),
        ...(platform && (AD_PLATFORMS as readonly string[]).includes(platform) ? { platform } : {}),
        ...(draft
          ? {
              reportId: draft.reportId,
              recommendationKey: draft.rec.key,
              expertiseIds: draft.rec.expertise.map((x) => x.id),
            }
          : {}),
      })
      .then(() => {
        onDone(t('intel.decisionSaved'));
      }, onFail);
  };

  return (
    <Card title={t('intel.newDecision')}>
      {rec && <p className="muted small">{t('intel.fromRecommendation')}</p>}
      <form onSubmit={submit} className="grid-2">
        <Field label={t('intel.decisionTitle')} htmlFor="dec-title">
          <input
            id="dec-title"
            required
            minLength={3}
            maxLength={200}
            value={title}
            onChange={(e) => {
              setTitle(e.target.value);
            }}
          />
        </Field>
        <Field label={t('intel.category')} htmlFor="dec-category">
          <select
            id="dec-category"
            value={category}
            onChange={(e) => {
              setCategory(e.target.value as IntelCategory);
            }}
          >
            {INTEL_CATEGORIES.map((c) => (
              <option key={c} value={c}>
                {t(`intel.categories.${c}`)}
              </option>
            ))}
          </select>
        </Field>
        <Field label={t('intel.action')} hint={t('intel.actionHint')} htmlFor="dec-action">
          <input
            id="dec-action"
            required
            pattern="[a-z][a-z0-9_]{1,40}"
            value={action}
            onChange={(e) => {
              setAction(e.target.value);
            }}
          />
        </Field>
        <Field label={t('intel.campaignId')} htmlFor="dec-campaign">
          <input
            id="dec-campaign"
            maxLength={120}
            value={campaignId}
            onChange={(e) => {
              setCampaignId(e.target.value);
            }}
          />
        </Field>
        <Field label={t('intel.kpi')} htmlFor="dec-kpi">
          <select
            id="dec-kpi"
            value={kpi}
            onChange={(e) => {
              const k = e.target.value as KpiId;
              setKpi(k);
              setExpected(KPIS[k].better === 'lower' ? 'down' : 'up');
            }}
          >
            {KPI_IDS.map((k) => (
              <option key={k} value={k}>
                {t(`kpis.${k}`, k)}
              </option>
            ))}
          </select>
        </Field>
        <Field label={t('intel.expected')} htmlFor="dec-expected">
          <select
            id="dec-expected"
            value={expected}
            onChange={(e) => {
              setExpected(e.target.value as 'up' | 'down');
            }}
          >
            <option value="down">{t('intel.down')}</option>
            <option value="up">{t('intel.up')}</option>
          </select>
        </Field>
        <Field label={t('intel.reviewAfter')} htmlFor="dec-review">
          <input
            id="dec-review"
            type="number"
            min={3}
            max={60}
            value={reviewAfterDays}
            onChange={(e) => {
              setReviewAfterDays(Number(e.target.value));
            }}
          />
        </Field>
        <Field label={t('intel.rationale')} htmlFor="dec-rationale">
          <textarea
            id="dec-rationale"
            required
            minLength={5}
            maxLength={4000}
            value={rationale}
            onChange={(e) => {
              setRationale(e.target.value);
            }}
          />
        </Field>
        <div className="row-actions">
          <button type="submit" className="btn-primary">
            {t('intel.saveDecision')}
          </button>
        </div>
      </form>
    </Card>
  );
}

// ---- expertise base ----------------------------------------------------------------------------

const EMPTY_ENTRY: ExpertiseInput = {
  kind: 'principle',
  title: '',
  body: '',
  tags: { platforms: [], objectives: [], industries: [], categories: [] },
  enabled: true,
};

function ExpertiseViewPanel({
  base,
  manage,
  onOk,
  onFail,
}: {
  base: string;
  manage: boolean;
  onOk: (msg: string) => void;
  onFail: (e: unknown) => void;
}) {
  const { t } = useTranslation();
  const list = useAsync(() => api.get<{ data: ExpertiseView[] }>(`${base}/expertise`), [base]);
  const [editing, setEditing] = useState<ExpertiseView | 'new' | null>(null);
  const done = (msg: string) => {
    setEditing(null);
    onOk(msg);
    list.reload();
  };
  return (
    <>
      {editing !== null && (
        <ExpertiseForm
          key={editing === 'new' ? 'new' : `${editing.id}:${String(editing.version)}`}
          base={base}
          entry={editing === 'new' ? null : editing}
          onDone={done}
          onCancel={() => {
            setEditing(null);
          }}
          onFail={onFail}
        />
      )}
      {manage && editing === null && (
        <ExpertiseFileImport base={base} onDone={done} onFail={onFail} />
      )}
      <Card
        title={t('intel.expertise')}
        actions={
          manage &&
          editing === null && (
            <div className="toolbar">
              <button
                type="button"
                className="btn-secondary"
                onClick={() => {
                  api
                    .post<{ data: { imported: number; skipped: number } }>(
                      `${base}/expertise/import-notes`,
                    )
                    .then((r) => {
                      done(t('intel.notesImported', { ...r.data }));
                    }, onFail);
                }}
              >
                {t('intel.importNotes')}
              </button>
              <button
                type="button"
                className="btn-primary"
                onClick={() => {
                  setEditing('new');
                }}
              >
                {t('intel.addExpertise')}
              </button>
            </div>
          )
        }
      >
        <p className="muted small">{t('intel.expertiseHelp')}</p>
        <AsyncView state={list.state} onRetry={list.reload}>
          {(l) =>
            l.data.length === 0 ? (
              <EmptyState message={t('intel.noExpertise')} />
            ) : (
              <ul className="plain-list" data-testid="intel-expertise">
                {l.data.map((e) => (
                  <ExpertiseItem
                    key={e.id}
                    e={e}
                    base={base}
                    manage={manage}
                    onEdit={() => {
                      setEditing(e);
                    }}
                    onDeleted={() => {
                      done(t('intel.expertiseDeleted'));
                    }}
                    onFail={onFail}
                  />
                ))}
              </ul>
            )
          }
        </AsyncView>
      </Card>
    </>
  );
}

function ExpertiseItem({
  e,
  base,
  manage,
  onEdit,
  onDeleted,
  onFail,
}: {
  e: ExpertiseView;
  base: string;
  manage: boolean;
  onEdit: () => void;
  onDeleted: () => void;
  onFail: (e: unknown) => void;
}) {
  const { t, i18n } = useTranslation();
  const [revs, setRevs] = useState<ExpertiseRevisionView[] | null>(null);
  const tags = [
    ...e.tags.platforms,
    ...e.tags.objectives.map((o) => t(`objectives.${o}`)),
    ...e.tags.industries,
    ...e.tags.categories.map((c) => t(`intel.categories.${c}`)),
  ];
  return (
    <li className="card">
      <div className="card-head">
        <h4>
          {e.title} {!e.enabled && <Badge tone="neutral">{t('intel.disabled')}</Badge>}
          {e.source === 'starter' && <Badge tone="info">{t('intel.starter')}</Badge>}
        </h4>
        <Badge tone="info">{t(`intel.kinds.${e.kind}`)}</Badge>
      </div>
      <p>{e.body}</p>
      {e.benchmark && (
        <p className="small">
          {t('intel.benchmarkLine', {
            kpi: t(`kpis.${e.benchmark.kpi}`, e.benchmark.kpi),
            good: e.benchmark.good,
            poor: e.benchmark.poor,
          })}
        </p>
      )}
      {tags.length > 0 && <p className="muted small">{tags.join(' · ')}</p>}
      <p className="muted small">
        {t('intel.track', {
          success: e.track.success,
          failure: e.track.failure,
          inconclusive: e.track.inconclusive,
        })}{' '}
        · {t('intel.version', { version: e.version })}
      </p>
      <div className="row-actions">
        <button
          type="button"
          className="btn-link"
          onClick={() => {
            if (revs) setRevs(null);
            else
              api
                .get<{ data: ExpertiseRevisionView[] }>(`${base}/expertise/${e.id}/revisions`)
                .then((r) => {
                  setRevs(r.data);
                }, onFail);
          }}
        >
          {revs ? t('intel.hideHistory') : t('intel.showHistory')}
        </button>
        {manage && (
          <>
            <button type="button" className="btn-secondary" onClick={onEdit}>
              {t('common.edit')}
            </button>
            <ConfirmButton
              label={t('common.delete')}
              confirm={t('intel.confirmDelete', { title: e.title })}
              onConfirm={() => {
                api.del(`${base}/expertise/${e.id}`).then(onDeleted, onFail);
              }}
            />
          </>
        )}
      </div>
      {revs && (
        <ol className="small" aria-label={t('intel.history_label')}>
          {revs.map((r) => (
            <li key={r.version}>
              {t('intel.version', { version: r.version })} ·{' '}
              {formatDate(r.changedAt, i18n.language)} ·{' '}
              {'deleted' in r.entry ? t('intel.deletedRev') : r.entry.title}
            </li>
          ))}
        </ol>
      )}
    </li>
  );
}

function ExpertiseForm({
  base,
  entry,
  onDone,
  onCancel,
  onFail,
}: {
  base: string;
  entry: ExpertiseView | null;
  onDone: (msg: string) => void;
  onCancel: () => void;
  onFail: (e: unknown) => void;
}) {
  const { t } = useTranslation();
  const start: ExpertiseInput = entry
    ? {
        kind: entry.kind,
        title: entry.title,
        body: entry.body,
        tags: entry.tags,
        enabled: entry.enabled,
        ...(entry.benchmark ? { benchmark: entry.benchmark } : {}),
      }
    : EMPTY_ENTRY;
  const [v, setV] = useState<ExpertiseInput>(start);
  const [bench, setBench] = useState<{ kpi: KpiId; good: string; poor: string }>({
    kpi: start.benchmark?.kpi ?? 'cpl',
    good: String(start.benchmark?.good ?? ''),
    poor: String(start.benchmark?.poor ?? ''),
  });
  const set = (p: Partial<ExpertiseInput>) => {
    setV({ ...v, ...p });
  };
  const setTags = (p: Partial<ExpertiseInput['tags']>) => {
    setV({ ...v, tags: { ...v.tags, ...p } });
  };
  const submit = (e: SyntheticEvent) => {
    e.preventDefault();
    const rest: ExpertiseInput = { ...v };
    delete rest.benchmark;
    const body: ExpertiseInput =
      v.kind === 'benchmark'
        ? {
            ...rest,
            benchmark: { kpi: bench.kpi, good: Number(bench.good), poor: Number(bench.poor) },
          }
        : rest;
    const req = entry
      ? api.put(`${base}/expertise/${entry.id}`, { version: entry.version, entry: body })
      : api.post(`${base}/expertise`, body);
    req.then(() => {
      onDone(t('intel.expertiseSaved'));
    }, onFail);
  };
  return (
    <Card title={entry ? t('intel.editExpertise') : t('intel.addExpertise')}>
      <form onSubmit={submit} className="grid-2">
        <Field label={t('intel.kind')} htmlFor="exp-kind">
          <select
            id="exp-kind"
            value={v.kind}
            onChange={(e) => {
              set({ kind: e.target.value as ExpertiseKind });
            }}
          >
            {EXPERTISE_KINDS.map((k) => (
              <option key={k} value={k}>
                {t(`intel.kinds.${k}`)}
              </option>
            ))}
          </select>
        </Field>
        <Field label={t('intel.entryTitle')} htmlFor="exp-title">
          <input
            id="exp-title"
            required
            minLength={3}
            maxLength={160}
            value={v.title}
            onChange={(e) => {
              set({ title: e.target.value });
            }}
          />
        </Field>
        <Field label={t('intel.body')} htmlFor="exp-body">
          <textarea
            id="exp-body"
            required
            minLength={10}
            maxLength={4000}
            rows={4}
            value={v.body}
            onChange={(e) => {
              set({ body: e.target.value });
            }}
          />
        </Field>
        {v.kind === 'benchmark' && (
          <fieldset>
            <legend>{t('intel.benchmark')}</legend>
            <label className="block">
              {t('intel.kpi')}
              <select
                value={bench.kpi}
                onChange={(e) => {
                  setBench({ ...bench, kpi: e.target.value as KpiId });
                }}
              >
                {KPI_IDS.map((k) => (
                  <option key={k} value={k}>
                    {t(`kpis.${k}`, k)}
                  </option>
                ))}
              </select>
            </label>
            <label className="block">
              {t('intel.good')}
              <input
                type="number"
                step="any"
                min={0}
                required
                value={bench.good}
                onChange={(e) => {
                  setBench({ ...bench, good: e.target.value });
                }}
              />
            </label>
            <label className="block">
              {t('intel.poor')}
              <input
                type="number"
                step="any"
                min={0}
                required
                value={bench.poor}
                onChange={(e) => {
                  setBench({ ...bench, poor: e.target.value });
                }}
              />
            </label>
          </fieldset>
        )}
        <Field
          label={t('intel.tagPlatforms')}
          hint={AD_PLATFORMS.join(', ')}
          htmlFor="exp-platforms"
        >
          <TagInput
            id="exp-platforms"
            value={v.tags.platforms}
            validate={(x) => (AD_PLATFORMS as readonly string[]).includes(x)}
            onChange={(x) => {
              setTags({ platforms: x as ExpertiseInput['tags']['platforms'] });
            }}
          />
        </Field>
        <Field
          label={t('intel.tagObjectives')}
          hint={OBJECTIVES.join(', ')}
          htmlFor="exp-objectives"
        >
          <TagInput
            id="exp-objectives"
            value={v.tags.objectives}
            validate={(x) => (OBJECTIVES as readonly string[]).includes(x)}
            onChange={(x) => {
              setTags({ objectives: x as ExpertiseInput['tags']['objectives'] });
            }}
          />
        </Field>
        <Field label={t('intel.tagIndustries')} htmlFor="exp-industries">
          <TagInput
            id="exp-industries"
            value={v.tags.industries}
            validate={(x) => x.length >= 2 && x.length <= 60}
            onChange={(x) => {
              setTags({ industries: x });
            }}
          />
        </Field>
        <Field
          label={t('intel.tagCategories')}
          hint={INTEL_CATEGORIES.join(', ')}
          htmlFor="exp-categories"
        >
          <TagInput
            id="exp-categories"
            value={v.tags.categories}
            validate={(x) => (INTEL_CATEGORIES as readonly string[]).includes(x)}
            onChange={(x) => {
              setTags({ categories: x as IntelCategory[] });
            }}
          />
        </Field>
        <label className="block">
          <input
            type="checkbox"
            checked={v.enabled}
            onChange={(e) => {
              set({ enabled: e.target.checked });
            }}
          />{' '}
          {t('intel.enabled')}
        </label>
        <div className="row-actions">
          <button type="submit" className="btn-primary">
            {t('common.save')}
          </button>
          <button type="button" className="btn-secondary" onClick={onCancel}>
            {t('common.cancel')}
          </button>
        </div>
      </form>
    </Card>
  );
}
