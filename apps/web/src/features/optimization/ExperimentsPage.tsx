import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  EXPERIMENT_METRICS,
  Permission,
  type AnalyticsOverview,
  type ExperimentMetric,
  type ExperimentView,
} from '@amos/shared';
import { api } from '../../lib/api-client';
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
import { day } from '../analytics/AnalyticsPage';

const VERDICT_TONE = {
  control: 'neutral',
  better: 'ok',
  worse: 'danger',
  inconclusive: 'neutral',
  insufficient_data: 'warn',
} as const;

export function ExperimentsPage({
  companyId,
  can,
}: {
  companyId: string;
  can: (p: Permission) => boolean;
}) {
  const { t } = useTranslation();
  const base = `/companies/${companyId}/optimization/experiments`;
  const list = useAsync(() => api.get<{ data: ExperimentView[] }>(base), [base]);
  const manage = can(Permission.OPTIMIZATION_MANAGE);
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState('');
  return (
    <>
      <PageHeader title={t('nav.experiments')} subtitle={t('experiments.subtitle')} />
      {notice && <SuccessAlert message={notice} />}
      {error !== null && <ErrorAlert error={error} />}
      {manage && (
        <NewExperiment
          companyId={companyId}
          onDone={() => {
            setError(null);
            setNotice(t('experiments.created'));
            list.reload();
          }}
          onError={setError}
        />
      )}
      <AsyncView state={list.state} onRetry={list.reload}>
        {(d) =>
          d.data.length === 0 ? (
            <EmptyState message={t('experiments.empty')} />
          ) : (
            <ul className="plain-list">
              {d.data.map((e) => (
                <ExperimentCard
                  key={e.id}
                  e={e}
                  base={base}
                  manage={manage}
                  onDone={() => {
                    setNotice(t('experiments.decided'));
                    list.reload();
                  }}
                  onError={setError}
                />
              ))}
            </ul>
          )
        }
      </AsyncView>
    </>
  );
}

function ExperimentCard({
  e,
  base,
  manage,
  onDone,
  onError,
}: {
  e: ExperimentView;
  base: string;
  manage: boolean;
  onDone: () => void;
  onError: (err: unknown) => void;
}) {
  const { t, i18n } = useTranslation();
  const [decision, setDecision] = useState('');
  const n = (v: number | null, d = 2) =>
    v === null ? '—' : new Intl.NumberFormat(i18n.language, { maximumFractionDigits: d }).format(v);
  return (
    <li className="card" aria-label={e.name}>
      <div className="row-actions">
        <strong>{e.name}</strong>
        <Badge tone={e.status === 'running' ? 'info' : 'neutral'}>
          {t(`experiments.status.${e.status}`)}
        </Badge>
        {e.mock && <MockBadge />}
      </div>
      <p>{e.hypothesis}</p>
      <p className="muted small">
        {t(`experiments.metric.${e.metric}`)} · {e.from} → {e.to} ·{' '}
        {t('experiments.method', { alpha: e.analysis.alpha, min: e.analysis.minEvents })}
      </p>
      <div className="table-wrap">
        <table data-testid="experiment-results">
          <thead>
            <tr>
              <th scope="col">{t('experiments.variant')}</th>
              <th scope="col">{t(`experiments.metric.${e.metric}`)}</th>
              <th scope="col">{t('experiments.events')}</th>
              <th scope="col">{t('experiments.lift')}</th>
              <th scope="col">{t('experiments.ci')}</th>
              <th scope="col">{t('experiments.pValue')}</th>
              <th scope="col">{t('experiments.verdictLabel')}</th>
            </tr>
          </thead>
          <tbody>
            {e.analysis.variants.map((v) => (
              <tr key={v.label}>
                <th scope="row">{v.label}</th>
                <td>{n(v.value)}</td>
                <td>{v.events}</td>
                <td>{v.liftPct === null ? '—' : `${n(v.liftPct)}%`}</td>
                <td>{v.ciLowPct === null ? '—' : `${n(v.ciLowPct)}% … ${n(v.ciHighPct)}%`}</td>
                <td>{n(v.pValue, 4)}</td>
                <td>
                  <Badge tone={VERDICT_TONE[v.verdict]}>
                    {t(`experiments.verdict.${v.verdict}`)}
                  </Badge>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {(e.metric === 'cpl' || e.metric === 'cpa') && (
        <p className="muted small">{t('experiments.costNote')}</p>
      )}
      {e.decision && (
        <p>
          <strong>{t('experiments.decision')}:</strong> {e.decision}
        </p>
      )}
      {manage && e.status === 'running' && (
        <form
          className="inline-form"
          onSubmit={(ev) => {
            ev.preventDefault();
            api
              .post(`${base}/${e.id}/decision`, { status: 'completed', decision })
              .then(onDone, onError);
          }}
        >
          <Field label={t('experiments.decision')} htmlFor={`dec-${e.id}`}>
            <input
              id={`dec-${e.id}`}
              maxLength={2000}
              value={decision}
              onChange={(ev) => {
                setDecision(ev.target.value);
              }}
            />
          </Field>
          <button type="submit" className="btn-primary">
            {t('experiments.complete')}
          </button>
          <button
            type="button"
            className="btn-secondary"
            onClick={() => {
              api
                .post(`${base}/${e.id}/decision`, { status: 'stopped', decision })
                .then(onDone, onError);
            }}
          >
            {t('experiments.stop')}
          </button>
        </form>
      )}
    </li>
  );
}

/** Variants are picked from campaigns that already have synced data in the period. */
function NewExperiment({
  companyId,
  onDone,
  onError,
}: {
  companyId: string;
  onDone: () => void;
  onError: (e: unknown) => void;
}) {
  const { t } = useTranslation();
  const [range, setRange] = useState({ from: day(-14), to: day(-1) });
  const campaigns = useAsync(
    () =>
      api.get<AnalyticsOverview>(
        `/companies/${companyId}/analytics/overview?from=${range.from}&to=${range.to}&compare=false`,
      ),
    [companyId, range.from, range.to],
  );
  const [name, setName] = useState('');
  const [hypothesis, setHypothesis] = useState('');
  const [metric, setMetric] = useState<ExperimentMetric>('ctr');
  const [picked, setPicked] = useState<string[]>([]);
  return (
    <Card title={t('experiments.newTitle')}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const variants = picked.map((key, i) => {
            const [connectionId = '', campaignId = ''] = key.split('|');
            return { label: String.fromCharCode(65 + i), connectionId, campaignId };
          });
          api
            .post(`/companies/${companyId}/optimization/experiments`, {
              name,
              hypothesis,
              metric,
              variants,
              from: range.from,
              to: range.to,
            })
            .then(() => {
              setName('');
              setHypothesis('');
              setPicked([]);
              onDone();
            }, onError);
        }}
      >
        <Field label={t('experiments.name')} htmlFor="exp-name">
          <input
            id="exp-name"
            required
            minLength={3}
            maxLength={120}
            value={name}
            onChange={(e) => {
              setName(e.target.value);
            }}
          />
        </Field>
        <Field label={t('experiments.hypothesis')} htmlFor="exp-hyp">
          <textarea
            id="exp-hyp"
            required
            minLength={10}
            maxLength={2000}
            rows={2}
            value={hypothesis}
            onChange={(e) => {
              setHypothesis(e.target.value);
            }}
          />
        </Field>
        <div className="filter-bar">
          <Field label={t('experiments.metricLabel')} htmlFor="exp-metric">
            <select
              id="exp-metric"
              value={metric}
              onChange={(e) => {
                setMetric(e.target.value as ExperimentMetric);
              }}
            >
              {EXPERIMENT_METRICS.map((m) => (
                <option key={m} value={m}>
                  {t(`experiments.metric.${m}`)}
                </option>
              ))}
            </select>
          </Field>
          <Field label={t('integrations.from')} htmlFor="exp-from">
            <input
              id="exp-from"
              type="date"
              value={range.from}
              max={range.to}
              onChange={(e) => {
                setRange({ ...range, from: e.target.value });
              }}
            />
          </Field>
          <Field label={t('integrations.to')} htmlFor="exp-to">
            <input
              id="exp-to"
              type="date"
              value={range.to}
              min={range.from}
              onChange={(e) => {
                setRange({ ...range, to: e.target.value });
              }}
            />
          </Field>
        </div>
        <fieldset>
          <legend>{t('experiments.variantsLegend')}</legend>
          <AsyncView state={campaigns.state} onRetry={campaigns.reload}>
            {(d) =>
              d.campaigns.length < 2 ? (
                <p className="muted">{t('experiments.needCampaigns')}</p>
              ) : (
                <ul className="plain-list">
                  {d.campaigns.map((c) => {
                    const key = `${c.connectionId}|${c.campaignId}`;
                    const i = picked.indexOf(key);
                    return (
                      <li key={key}>
                        <label className="checkbox">
                          <input
                            type="checkbox"
                            checked={i >= 0}
                            disabled={i < 0 && picked.length >= 4}
                            onChange={(e) => {
                              setPicked(
                                e.target.checked
                                  ? [...picked, key]
                                  : picked.filter((k) => k !== key),
                              );
                            }}
                          />{' '}
                          {i >= 0 && <strong>{String.fromCharCode(65 + i)}: </strong>}
                          {c.campaignName}
                        </label>
                      </li>
                    );
                  })}
                </ul>
              )
            }
          </AsyncView>
        </fieldset>
        <button type="submit" className="btn-primary" disabled={picked.length < 2}>
          {t('experiments.create')}
        </button>
      </form>
    </Card>
  );
}
