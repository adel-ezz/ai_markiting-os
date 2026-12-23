import { useState, type SubmitEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { RETENTION_BOUNDS, type RetentionView } from '@amos/shared';
import { api } from '../../lib/api-client';
import { useAsync } from '../../lib/use-async';
import { AsyncView, Card, ErrorAlert, Field, PageHeader, SuccessAlert, formatDate } from '../../ui';

type Key = 'auditDays' | 'aiUsageDays' | 'conversationDays' | 'notificationDays';
const KEYS: Key[] = ['auditDays', 'aiUsageDays', 'conversationDays', 'notificationDays'];
const day = (offset: number) =>
  new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);

/** Company governance (PP-06, PP-07): retention windows and audit export. */
export function GovernancePage({ companyId, canEdit }: { companyId: string; canEdit: boolean }) {
  const { t, i18n } = useTranslation();
  const base = `/companies/${companyId}`;
  const { state, reload } = useAsync(() => api.get<RetentionView>(`${base}/retention`), [base]);
  const [from, setFrom] = useState(day(-30));
  const [to, setTo] = useState(day(0));
  return (
    <div>
      <PageHeader title={t('nav.governance')} subtitle={t('governance.subtitle')} />
      <Card title={t('governance.auditTitle')}>
        <div className="filter-bar">
          <Field label={t('integrations.from')} htmlFor="gov-from">
            <input
              id="gov-from"
              type="date"
              value={from}
              onChange={(e) => {
                setFrom(e.target.value);
              }}
            />
          </Field>
          <Field label={t('integrations.to')} htmlFor="gov-to">
            <input
              id="gov-to"
              type="date"
              value={to}
              onChange={(e) => {
                setTo(e.target.value);
              }}
            />
          </Field>
          <a
            className="btn-secondary"
            href={`/api/v1${base}/audit-events/export.csv?from=${from}&to=${to}`}
            download
          >
            {t('governance.exportAudit')}
          </a>
        </div>
      </Card>
      <AsyncView state={state} onRetry={reload}>
        {(r) => (
          <RetentionForm
            key={r.version}
            base={base}
            view={r}
            canEdit={canEdit}
            onSaved={reload}
            lastPurge={
              r.lastPurgeAt ? formatDate(r.lastPurgeAt, i18n.language) : t('governance.never')
            }
          />
        )}
      </AsyncView>
    </div>
  );
}

function RetentionForm({
  base,
  view,
  canEdit,
  onSaved,
  lastPurge,
}: {
  base: string;
  view: RetentionView;
  canEdit: boolean;
  onSaved: () => void;
  lastPurge: string;
}) {
  const { t } = useTranslation();
  const [values, setValues] = useState<Record<Key, number>>({
    auditDays: view.auditDays,
    aiUsageDays: view.aiUsageDays,
    conversationDays: view.conversationDays,
    notificationDays: view.notificationDays,
  });
  const [knowledge, setKnowledge] = useState<string>(view.knowledgeDays?.toString() ?? '');
  const [error, setError] = useState<unknown>(null);
  const [saved, setSaved] = useState(false);
  const submit = (e: SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    setError(null);
    setSaved(false);
    api
      .put(`${base}/retention`, {
        ...values,
        knowledgeDays: knowledge === '' ? null : Number(knowledge),
        version: view.version,
      })
      .then(() => {
        setSaved(true);
        onSaved();
      }, setError);
  };
  return (
    <Card title={t('governance.retentionTitle')}>
      <p className="muted">{t('governance.retentionHint', { lastPurge })}</p>
      <form className="form inline-3" onSubmit={submit}>
        {KEYS.map((k) => (
          <Field
            key={k}
            label={t(`governance.${k}`)}
            htmlFor={`ret-${k}`}
            hint={t('governance.range', {
              min: RETENTION_BOUNDS[k].min,
              max: RETENTION_BOUNDS[k].max,
            })}
          >
            <input
              id={`ret-${k}`}
              type="number"
              min={RETENTION_BOUNDS[k].min}
              max={RETENTION_BOUNDS[k].max}
              disabled={!canEdit}
              value={values[k]}
              onChange={(e) => {
                setValues((v) => ({ ...v, [k]: Number(e.target.value) }));
              }}
            />
          </Field>
        ))}
        <Field
          label={t('governance.knowledgeDays')}
          htmlFor="ret-knowledge"
          hint={t('governance.knowledgeHint')}
        >
          <input
            id="ret-knowledge"
            type="number"
            min={RETENTION_BOUNDS.knowledgeDays.min}
            max={RETENTION_BOUNDS.knowledgeDays.max}
            disabled={!canEdit}
            value={knowledge}
            onChange={(e) => {
              setKnowledge(e.target.value);
            }}
          />
        </Field>
        {canEdit && (
          <div className="form-actions">
            <button type="submit">{t('common.save')}</button>
          </div>
        )}
      </form>
      {error !== null && <ErrorAlert error={error} />}
      {saved && <SuccessAlert message={t('governance.saved')} />}
    </Card>
  );
}
