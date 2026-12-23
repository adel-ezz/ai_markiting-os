import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  KPIS,
  OBJECTIVES,
  Permission,
  RULE_ACTIONS,
  type KpiId,
  type PlaybookRuleInput,
  type PlaybookRuleView,
} from '@amos/shared';
import { api } from '../../lib/api-client';
import { useAsync } from '../../lib/use-async';
import {
  AsyncView,
  Badge,
  Card,
  ConfirmButton,
  ErrorAlert,
  Field,
  PageHeader,
  SuccessAlert,
} from '../../ui';

const BLANK: PlaybookRuleInput = {
  name: '',
  kpi: 'cpl',
  mode: 'absolute',
  operator: 'gt',
  threshold: 0,
  minSpend: 50,
  action: 'review',
  rationale: '',
  enabled: true,
};
const toInput = (r: PlaybookRuleView): PlaybookRuleInput => ({
  name: r.name,
  ...(r.objective ? { objective: r.objective } : {}),
  kpi: r.kpi,
  mode: r.mode,
  operator: r.operator,
  threshold: r.threshold,
  minSpend: r.minSpend,
  action: r.action,
  ...(r.actionPercent !== undefined ? { actionPercent: r.actionPercent } : {}),
  rationale: r.rationale,
  enabled: r.enabled,
});

/**
 * The founder's media-buying expertise as explicit, editable rules. Each rule states a condition,
 * an action and the reasoning shown with every recommendation it produces (ADR-0021).
 */
export function PlaybookPage({
  companyId,
  can,
}: {
  companyId: string;
  can: (p: Permission) => boolean;
}) {
  const { t } = useTranslation();
  const base = `/companies/${companyId}/optimization/rules`;
  const list = useAsync(() => api.get<{ data: PlaybookRuleView[] }>(base), [base]);
  const manage = can(Permission.OPTIMIZATION_MANAGE);
  const [editing, setEditing] = useState<PlaybookRuleView | 'new' | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState('');
  const done = (msg: string) => {
    setError(null);
    setNotice(msg);
    setEditing(null);
    list.reload();
  };
  return (
    <>
      <PageHeader title={t('nav.playbook')} subtitle={t('playbook.subtitle')} />
      {notice && <SuccessAlert message={notice} />}
      {error !== null && <ErrorAlert error={error} />}
      <p className="row-actions">
        {manage && (
          <button
            type="button"
            className="btn-primary"
            onClick={() => {
              setEditing('new');
            }}
          >
            {t('playbook.add')}
          </button>
        )}
        <a className="btn-secondary" href={`/api/v1${base}/export`} download="playbook.json">
          {t('playbook.export')}
        </a>
        {manage && (
          <label className="btn-secondary">
            {t('playbook.import')}
            <input
              type="file"
              accept="application/json,.json"
              className="sr-only"
              onChange={(e) => {
                const file = e.target.files?.[0];
                e.target.value = '';
                if (!file) return;
                file
                  .text()
                  .then((txt) => {
                    const parsed = JSON.parse(txt) as { rules?: unknown };
                    return api.post<{ imported: number }>(`${base}/import`, {
                      rules: parsed.rules,
                    });
                  })
                  .then((r) => {
                    done(t('playbook.imported', { count: r.imported }));
                  }, setError);
              }}
            />
          </label>
        )}
      </p>
      {editing !== null && (
        <RuleForm
          initial={editing === 'new' ? BLANK : toInput(editing)}
          onCancel={() => {
            setEditing(null);
          }}
          onSubmit={(rule) => {
            setError(null);
            const req =
              editing === 'new'
                ? api.post(base, rule)
                : api.put(`${base}/${editing.id}`, { version: editing.version, rule });
            req.then(() => {
              done(t('playbook.saved'));
            }, setError);
          }}
        />
      )}
      <AsyncView state={list.state} onRetry={list.reload}>
        {(d) => (
          <ul className="plain-list">
            {d.data.map((r) => (
              <li key={r.id} className="card">
                <div className="row-actions">
                  <strong>{r.name}</strong>
                  <Badge tone={r.enabled ? 'ok' : 'neutral'}>
                    {t(r.enabled ? 'playbook.enabled' : 'playbook.disabled')}
                  </Badge>
                  <Badge>{t(`playbook.source.${r.source}`)}</Badge>
                </div>
                <p data-testid="rule-summary">
                  {t('playbook.summary', {
                    objective: r.objective
                      ? t(`objectives.${r.objective}`)
                      : t('playbook.anyObjective'),
                    kpi: t(`kpis.${r.kpi}`),
                    change: r.mode === 'change_pct' ? t('playbook.changeVsPrevious') : '',
                    op: t(`playbook.op.${r.operator}`),
                    threshold: `${String(r.threshold)}${r.mode === 'change_pct' ? '%' : ''}`,
                    action: t(`optimization.action.${r.action}`),
                    percent: r.actionPercent ? ` (${String(r.actionPercent)}%)` : '',
                    minSpend: r.minSpend,
                  })}
                </p>
                <blockquote className="muted">{r.rationale}</blockquote>
                {manage && (
                  <span className="row-actions">
                    <button
                      type="button"
                      className="btn-secondary"
                      onClick={() => {
                        setEditing(r);
                      }}
                    >
                      {t('common.edit')}
                    </button>
                    <ConfirmButton
                      label={t('common.delete')}
                      confirm={t('playbook.deleteConfirm')}
                      onConfirm={() => {
                        api.del(`${base}/${r.id}`).then(() => {
                          done(t('playbook.deleted'));
                        }, setError);
                      }}
                    />
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
      </AsyncView>
    </>
  );
}

function RuleForm({
  initial,
  onSubmit,
  onCancel,
}: {
  initial: PlaybookRuleInput;
  onSubmit: (r: PlaybookRuleInput) => void;
  onCancel: () => void;
}) {
  const { t } = useTranslation();
  const [r, setR] = useState<PlaybookRuleInput>(initial);
  const budget = r.action === 'increase_budget' || r.action === 'decrease_budget';
  const set = (patch: Partial<PlaybookRuleInput>) => {
    setR({ ...r, ...patch });
  };
  return (
    <Card title={t('playbook.formTitle')}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          const { actionPercent, ...rest } = r;
          onSubmit(budget ? { ...rest, actionPercent: actionPercent ?? 10 } : rest);
        }}
      >
        <Field label={t('playbook.name')} htmlFor="rule-name">
          <input
            id="rule-name"
            required
            minLength={3}
            maxLength={120}
            value={r.name}
            onChange={(e) => {
              set({ name: e.target.value });
            }}
          />
        </Field>
        <div className="filter-bar">
          <Field label={t('playbook.objective')} htmlFor="rule-objective">
            <select
              id="rule-objective"
              value={r.objective ?? ''}
              onChange={(e) => {
                const next = { ...r };
                delete next.objective;
                if (e.target.value) next.objective = e.target.value as (typeof OBJECTIVES)[number];
                setR(next);
              }}
            >
              <option value="">{t('playbook.anyObjective')}</option>
              {OBJECTIVES.map((o) => (
                <option key={o} value={o}>
                  {t(`objectives.${o}`)}
                </option>
              ))}
            </select>
          </Field>
          <Field label={t('playbook.kpi')} htmlFor="rule-kpi">
            <select
              id="rule-kpi"
              value={r.kpi}
              onChange={(e) => {
                set({ kpi: e.target.value as KpiId });
              }}
            >
              {(Object.keys(KPIS) as KpiId[]).map((k) => (
                <option key={k} value={k}>
                  {t(`kpis.${k}`)}
                </option>
              ))}
            </select>
          </Field>
          <Field label={t('playbook.mode')} htmlFor="rule-mode">
            <select
              id="rule-mode"
              value={r.mode}
              onChange={(e) => {
                set({ mode: e.target.value as 'absolute' | 'change_pct' });
              }}
            >
              <option value="absolute">{t('playbook.modes.absolute')}</option>
              <option value="change_pct">{t('playbook.modes.change_pct')}</option>
            </select>
          </Field>
          <Field label={t('playbook.operator')} htmlFor="rule-op">
            <select
              id="rule-op"
              value={r.operator}
              onChange={(e) => {
                set({ operator: e.target.value as 'gt' | 'lt' });
              }}
            >
              <option value="gt">{t('playbook.op.gt')}</option>
              <option value="lt">{t('playbook.op.lt')}</option>
            </select>
          </Field>
          <Field label={t('playbook.threshold')} htmlFor="rule-threshold">
            <input
              id="rule-threshold"
              type="number"
              step="any"
              required
              value={r.threshold}
              onChange={(e) => {
                set({ threshold: Number(e.target.value) });
              }}
            />
          </Field>
          <Field label={t('playbook.minSpend')} htmlFor="rule-minspend">
            <input
              id="rule-minspend"
              type="number"
              min={0}
              step="any"
              value={r.minSpend}
              onChange={(e) => {
                set({ minSpend: Number(e.target.value) });
              }}
            />
          </Field>
          <Field label={t('playbook.action')} htmlFor="rule-action">
            <select
              id="rule-action"
              value={r.action}
              onChange={(e) => {
                set({ action: e.target.value as PlaybookRuleInput['action'] });
              }}
            >
              {RULE_ACTIONS.map((a) => (
                <option key={a} value={a}>
                  {t(`optimization.action.${a}`)}
                </option>
              ))}
            </select>
          </Field>
          {budget && (
            <Field label={t('playbook.percent')} htmlFor="rule-percent">
              <input
                id="rule-percent"
                type="number"
                min={5}
                max={50}
                required
                value={r.actionPercent ?? 10}
                onChange={(e) => {
                  set({ actionPercent: Number(e.target.value) });
                }}
              />
            </Field>
          )}
        </div>
        <Field
          label={t('playbook.rationale')}
          htmlFor="rule-rationale"
          hint={t('playbook.rationaleHint')}
        >
          <textarea
            id="rule-rationale"
            required
            minLength={10}
            maxLength={2000}
            rows={3}
            value={r.rationale}
            onChange={(e) => {
              set({ rationale: e.target.value });
            }}
          />
        </Field>
        <label className="checkbox">
          <input
            type="checkbox"
            checked={r.enabled}
            onChange={(e) => {
              set({ enabled: e.target.checked });
            }}
          />{' '}
          {t('playbook.enabled')}
        </label>
        <p className="row-actions">
          <button type="submit" className="btn-primary">
            {t('common.save')}
          </button>
          <button type="button" className="btn-secondary" onClick={onCancel}>
            {t('common.cancel')}
          </button>
        </p>
      </form>
    </Card>
  );
}
