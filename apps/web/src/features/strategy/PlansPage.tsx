import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  CHANNELS,
  describeObjective,
  OBJECTIVES,
  type Channel,
  type Objective,
  type Permission,
  type ResourceRecord,
} from '@amos/shared';
import { api } from '../../lib/api-client';
import { Badge, Card, ErrorAlert, Field } from '../../ui';
import { ResourceListPage } from '../resources/ResourceListPage';
import { StatusActions } from '../resources/StatusActions';

const today = () => new Date().toISOString().slice(0, 10);
const plusDays = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

/** Live preview of the KPI profile: what will and will not be used to judge the objective. */
export function ObjectiveKpis({ objective }: { objective: Objective }) {
  const { t } = useTranslation();
  const d = describeObjective(objective);
  return (
    <div data-testid="objective-kpis" className="kpi-profile">
      <p>
        <strong>{t('plans.primaryKpis')}:</strong>{' '}
        {d.primary.map((k) => (
          <Badge key={k.id} tone="ok">
            {t(`kpis.${k.id}`)}
          </Badge>
        ))}
      </p>
      <p>
        <strong>{t('plans.secondaryKpis')}:</strong>{' '}
        {d.secondary.map((k) => (
          <Badge key={k.id}>{t(`kpis.${k.id}`)}</Badge>
        ))}
      </p>
      <p>
        <strong>{t('plans.misleadingKpis')}:</strong>{' '}
        {d.misleading.map((k) => (
          <Badge key={k.id} tone="warn">
            {t(`kpis.${k.id}`)}
          </Badge>
        ))}
      </p>
    </div>
  );
}

function PlanGenerator({ companyId, onCreated }: { companyId: string; onCreated: () => void }) {
  const { t } = useTranslation();
  const [name, setName] = useState('');
  const [objective, setObjective] = useState<Objective>('awareness');
  const [budget, setBudget] = useState('1000');
  const [currency, setCurrency] = useState('USD');
  const [startDate, setStart] = useState(plusDays(7));
  const [endDate, setEnd] = useState(plusDays(37));
  const [channels, setChannels] = useState<Channel[]>([]);
  const [targets, setTargets] = useState<Record<string, string>>({});
  const [rationale, setRationale] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const profile = describeObjective(objective);
  return (
    <Card title={t('plans.generateTitle')}>
      <p className="muted">{t('plans.generateHint')}</p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          setBusy(true);
          setError(null);
          const numericTargets = Object.fromEntries(
            Object.entries(targets)
              .filter(([, v]) => v.trim() !== '')
              .map(([k, v]) => [k, Number(v)]),
          );
          api
            .post<ResourceRecord>(`/companies/${companyId}/strategy/plans/generate`, {
              name,
              objective,
              budget: Number(budget),
              currency,
              startDate,
              endDate,
              channels,
              targets: numericTargets,
              withRationale: rationale,
            })
            .then(() => {
              setName('');
              onCreated();
            }, setError)
            .finally(() => {
              setBusy(false);
            });
        }}
      >
        <div className="grid-2">
          <Field label={t('common.name')} htmlFor="plan-name">
            <input
              id="plan-name"
              required
              minLength={2}
              value={name}
              onChange={(e) => {
                setName(e.target.value);
              }}
            />
          </Field>
          <Field label={t('plans.objective')} htmlFor="plan-objective">
            <select
              id="plan-objective"
              value={objective}
              onChange={(e) => {
                setObjective(e.target.value as Objective);
                setTargets({});
              }}
            >
              {OBJECTIVES.map((o) => (
                <option key={o} value={o}>
                  {t(`objectives.${o}`)}
                </option>
              ))}
            </select>
          </Field>
          <Field label={t('plans.budget')} htmlFor="plan-budget">
            <input
              id="plan-budget"
              type="number"
              min={0}
              step="0.01"
              required
              value={budget}
              onChange={(e) => {
                setBudget(e.target.value);
              }}
            />
          </Field>
          <Field label={t('fields.product.currency')} htmlFor="plan-currency">
            <input
              id="plan-currency"
              pattern="[A-Z]{3}"
              maxLength={3}
              dir="ltr"
              value={currency}
              onChange={(e) => {
                setCurrency(e.target.value.toUpperCase());
              }}
            />
          </Field>
          <Field label={t('plans.startDate')} htmlFor="plan-start">
            <input
              id="plan-start"
              type="date"
              min={today()}
              required
              value={startDate}
              onChange={(e) => {
                setStart(e.target.value);
              }}
            />
          </Field>
          <Field label={t('plans.endDate')} htmlFor="plan-end">
            <input
              id="plan-end"
              type="date"
              min={startDate}
              required
              value={endDate}
              onChange={(e) => {
                setEnd(e.target.value);
              }}
            />
          </Field>
        </div>
        <ObjectiveKpis objective={objective} />
        <fieldset>
          <legend>{t('plans.channels')}</legend>
          <p className="muted">{t('plans.channelsHint')}</p>
          {CHANNELS.map((c) => (
            <label key={c} className="checkbox">
              <input
                type="checkbox"
                checked={channels.includes(c)}
                onChange={(e) => {
                  setChannels((p) => (e.target.checked ? [...p, c] : p.filter((x) => x !== c)));
                }}
              />{' '}
              {t(`channels.${c}`)}
            </label>
          ))}
        </fieldset>
        <fieldset>
          <legend>{t('plans.targets')}</legend>
          <div className="grid-3">
            {profile.primary.map((k) => (
              <Field key={k.id} label={t(`kpis.${k.id}`)} htmlFor={`target-${k.id}`}>
                <input
                  id={`target-${k.id}`}
                  type="number"
                  min={0}
                  step="any"
                  value={targets[k.id] ?? ''}
                  onChange={(e) => {
                    setTargets((p) => ({ ...p, [k.id]: e.target.value }));
                  }}
                />
              </Field>
            ))}
          </div>
        </fieldset>
        <label className="checkbox">
          <input
            type="checkbox"
            checked={rationale}
            onChange={(e) => {
              setRationale(e.target.checked);
            }}
          />{' '}
          {t('plans.withRationale')}
        </label>
        <div className="form-actions">
          <button type="submit" disabled={busy || name.trim().length < 2}>
            {busy ? t('research.generating') : t('plans.generate')}
          </button>
        </div>
      </form>
      {error !== null && <ErrorAlert error={error} />}
    </Card>
  );
}

interface PlanData {
  objective: Objective;
  budget: number;
  currency: string;
  startDate: string;
  endDate: string;
  kpis: { id: string; tier: string; target: number | null }[];
  budgetSplit: { channel: string; share: number; amount: number }[];
  timeline: { phase: string; start: string; end: string }[];
  rationale: string;
}

export function PlanView({ plan, onClose }: { plan: ResourceRecord; onClose: () => void }) {
  const { t, i18n } = useTranslation();
  const d = plan.data as unknown as PlanData;
  const money = (n: number) =>
    new Intl.NumberFormat(i18n.language, { style: 'currency', currency: d.currency }).format(n);
  return (
    <Card
      title={plan.name}
      actions={
        <button type="button" className="btn-secondary" onClick={onClose}>
          {t('common.close')}
        </button>
      }
    >
      <div data-testid="plan-view">
        <p>
          <Badge tone="info">{t(`objectives.${d.objective}`)}</Badge> {money(d.budget)} ·{' '}
          <span dir="ltr">
            {d.startDate} → {d.endDate}
          </span>
        </p>
        <h4>{t('plans.kpis')}</h4>
        <div className="table-wrap">
          <table className="table">
            <thead>
              <tr>
                <th scope="col">{t('plans.kpi')}</th>
                <th scope="col">{t('plans.tier')}</th>
                <th scope="col">{t('plans.target')}</th>
              </tr>
            </thead>
            <tbody>
              {d.kpis.map((k) => (
                <tr key={k.id}>
                  <td>{t(`kpis.${k.id}`)}</td>
                  <td>{t(`plans.tiers.${k.tier}`)}</td>
                  <td>{k.target ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <h4>{t('plans.budgetSplit')}</h4>
        <ul className="bars">
          {d.budgetSplit.map((b) => (
            <li key={b.channel}>
              <span>{t(`channels.${b.channel}`)}</span>
              <span className="bar" aria-hidden="true">
                <span style={{ inlineSize: `${String(Math.round(b.share * 100))}%` }} />
              </span>
              <span>
                {money(b.amount)} ({Math.round(b.share * 100)}%)
              </span>
            </li>
          ))}
        </ul>
        <h4>{t('plans.timeline')}</h4>
        <ol>
          {d.timeline.map((p) => (
            <li key={p.phase}>
              {t(`plans.phases.${p.phase}`)}:{' '}
              <span dir="ltr">
                {p.start} → {p.end}
              </span>
            </li>
          ))}
        </ol>
        {d.rationale && (
          <>
            <h4>{t('plans.rationale')}</h4>
            <p className="prewrap">{d.rationale}</p>
          </>
        )}
      </div>
    </Card>
  );
}

export function PlansPage({
  companyId,
  canWrite,
  can,
}: {
  companyId: string;
  canWrite: boolean;
  can: (p: Permission) => boolean;
}) {
  const { t } = useTranslation();
  const [tick, setTick] = useState(0);
  const [viewing, setViewing] = useState<ResourceRecord | null>(null);
  const reload = () => {
    setTick((n) => n + 1);
  };
  return (
    <div>
      {canWrite && <PlanGenerator companyId={companyId} onCreated={reload} />}
      {viewing && (
        <PlanView
          plan={viewing}
          onClose={() => {
            setViewing(null);
          }}
        />
      )}
      <ResourceListPage
        companyId={companyId}
        kind="campaign_plan"
        canWrite={canWrite}
        allowCreate={false}
        allowEdit={false}
        refreshKey={tick}
        summary={(r) => t(`objectives.${String(r.data['objective'])}`)}
        extraActions={(r, listReload) => (
          <>
            <button
              type="button"
              className="btn-secondary"
              onClick={() => {
                setViewing(r);
              }}
            >
              {t('common.view')}
            </button>
            <StatusActions
              companyId={companyId}
              record={r}
              can={can}
              canWrite={canWrite}
              onChanged={listReload}
            />
          </>
        )}
      />
    </div>
  );
}
