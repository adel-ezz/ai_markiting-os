import { useState, type SyntheticEvent } from 'react';
import { useTranslation } from 'react-i18next';
import {
  FEEDBACK_VERDICTS,
  type AccuracyMonth,
  type FeedbackVerdict,
  type IntelRecommendation,
  type IntelReportView,
  type KnowledgeImportResult,
} from '@amos/shared';
import { api } from '../../lib/api-client';
import { readImportFile, type ImportFormat } from '../../lib/files';
import { useAsync } from '../../lib/use-async';
import { AsyncView, Badge, Card, EmptyState, Field } from '../../ui';

/** File picker that reads CSV / Excel / PDF for a JSON import and reports type/size problems. */
function useImportFile(allowed: readonly ImportFormat[]) {
  const { t } = useTranslation();
  const [file, setFile] = useState<File | null>(null);
  const [problem, setProblem] = useState('');
  const read = async () => {
    if (!file) return null;
    const r = await readImportFile(file, allowed);
    if (r === 'type' || r === 'size') {
      setProblem(t(`kb.file.${r}`, { formats: allowed.join(', ') }));
      return null;
    }
    setProblem('');
    return r;
  };
  return { file, setFile, problem, read };
}

/** Expertise from CSV / Excel / PDF: always imported as disabled drafts for review. */
export function ExpertiseFileImport({
  base,
  onDone,
  onFail,
}: {
  base: string;
  onDone: (msg: string) => void;
  onFail: (e: unknown) => void;
}) {
  const { t } = useTranslation();
  const f = useImportFile(['csv', 'xlsx', 'pdf']);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<KnowledgeImportResult | null>(null);
  const submit = async (e: SyntheticEvent<HTMLFormElement>) => {
    e.preventDefault();
    const read = await f.read();
    if (!read || !f.file) return;
    setBusy(true);
    api
      .post<{ data: KnowledgeImportResult }>(`${base}/expertise/import-file`, {
        ...read,
        fileName: f.file.name,
      })
      .then(
        (r) => {
          setBusy(false);
          setResult(r.data);
          onDone(t('kb.draftsImported', { count: r.data.drafts }));
        },
        (err: unknown) => {
          setBusy(false);
          onFail(err);
        },
      );
  };
  return (
    <form
      className="card"
      aria-label={t('kb.importFile')}
      onSubmit={(e) => {
        void submit(e);
      }}
    >
      <h4>{t('kb.importFile')}</h4>
      <p className="muted small">{t('kb.importFileHint')}</p>
      <Field label={t('kb.file.label')} htmlFor="expertise-file" hint={f.problem}>
        <input
          id="expertise-file"
          type="file"
          accept=".csv,.xlsx,.pdf"
          onChange={(e) => {
            f.setFile(e.target.files?.[0] ?? null);
          }}
        />
      </Field>
      <button type="submit" className="btn-secondary" disabled={!f.file || busy}>
        {busy ? t('kb.importing') : t('kb.import')}
      </button>
      {result && result.errors.length > 0 && (
        <ul className="small" data-testid="import-errors">
          {result.errors.map((x) => (
            <li key={`${String(x.row)}-${x.message}`}>
              {t('kb.rowError', { row: x.row, message: x.message })}
            </li>
          ))}
        </ul>
      )}
    </form>
  );
}

/** Past campaign results (CSV / Excel) replayed through the engine as a labelled report. */
export function HistoryImport({
  base,
  onDone,
  onFail,
}: {
  base: string;
  onDone: (r: IntelReportView) => void;
  onFail: (e: unknown) => void;
}) {
  const { t } = useTranslation();
  const f = useImportFile(['csv', 'xlsx']);
  const [label, setLabel] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async (e: SyntheticEvent<HTMLFormElement>) => {
    e.preventDefault();
    const read = await f.read();
    if (!read) return;
    setBusy(true);
    api
      .post<{ data: IntelReportView }>(`${base}/reports/import-history`, {
        ...read,
        label: label.trim() || (f.file?.name ?? 'import'),
      })
      .then(
        (r) => {
          setBusy(false);
          onDone(r.data);
        },
        (err: unknown) => {
          setBusy(false);
          onFail(err);
        },
      );
  };
  return (
    <form
      aria-label={t('kb.history')}
      onSubmit={(e) => {
        void submit(e);
      }}
    >
      <h4>{t('kb.history')}</h4>
      <p className="muted small">{t('kb.historyHint')}</p>
      <div className="grid-2">
        <Field label={t('kb.historyLabel')} htmlFor="history-label">
          <input
            id="history-label"
            maxLength={120}
            value={label}
            onChange={(e) => {
              setLabel(e.target.value);
            }}
          />
        </Field>
        <Field label={t('kb.file.label')} htmlFor="history-file" hint={f.problem}>
          <input
            id="history-file"
            type="file"
            accept=".csv,.xlsx"
            onChange={(e) => {
              f.setFile(e.target.files?.[0] ?? null);
            }}
          />
        </Field>
      </div>
      <button type="submit" className="btn-secondary" disabled={!f.file || busy}>
        {busy ? t('kb.importing') : t('kb.replay')}
      </button>
    </form>
  );
}

const VERDICT_TONE: Record<FeedbackVerdict, 'ok' | 'warn' | 'danger'> = {
  agree: 'ok',
  partly: 'warn',
  disagree: 'danger',
};

/** The founder's verdict on one recommendation; each save adds a version. */
export function FeedbackBlock({
  base,
  reportId,
  rec,
  manage,
  onSaved,
  onFail,
}: {
  base: string;
  reportId: string;
  rec: IntelRecommendation;
  manage: boolean;
  onSaved: () => void;
  onFail: (e: unknown) => void;
}) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [verdict, setVerdict] = useState<FeedbackVerdict>('agree');
  const [corrected, setCorrected] = useState('');
  const [reasoning, setReasoning] = useState('');
  const id = rec.key.replace(/[^A-Za-z0-9]/g, '').slice(-24);
  const fb = rec.feedback;
  const save = (e: SyntheticEvent<HTMLFormElement>) => {
    e.preventDefault();
    api
      .post(`${base}/reports/${reportId}/feedback`, {
        recommendationKey: rec.key,
        verdict,
        ...(corrected.trim() ? { correctedAction: corrected.trim() } : {}),
        reasoning,
      })
      .then(() => {
        setOpen(false);
        setReasoning('');
        setCorrected('');
        onSaved();
      }, onFail);
  };
  return (
    <div className="small" data-testid="feedback">
      {fb && (
        <p>
          <Badge tone={VERDICT_TONE[fb.verdict]}>{t(`kb.verdict.${fb.verdict}`)}</Badge>{' '}
          {t('kb.version', { version: fb.version })} · {fb.reasoning}
          {fb.correctedAction && <> · {t('kb.correctedTo', { action: fb.correctedAction })}</>}
        </p>
      )}
      {manage && !open && (
        <button
          type="button"
          className="btn-secondary"
          onClick={() => {
            setOpen(true);
          }}
        >
          {fb ? t('kb.revise') : t('kb.giveFeedback')}
        </button>
      )}
      {manage && open && (
        <form onSubmit={save} aria-label={t('kb.giveFeedback')}>
          <Field label={t('kb.verdictLabel')} htmlFor={`verdict-${id}`}>
            <select
              id={`verdict-${id}`}
              value={verdict}
              onChange={(e) => {
                setVerdict(e.target.value as FeedbackVerdict);
              }}
            >
              {FEEDBACK_VERDICTS.map((v) => (
                <option key={v} value={v}>
                  {t(`kb.verdict.${v}`)}
                </option>
              ))}
            </select>
          </Field>
          {verdict !== 'agree' && (
            <Field label={t('kb.correctedAction')} htmlFor={`corrected-${id}`}>
              <input
                id={`corrected-${id}`}
                maxLength={300}
                value={corrected}
                onChange={(e) => {
                  setCorrected(e.target.value);
                }}
              />
            </Field>
          )}
          <Field label={t('kb.reasoning')} htmlFor={`reasoning-${id}`}>
            <textarea
              id={`reasoning-${id}`}
              required
              minLength={10}
              maxLength={2000}
              rows={3}
              value={reasoning}
              onChange={(e) => {
                setReasoning(e.target.value);
              }}
            />
          </Field>
          <div className="row-actions">
            <button type="submit" className="btn-primary">
              {t('common.save')}
            </button>
            <button
              type="button"
              className="btn-secondary"
              onClick={() => {
                setOpen(false);
              }}
            >
              {t('common.cancel')}
            </button>
          </div>
        </form>
      )}
    </div>
  );
}

/** Recommendation accuracy over time: judged decisions and founder verdicts per month. */
export function AccuracyView({ base }: { base: string }) {
  const { t } = useTranslation();
  const data = useAsync(() => api.get<{ data: AccuracyMonth[] }>(`${base}/accuracy`), [base]);
  const pct = (v: number | null) => (v === null ? '—' : `${String(v)}%`);
  return (
    <Card title={t('kb.accuracy')}>
      <p className="muted small">{t('kb.accuracyHint')}</p>
      <AsyncView state={data.state} onRetry={data.reload}>
        {(d) =>
          d.data.length === 0 ? (
            <EmptyState message={t('kb.noAccuracy')} />
          ) : (
            <div className="table-wrap">
              <table data-testid="accuracy">
                <thead>
                  <tr>
                    <th scope="col">{t('kb.month')}</th>
                    <th scope="col">{t('kb.judged')}</th>
                    <th scope="col">{t('kb.successRate')}</th>
                    <th scope="col">{t('kb.verdicts')}</th>
                    <th scope="col">{t('kb.agreementRate')}</th>
                  </tr>
                </thead>
                <tbody>
                  {d.data.map((m) => (
                    <tr key={m.month}>
                      <th scope="row" dir="ltr">
                        {m.month}
                      </th>
                      <td>
                        {t('kb.judgedCounts', {
                          success: m.decisions.success,
                          failure: m.decisions.failure,
                          inconclusive: m.decisions.inconclusive,
                        })}
                      </td>
                      <td>{pct(m.successRate)}</td>
                      <td>
                        {t('kb.verdictCounts', {
                          agree: m.feedback.agree,
                          partly: m.feedback.partly,
                          disagree: m.feedback.disagree,
                        })}
                      </td>
                      <td>{pct(m.agreementRate)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        }
      </AsyncView>
    </Card>
  );
}
