import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../../lib/api-client';
import { useAsync } from '../../lib/use-async';
import { AsyncView, Badge, EmptyState, ErrorAlert, PageHeader, formatDate } from '../../ui';

interface Approval {
  id: string;
  actionType: string;
  payload: Record<string, unknown>;
  reason: string;
  status: string;
  createdAt: string;
  expiresAt: string;
}

export function ApprovalsPage({ companyId, canDecide }: { companyId: string; canDecide: boolean }) {
  const { t, i18n } = useTranslation();
  const [filter, setFilter] = useState('pending');
  const base = `/companies/${companyId}/approvals`;
  const { state, reload } = useAsync(
    () =>
      api
        .get<{ data: Approval[] }>(`${base}${filter ? `?status=${filter}` : ''}`)
        .then((r) => r.data),
    [companyId, filter],
  );
  const [error, setError] = useState<unknown>(null);
  const decide = (id: string, decision: 'approve' | 'reject') => {
    setError(null);
    api.post(`${base}/${id}/decision`, { decision }).then(reload, (e: unknown) => {
      setError(e);
      reload();
    });
  };
  return (
    <div>
      <PageHeader
        title={t('approvals.title')}
        subtitle={t('approvals.subtitle')}
        actions={
          <select
            aria-label={t('common.status')}
            value={filter}
            onChange={(e) => {
              setFilter(e.target.value);
            }}
          >
            {['pending', 'executed', 'rejected', 'failed', 'expired', ''].map((s) => (
              <option key={s} value={s}>
                {s ? t(`status.${s}`) : t('common.all')}
              </option>
            ))}
          </select>
        }
      />
      {error !== null && <ErrorAlert error={error} />}
      <AsyncView state={state} onRetry={reload}>
        {(rows) =>
          rows.length === 0 ? (
            <EmptyState message={t('approvals.empty')} />
          ) : (
            <ul className="cards">
              {rows.map((a) => (
                <li key={a.id} className="card">
                  <div className="card-head">
                    <h3>
                      {t(`approvals.actions.${a.actionType}`, { defaultValue: a.actionType })}
                    </h3>
                    <Badge
                      tone={
                        a.status === 'pending' ? 'warn' : a.status === 'executed' ? 'ok' : 'neutral'
                      }
                    >
                      {t(`status.${a.status}`, { defaultValue: a.status })}
                    </Badge>
                  </div>
                  <p className="muted">
                    {a.reason} · {formatDate(a.createdAt, i18n.language)}
                  </p>
                  <pre className="payload" dir="ltr">
                    {JSON.stringify(a.payload, null, 2)}
                  </pre>
                  {a.status === 'pending' && canDecide && (
                    <div className="row-actions">
                      <button
                        type="button"
                        onClick={() => {
                          decide(a.id, 'approve');
                        }}
                      >
                        {t('approvals.approve')}
                      </button>
                      <button
                        type="button"
                        className="btn-danger"
                        onClick={() => {
                          decide(a.id, 'reject');
                        }}
                      >
                        {t('approvals.reject')}
                      </button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          )
        }
      </AsyncView>
    </div>
  );
}
