import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { ResourceRecord } from '@amos/shared';
import { api } from '../../lib/api-client';
import { useAsync } from '../../lib/use-async';
import { Badge, Card, ErrorAlert, Field, MockBadge, SuccessAlert } from '../../ui';
import { ResourceListPage } from '../resources/ResourceListPage';
import { resourcesApi } from '../resources/resources-api';

interface FetchSummary {
  finalUrl: string;
  title: string;
  excerpt: string;
  documentId: string | null;
}
const REPORT_TYPES = ['market', 'competitor', 'audience', 'trend'] as const;
const lines = (s: string) =>
  s
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);

function FetchPanel({ companyId }: { companyId: string }) {
  const { t } = useTranslation();
  const [url, setUrl] = useState('');
  const [save, setSave] = useState(true);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<FetchSummary | null>(null);
  const [error, setError] = useState<unknown>(null);
  return (
    <Card title={t('research.fetchTitle')}>
      <p className="muted">{t('research.fetchHint')}</p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          setBusy(true);
          setError(null);
          setResult(null);
          api
            .post<FetchSummary>(`/companies/${companyId}/research/fetch`, {
              url,
              saveToKnowledge: save,
            })
            .then(setResult, setError)
            .finally(() => {
              setBusy(false);
            });
        }}
      >
        <Field label={t('research.url')} htmlFor="research-url">
          <input
            id="research-url"
            type="url"
            dir="ltr"
            required
            placeholder="https://"
            value={url}
            onChange={(e) => {
              setUrl(e.target.value);
            }}
          />
        </Field>
        <label className="checkbox">
          <input
            type="checkbox"
            checked={save}
            onChange={(e) => {
              setSave(e.target.checked);
            }}
          />{' '}
          {t('research.saveToKnowledge')}
        </label>
        <div className="form-actions">
          <button type="submit" disabled={busy || !url}>
            {busy ? t('common.loading') : t('research.fetch')}
          </button>
        </div>
      </form>
      {error !== null && <ErrorAlert error={error} />}
      {result && (
        <div data-testid="fetch-result" aria-live="polite">
          {result.documentId && <SuccessAlert message={t('research.savedToKnowledge')} />}
          <h4>{result.title || result.finalUrl}</h4>
          <p className="muted" dir="ltr">
            {result.finalUrl}
          </p>
          <p className="excerpt">{result.excerpt}</p>
        </div>
      )}
    </Card>
  );
}

function GeneratePanel({ companyId, onCreated }: { companyId: string; onCreated: () => void }) {
  const { t } = useTranslation();
  const competitors = useAsync(
    () =>
      resourcesApi(companyId, 'competitor')
        .list('active')
        .then((r) => r.data),
    [companyId],
  );
  const [type, setType] = useState<(typeof REPORT_TYPES)[number]>('market');
  const [subject, setSubject] = useState('');
  const [urls, setUrls] = useState('');
  const [picked, setPicked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [failed, setFailed] = useState<{ url: string; code: string }[]>([]);
  return (
    <Card title={t('research.generateTitle')}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          setBusy(true);
          setError(null);
          api
            .post<{ report: ResourceRecord; failedSources: { url: string; code: string }[] }>(
              `/companies/${companyId}/research/reports/generate`,
              { type, subject, urls: lines(urls), competitorIds: picked },
            )
            .then((r) => {
              setFailed(r.failedSources);
              setSubject('');
              onCreated();
            }, setError)
            .finally(() => {
              setBusy(false);
            });
        }}
      >
        <div className="grid-2">
          <Field label={t('research.type')} htmlFor="report-type">
            <select
              id="report-type"
              value={type}
              onChange={(e) => {
                setType(e.target.value as (typeof REPORT_TYPES)[number]);
              }}
            >
              {REPORT_TYPES.map((o) => (
                <option key={o} value={o}>
                  {t(`options.${o}`)}
                </option>
              ))}
            </select>
          </Field>
          <Field label={t('research.subject')} htmlFor="report-subject">
            <input
              id="report-subject"
              required
              minLength={2}
              value={subject}
              onChange={(e) => {
                setSubject(e.target.value);
              }}
            />
          </Field>
        </div>
        <Field
          label={t('research.sourceUrls')}
          htmlFor="report-urls"
          hint={t('research.sourceUrlsHint')}
        >
          <textarea
            id="report-urls"
            dir="ltr"
            rows={3}
            value={urls}
            onChange={(e) => {
              setUrls(e.target.value);
            }}
          />
        </Field>
        {competitors.state.status === 'ready' && competitors.state.data.length > 0 && (
          <fieldset>
            <legend>{t('research.competitors')}</legend>
            {competitors.state.data.map((c) => (
              <label key={c.id} className="checkbox">
                <input
                  type="checkbox"
                  checked={picked.includes(c.id)}
                  onChange={(e) => {
                    setPicked((p) =>
                      e.target.checked ? [...p, c.id] : p.filter((x) => x !== c.id),
                    );
                  }}
                />{' '}
                {c.name}
              </label>
            ))}
          </fieldset>
        )}
        <div className="form-actions">
          <button type="submit" disabled={busy || subject.trim().length < 2}>
            {busy ? t('research.generating') : t('research.generate')}
          </button>
        </div>
      </form>
      {error !== null && <ErrorAlert error={error} />}
      {failed.length > 0 && (
        <ul className="issues" aria-live="polite">
          {failed.map((f) => (
            <li key={f.url}>
              <Badge tone="warn">{t(`errors.${f.code}`, { defaultValue: f.code })}</Badge>{' '}
              <span dir="ltr">{f.url}</span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function ReportView({ report, onClose }: { report: ResourceRecord; onClose: () => void }) {
  const { t } = useTranslation();
  const d = report.data as {
    summary: string;
    findings: string[];
    sources: { url: string; title: string }[];
    generatedBy: { mock: boolean } | null;
  };
  return (
    <Card
      title={report.name}
      actions={
        <button type="button" className="btn-secondary" onClick={onClose}>
          {t('common.close')}
        </button>
      }
    >
      <div data-testid="report-view">
        {d.generatedBy?.mock && <MockBadge />}
        <p className="prewrap">{d.summary}</p>
        {d.findings.length > 0 && (
          <>
            <h4>{t('research.findings')}</h4>
            <ul>
              {d.findings.map((f, i) => (
                <li key={i}>{f}</li>
              ))}
            </ul>
          </>
        )}
        {d.sources.length > 0 && (
          <>
            <h4>{t('research.sources')}</h4>
            <ul>
              {d.sources.map((s) => (
                <li key={s.url} dir="ltr">
                  {s.title || s.url} — {s.url}
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
    </Card>
  );
}

export function ResearchPage({ companyId, canWrite }: { companyId: string; canWrite: boolean }) {
  const { t } = useTranslation();
  const [tick, setTick] = useState(0);
  const [viewing, setViewing] = useState<ResourceRecord | null>(null);
  return (
    <div>
      {canWrite && (
        <div className="grid-2">
          <FetchPanel companyId={companyId} />
          <GeneratePanel
            companyId={companyId}
            onCreated={() => {
              setTick((n) => n + 1);
            }}
          />
        </div>
      )}
      {viewing && (
        <ReportView
          report={viewing}
          onClose={() => {
            setViewing(null);
          }}
        />
      )}
      <ResourceListPage
        companyId={companyId}
        kind="research_report"
        canWrite={canWrite}
        refreshKey={tick}
        summary={(r) => t(`options.${String(r.data['type'])}`)}
        extraActions={(r) => (
          <button
            type="button"
            className="btn-secondary"
            onClick={() => {
              setViewing(r);
            }}
          >
            {t('common.view')}
          </button>
        )}
      />
    </div>
  );
}
