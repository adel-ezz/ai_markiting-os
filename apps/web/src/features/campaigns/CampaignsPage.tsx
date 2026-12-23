import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  OBJECTIVES,
  Permission,
  type AdConnectionView,
  type CampaignStatus,
  type CampaignView,
  type Objective,
  type ResourceRecord,
  type SpendControlsView,
} from '@amos/shared';
import { api } from '../../lib/api-client';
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
import { resourcesApi } from '../resources/resources-api';

const TONE: Record<CampaignStatus, 'neutral' | 'ok' | 'warn' | 'danger' | 'info'> = {
  draft: 'neutral',
  pending_approval: 'warn',
  scheduled: 'info',
  active: 'ok',
  paused: 'warn',
  completed: 'neutral',
  archived: 'neutral',
};

interface Props {
  companyId: string;
  can: (p: Permission) => boolean;
}

export function CampaignsPage({ companyId, can }: Props) {
  const { t } = useTranslation();
  const base = `/companies/${companyId}`;
  const list = useAsync(() => api.get<{ data: CampaignView[] }>(`${base}/campaigns`), [base]);
  const controls = useAsync(() => api.get<SpendControlsView>(`${base}/spend-controls`), [base]);
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState('');
  const manage = can(Permission.CAMPAIGNS_MANAGE);

  const act = (p: Promise<unknown>, message: string) => {
    setError(null);
    setNotice('');
    p.then(() => {
      setNotice(message);
      list.reload();
      controls.reload();
    }, setError);
  };

  return (
    <>
      <PageHeader title={t('nav.campaigns')} subtitle={t('campaigns.subtitle')} />
      {controls.state.status === 'ready' && (
        <EmergencyBar
          base={base}
          controls={controls.state.data}
          can={can}
          onChange={() => {
            controls.reload();
            list.reload();
          }}
        />
      )}
      {notice && <SuccessAlert message={notice} />}
      {error !== null && <ErrorAlert error={error} />}
      {manage && (
        <CampaignForm
          base={base}
          companyId={companyId}
          onCreated={() => {
            setNotice(t('campaigns.created'));
            list.reload();
          }}
        />
      )}
      <Card title={t('campaigns.listTitle')}>
        <AsyncView state={list.state} onRetry={list.reload}>
          {(d) =>
            d.data.length === 0 ? (
              <EmptyState message={t('campaigns.empty')} />
            ) : (
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th scope="col">{t('common.name')}</th>
                      <th scope="col">{t('integrations.col.platform')}</th>
                      <th scope="col">{t('campaigns.budget')}</th>
                      <th scope="col">{t('campaigns.schedule')}</th>
                      <th scope="col">{t('common.status')}</th>
                      {manage && <th scope="col">{t('common.actions')}</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {d.data.map((c) => (
                      <CampaignRow
                        key={c.id}
                        c={c}
                        manage={manage}
                        onAction={(path, message, body) => {
                          act(api.post(`${base}/campaigns/${c.id}/${path}`, body), message);
                        }}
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

function CampaignRow({
  c,
  manage,
  onAction,
}: {
  c: CampaignView;
  manage: boolean;
  onAction: (path: string, message: string, body?: unknown) => void;
}) {
  const { t, i18n } = useTranslation();
  const money = (m: number) => formatMoney(m, i18n.language, c.currency);
  return (
    <tr>
      <td>
        <strong>{c.name}</strong>
        <div className="muted">{t(`objectives.${c.objective}`)}</div>
        {c.lastError && <div className="text-danger">{c.lastError}</div>}
      </td>
      <td>
        {t(`integrations.platform.${c.platform}`)} {c.mode === 'mock' && <MockBadge />}
      </td>
      <td>
        {t('campaigns.perDay', { amount: money(c.dailyBudgetMicros) })}
        <div className="muted">{t('campaigns.total', { amount: money(c.totalBudgetMicros) })}</div>
      </td>
      <td>
        {c.startAt ? formatDate(c.startAt, i18n.language) : t('campaigns.onApproval')}
        {c.endAt && <div className="muted">→ {formatDate(c.endAt, i18n.language)}</div>}
      </td>
      <td>
        <Badge tone={TONE[c.status]}>{t(`campaigns.status.${c.status}`)}</Badge>
      </td>
      {manage && (
        <td>
          <span className="row-actions">
            {(c.status === 'draft' || c.status === 'paused') && (
              <button
                type="button"
                className="btn-primary"
                onClick={() => {
                  onAction('submit', t('campaigns.submitted'), { version: c.version });
                }}
              >
                {c.status === 'paused' ? t('campaigns.requestResume') : t('campaigns.submit')}
              </button>
            )}
            {c.status === 'pending_approval' && (
              <button
                type="button"
                className="btn-secondary"
                onClick={() => {
                  onAction('withdraw', t('campaigns.withdrawn'));
                }}
              >
                {t('campaigns.withdraw')}
              </button>
            )}
            {(c.status === 'active' || c.status === 'scheduled') && (
              <button
                type="button"
                className="btn-secondary"
                onClick={() => {
                  onAction('pause', t('campaigns.pausedMsg'));
                }}
              >
                {t('campaigns.pause')}
              </button>
            )}
            {(c.status === 'active' || c.status === 'paused' || c.status === 'scheduled') && (
              <ConfirmButton
                label={t('campaigns.end')}
                confirm={t('campaigns.endConfirm')}
                onConfirm={() => {
                  onAction('end', t('campaigns.ended'));
                }}
              />
            )}
            {(c.status === 'draft' || c.status === 'completed') && (
              <button
                type="button"
                className="btn-link"
                onClick={() => {
                  onAction('archive', t('campaigns.archived'));
                }}
              >
                {t('campaigns.archive')}
              </button>
            )}
          </span>
        </td>
      )}
    </tr>
  );
}

function EmergencyBar({
  base,
  controls,
  can,
  onChange,
}: {
  base: string;
  controls: SpendControlsView;
  can: (p: Permission) => boolean;
  onChange: () => void;
}) {
  const { t, i18n } = useTranslation();
  const [reason, setReason] = useState('');
  const [error, setError] = useState<unknown>(null);
  const money = (m: number) => formatMoney(m, i18n.language, controls.currency);
  return (
    <Card>
      {controls.emergencyStop ? (
        <div role="alert" className="alert alert-error">
          <strong>{t('campaigns.stopActive')}</strong> {controls.emergencyReason}
        </div>
      ) : !controls.configured ? (
        <div role="status" className="alert alert-error">
          {t('campaigns.notConfigured')}
        </div>
      ) : (
        <p className="muted">
          {t('campaigns.committed', {
            committed: money(controls.committedMicros),
            limit: money(controls.committedBudgetLimitMicros),
            daily: money(controls.maxDailyBudgetMicros),
          })}
        </p>
      )}
      {error !== null && <ErrorAlert error={error} />}
      {!controls.emergencyStop && can(Permission.EMERGENCY_STOP) && (
        <form
          className="inline-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (!window.confirm(t('campaigns.stopConfirm'))) return;
            setError(null);
            api.post(`${base}/spend-controls/emergency-stop`, { reason }).then(() => {
              setReason('');
              onChange();
            }, setError);
          }}
        >
          <Field label={t('campaigns.stopReason')} htmlFor="stop-reason">
            <input
              id="stop-reason"
              required
              minLength={3}
              maxLength={500}
              value={reason}
              onChange={(e) => {
                setReason(e.target.value);
              }}
            />
          </Field>
          <button type="submit" className="btn-danger">
            {t('campaigns.emergencyStop')}
          </button>
        </form>
      )}
      {controls.emergencyStop && can(Permission.SPEND_APPROVE) && (
        <ConfirmButton
          className="btn-secondary"
          label={t('campaigns.clearStop')}
          confirm={t('campaigns.clearConfirm')}
          onConfirm={() => {
            setError(null);
            api.post(`${base}/spend-controls/emergency-stop/clear`).then(onChange, setError);
          }}
        />
      )}
    </Card>
  );
}

const toIso = (local: string) => (local ? new Date(local).toISOString() : null);

function CampaignForm({
  base,
  companyId,
  onCreated,
}: {
  base: string;
  companyId: string;
  onCreated: () => void;
}) {
  const { t } = useTranslation();
  const connections = useAsync(
    () => api.get<{ data: AdConnectionView[] }>(`${base}/integrations/connections`),
    [base],
  );
  const creatives = useAsync(
    () =>
      resourcesApi(companyId, 'creative')
        .list('approved')
        .then((r) => r.data),
    [companyId],
  );
  const [name, setName] = useState('');
  const [objective, setObjective] = useState<Objective>('lead_generation');
  const [connectionId, setConnection] = useState('');
  const [picked, setPicked] = useState<string[]>([]);
  const [daily, setDaily] = useState(50);
  const [total, setTotal] = useState(500);
  const [startAt, setStart] = useState('');
  const [endAt, setEnd] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const active =
    connections.state.status === 'ready'
      ? connections.state.data.data.filter((c) => c.status === 'active')
      : [];
  const conn = connectionId || active[0]?.id || '';
  const approved: ResourceRecord[] = creatives.state.status === 'ready' ? creatives.state.data : [];

  return (
    <Card title={t('campaigns.newTitle')}>
      <p className="muted">{t('campaigns.newHint')}</p>
      {error !== null && <ErrorAlert error={error} />}
      {connections.state.status === 'ready' && active.length === 0 ? (
        <EmptyState message={t('campaigns.needConnection')} />
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            setBusy(true);
            setError(null);
            api
              .post(`${base}/campaigns`, {
                name,
                objective,
                connectionId: conn,
                creativeIds: picked,
                dailyBudget: daily,
                totalBudget: total,
                startAt: toIso(startAt),
                endAt: toIso(endAt),
              })
              .then(() => {
                setName('');
                setPicked([]);
                onCreated();
              }, setError)
              .finally(() => {
                setBusy(false);
              });
          }}
        >
          <div className="grid-3">
            <Field label={t('common.name')} htmlFor="cmp-name">
              <input
                id="cmp-name"
                required
                minLength={2}
                maxLength={200}
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                }}
              />
            </Field>
            <Field label={t('campaigns.objective')} htmlFor="cmp-objective">
              <select
                id="cmp-objective"
                value={objective}
                onChange={(e) => {
                  setObjective(e.target.value as Objective);
                }}
              >
                {OBJECTIVES.map((o) => (
                  <option key={o} value={o}>
                    {t(`objectives.${o}`)}
                  </option>
                ))}
              </select>
            </Field>
            <Field label={t('campaigns.account')} htmlFor="cmp-conn">
              <select
                id="cmp-conn"
                value={conn}
                onChange={(e) => {
                  setConnection(e.target.value);
                }}
              >
                {active.map((c) => (
                  <option key={c.id} value={c.id}>
                    {t(`integrations.platform.${c.platform}`)} · {c.accountName}
                    {c.mode === 'mock' ? ` (${t('common.mock')})` : ''}
                  </option>
                ))}
              </select>
            </Field>
            <Field label={t('campaigns.dailyBudget')} htmlFor="cmp-daily">
              <input
                id="cmp-daily"
                type="number"
                min={1}
                step="0.01"
                required
                value={daily}
                onChange={(e) => {
                  setDaily(Number(e.target.value));
                }}
              />
            </Field>
            <Field label={t('campaigns.totalBudget')} htmlFor="cmp-total">
              <input
                id="cmp-total"
                type="number"
                min={1}
                step="0.01"
                required
                value={total}
                onChange={(e) => {
                  setTotal(Number(e.target.value));
                }}
              />
            </Field>
            <span />
            <Field label={t('campaigns.startAt')} htmlFor="cmp-start">
              <input
                id="cmp-start"
                type="datetime-local"
                value={startAt}
                onChange={(e) => {
                  setStart(e.target.value);
                }}
              />
            </Field>
            <Field label={t('campaigns.endAt')} htmlFor="cmp-end">
              <input
                id="cmp-end"
                type="datetime-local"
                value={endAt}
                onChange={(e) => {
                  setEnd(e.target.value);
                }}
              />
            </Field>
          </div>
          <fieldset className="fieldset">
            <legend>{t('campaigns.creatives')}</legend>
            {approved.length === 0 ? (
              <p className="muted">{t('campaigns.noApprovedCreatives')}</p>
            ) : (
              approved.map((cr) => (
                <label key={cr.id} className="checkbox">
                  <input
                    type="checkbox"
                    checked={picked.includes(cr.id)}
                    onChange={(e) => {
                      setPicked((p) =>
                        e.target.checked ? [...p, cr.id] : p.filter((x) => x !== cr.id),
                      );
                    }}
                  />{' '}
                  {cr.name}
                </label>
              ))
            )}
          </fieldset>
          <button type="submit" className="btn-primary" disabled={busy || picked.length === 0}>
            {t('campaigns.createDraft')}
          </button>
        </form>
      )}
    </Card>
  );
}
