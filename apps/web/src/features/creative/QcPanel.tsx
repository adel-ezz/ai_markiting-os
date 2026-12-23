import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { QC_MANUAL_ITEMS, type QcCheck, type ResourceRecord } from '@amos/shared';
import { api } from '../../lib/api-client';
import { useAsync } from '../../lib/use-async';
import { AsyncView, Badge, Card, ErrorAlert, Field } from '../../ui';

/** QC checklist: automated results of the latest review and the manual checklist to confirm. */
export function QcPanel({
  companyId,
  creative,
  canReview,
  onReviewed,
}: {
  companyId: string;
  creative: ResourceRecord;
  canReview: boolean;
  onReviewed: () => void;
}) {
  const { t } = useTranslation();
  const url = `/companies/${companyId}/creative/creatives/${creative.id}/qc`;
  const { state, reload } = useAsync(
    () => api.get<{ data: ResourceRecord | null }>(url).then((r) => r.data),
    [url],
  );
  const [manual, setManual] = useState<Record<string, boolean>>(
    Object.fromEntries(QC_MANUAL_ITEMS.map((k) => [k, false])),
  );
  const [notes, setNotes] = useState('');
  const [error, setError] = useState<unknown>(null);
  return (
    <Card title={t('qc.title')}>
      <div data-testid="qc-panel">
        <AsyncView state={state} onRetry={reload}>
          {(review) =>
            review ? (
              <div>
                <p>
                  <Badge tone={review.status === 'passed' ? 'ok' : 'danger'}>
                    {t(`status.${review.status}`)}
                  </Badge>{' '}
                  {Number(review.data['creativeVersion']) === creative.version ? (
                    <span className="muted">{t('qc.current')}</span>
                  ) : (
                    <Badge tone="warn">{t('qc.stale')}</Badge>
                  )}
                </p>
                <ul className="issues">
                  {(review.data['automated'] as QcCheck[]).map((c) => (
                    <li key={c.code}>
                      <Badge tone={c.passed ? 'ok' : c.severity === 'error' ? 'danger' : 'warn'}>
                        {c.passed ? t('qc.pass') : t(`severity.${c.severity}`)}
                      </Badge>{' '}
                      {t(`qc.checks.${c.code}`)}{' '}
                      {c.detail && <span className="muted">({c.detail})</span>}
                    </li>
                  ))}
                </ul>
              </div>
            ) : (
              <p className="muted">{t('qc.none')}</p>
            )
          }
        </AsyncView>
        {canReview && creative.status === 'in_review' && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              setError(null);
              api.post(url, { manual, notes }).then(() => {
                reload();
                onReviewed();
              }, setError);
            }}
          >
            <fieldset>
              <legend>{t('qc.manual')}</legend>
              {QC_MANUAL_ITEMS.map((k) => (
                <label key={k} className="checkbox">
                  <input
                    type="checkbox"
                    checked={manual[k] ?? false}
                    onChange={(e) => {
                      setManual((m) => ({ ...m, [k]: e.target.checked }));
                    }}
                  />{' '}
                  {t(`qc.items.${k}`)}
                </label>
              ))}
            </fieldset>
            <Field label={t('qc.notes')} htmlFor={`qc-notes-${creative.id}`}>
              <input
                id={`qc-notes-${creative.id}`}
                value={notes}
                onChange={(e) => {
                  setNotes(e.target.value);
                }}
              />
            </Field>
            <div className="form-actions">
              <button type="submit">{t('qc.run')}</button>
            </div>
          </form>
        )}
        {error !== null && <ErrorAlert error={error} />}
      </div>
    </Card>
  );
}
