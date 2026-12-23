import { useState, type SubmitEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { ADVISOR_MODES, type AdvisorMode, type AdvisorResponse } from '@amos/shared';
import { api } from '../../lib/api-client';
import { Badge, Card, ErrorAlert, Field, MockBadge, PageHeader } from '../../ui';

/** AI advisor: grounded strategy / content / ads advice. Text only; nothing is executed. */
export function AdvisorPage({ companyId }: { companyId: string }) {
  const { t } = useTranslation();
  const [mode, setMode] = useState<AdvisorMode>('ads');
  const [question, setQuestion] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [answer, setAnswer] = useState<AdvisorResponse | null>(null);

  const submit = async (e: SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      setAnswer(
        await api.post<AdvisorResponse>(`/companies/${companyId}/optimization/advisor`, {
          mode,
          question,
        }),
      );
    } catch (err) {
      setError(err);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <PageHeader title={t('nav.advisor')} subtitle={t('advisor.subtitle')} />
      <Card>
        <form onSubmit={(e) => void submit(e)} aria-label={t('advisor.form')}>
          <Field label={t('advisor.mode')} htmlFor="advisor-mode">
            <select
              id="advisor-mode"
              value={mode}
              onChange={(e) => {
                setMode(e.target.value as AdvisorMode);
              }}
            >
              {ADVISOR_MODES.map((m) => (
                <option key={m} value={m}>
                  {t(`advisor.modes.${m}`)}
                </option>
              ))}
            </select>
          </Field>
          <Field label={t('advisor.question')} htmlFor="advisor-question" hint={t('advisor.hint')}>
            <textarea
              id="advisor-question"
              rows={4}
              required
              minLength={3}
              maxLength={2000}
              value={question}
              onChange={(e) => {
                setQuestion(e.target.value);
              }}
            />
          </Field>
          <button type="submit" className="btn btn-primary" disabled={busy}>
            {busy ? t('advisor.thinking') : t('advisor.ask')}
          </button>
        </form>
      </Card>
      {error !== null && <ErrorAlert error={error} />}
      {answer && (
        <Card title={t('advisor.answer')} actions={answer.mock ? <MockBadge /> : undefined}>
          {(answer.mock || answer.dataMock) && (
            <p className="alert alert-warn" role="note">
              {answer.mock ? t('advisor.mockNotice') : t('advisor.dataMockNotice')}
            </p>
          )}
          {!answer.brandCompliant && <Badge tone="warn">{t('advisor.brandIssues')}</Badge>}
          <div className="advisor-answer" data-testid="advisor-answer">
            {answer.text.split('\n').map((line, i) => (
              <p key={i}>{line}</p>
            ))}
          </div>
          <p className="muted small">{t('advisor.noAction')}</p>
          <h4>{t('advisor.grounding')}</h4>
          <ul className="muted small" data-testid="advisor-grounding">
            <li>
              {t('advisor.groundCampaigns', {
                count: answer.grounding.campaigns,
                from: answer.grounding.range.from,
                to: answer.grounding.range.to,
              })}
            </li>
            <li>{t('advisor.groundRecs', { count: answer.grounding.pendingRecommendations })}</li>
            <li>
              {t('advisor.groundNotes')}:{' '}
              {answer.grounding.expertiseNotes.map((n) => n.name).join(', ') || '—'}
            </li>
            <li>
              {t('advisor.groundKnowledge')}:{' '}
              {answer.grounding.knowledge.map((k) => k.title).join(', ') || '—'}
            </li>
          </ul>
        </Card>
      )}
    </>
  );
}
