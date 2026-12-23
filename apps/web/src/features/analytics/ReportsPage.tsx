import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Permission,
  type ReportScheduleView,
  type ReportSummaryView,
  type ReportView,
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
} from '../../ui';
import { FilterBar, OverviewView, day, type AnalyticsFilters } from './AnalyticsPage';

export function ReportsPage({
  companyId,
  can,
}: {
  companyId: string;
  can: (p: Permission) => boolean;
}) {
  const { t, i18n } = useTranslation();
  const base = `/companies/${companyId}`;
  const list = useAsync(() => api.get<{ data: ReportSummaryView[] }>(`${base}/reports`), [base]);
  const schedules = useAsync(
    () => api.get<{ data: ReportScheduleView[] }>(`${base}/report-schedules`),
    [base],
  );
  const [open, setOpen] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState('');
  const manage = can(Permission.REPORTS_MANAGE);
  const canAi = can(Permission.AI_USE);
  return (
    <>
      <PageHeader title={t('nav.reports')} subtitle={t('reports.subtitle')} />
      {notice && <SuccessAlert message={notice} />}
      {error !== null && <ErrorAlert error={error} />}
      {manage && (
        <GenerateForm
          base={base}
          canAi={canAi}
          onDone={(r) => {
            setNotice(t('reports.generated'));
            setOpen(r.id);
            list.reload();
          }}
          onError={setError}
        />
      )}
      <Card title={t('reports.listTitle')}>
        <AsyncView state={list.state} onRetry={list.reload}>
          {(d) =>
            d.data.length === 0 ? (
              <EmptyState message={t('reports.empty')} />
            ) : (
              <div className="table-wrap">
                <table className="table">
                  <thead>
                    <tr>
                      <th scope="col">{t('reports.titleField')}</th>
                      <th scope="col">{t('reports.period')}</th>
                      <th scope="col">{t('reports.created')}</th>
                      <th scope="col">{t('common.actions')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {d.data.map((r) => (
                      <tr key={r.id}>
                        <td>
                          {r.title} {r.mock && <MockBadge />}{' '}
                          {r.scheduled && <Badge tone="info">{t('reports.scheduled')}</Badge>}
                        </td>
                        <td>
                          {r.periodFrom} → {r.periodTo}
                        </td>
                        <td>{formatDate(r.createdAt, i18n.language)}</td>
                        <td>
                          <span className="row-actions">
                            <button
                              type="button"
                              className="btn-secondary"
                              onClick={() => {
                                setOpen(open === r.id ? null : r.id);
                              }}
                            >
                              {open === r.id ? t('common.close') : t('common.view')}
                            </button>
                            {manage && (
                              <ConfirmButton
                                label={t('common.delete')}
                                confirm={t('common.confirmDelete')}
                                onConfirm={() => {
                                  api.del(`${base}/reports/${r.id}`).then(() => {
                                    if (open === r.id) setOpen(null);
                                    list.reload();
                                  }, setError);
                                }}
                              />
                            )}
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )
          }
        </AsyncView>
      </Card>
      {open && <ReportDetail key={open} url={`${base}/reports/${open}`} />}
      <Card title={t('reports.schedulesTitle')}>
        <p className="muted">{t('reports.schedulesHint')}</p>
        <AsyncView state={schedules.state} onRetry={schedules.reload}>
          {(d) =>
            d.data.length === 0 ? (
              <EmptyState message={t('reports.noSchedules')} />
            ) : (
              <ul className="plain-list">
                {d.data.map((s) => (
                  <li key={s.id}>
                    <strong>{s.title}</strong> · {t(`reports.frequency.${s.frequency}`)} ·{' '}
                    {s.active ? (
                      t('reports.nextRun', { date: formatDate(s.nextRunAt, i18n.language) })
                    ) : (
                      <Badge tone="danger">{t('reports.inactive')}</Badge>
                    )}
                    {s.lastError && <div className="text-danger">{s.lastError}</div>}
                    {manage && (
                      <ConfirmButton
                        className="btn-link"
                        label={t('common.delete')}
                        confirm={t('common.confirmDelete')}
                        onConfirm={() => {
                          api
                            .del(`${base}/report-schedules/${s.id}`)
                            .then(schedules.reload, setError);
                        }}
                      />
                    )}
                  </li>
                ))}
              </ul>
            )
          }
        </AsyncView>
        {manage && (
          <ScheduleForm
            base={base}
            canAi={canAi}
            onDone={() => {
              setNotice(t('reports.scheduleCreated'));
              schedules.reload();
            }}
            onError={setError}
          />
        )}
      </Card>
    </>
  );
}

function ReportDetail({ url }: { url: string }) {
  const { t } = useTranslation();
  const r = useAsync(() => api.get<ReportView>(url), [url]);
  return (
    <section data-testid="report-view">
      <AsyncView state={r.state} onRetry={r.reload}>
        {(d) => (
          <>
            <h3>{d.title}</h3>
            {d.summary && (
              <Card title={t('reports.summary')}>
                {d.summaryMock && <MockBadge />}
                <p className="prewrap">{d.summary}</p>
              </Card>
            )}
            <OverviewView data={d.snapshot} />
          </>
        )}
      </AsyncView>
    </section>
  );
}

function GenerateForm({
  base,
  canAi,
  onDone,
  onError,
}: {
  base: string;
  canAi: boolean;
  onDone: (r: ReportView) => void;
  onError: (e: unknown) => void;
}) {
  const { t } = useTranslation();
  const [title, setTitle] = useState('');
  const [filters, setFilters] = useState<AnalyticsFilters>({
    from: day(-7),
    to: day(-1),
    platform: '',
    objective: '',
  });
  const [ai, setAi] = useState(false);
  const [busy, setBusy] = useState(false);
  return (
    <Card title={t('reports.generateTitle')}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          setBusy(true);
          onError(null);
          api
            .post<ReportView>(`${base}/reports`, {
              title,
              from: filters.from,
              to: filters.to,
              ...(filters.platform ? { platform: filters.platform } : {}),
              ...(filters.objective ? { objective: filters.objective } : {}),
              aiSummary: ai,
            })
            .then((r) => {
              setTitle('');
              onDone(r);
            }, onError)
            .finally(() => {
              setBusy(false);
            });
        }}
      >
        <Field label={t('reports.titleField')} htmlFor="rep-title">
          <input
            id="rep-title"
            required
            minLength={2}
            maxLength={200}
            value={title}
            onChange={(e) => {
              setTitle(e.target.value);
            }}
          />
        </Field>
        <FilterBar value={filters} onChange={setFilters} />
        {canAi && (
          <label className="checkbox">
            <input
              type="checkbox"
              checked={ai}
              onChange={(e) => {
                setAi(e.target.checked);
              }}
            />{' '}
            {t('reports.aiSummary')}
          </label>
        )}
        <button type="submit" className="btn-primary" disabled={busy}>
          {t('reports.generate')}
        </button>
      </form>
    </Card>
  );
}

function ScheduleForm({
  base,
  canAi,
  onDone,
  onError,
}: {
  base: string;
  canAi: boolean;
  onDone: () => void;
  onError: (e: unknown) => void;
}) {
  const { t } = useTranslation();
  const [title, setTitle] = useState('');
  const [frequency, setFrequency] = useState<'weekly' | 'monthly'>('weekly');
  const [ai, setAi] = useState(false);
  return (
    <form
      className="inline-form"
      onSubmit={(e) => {
        e.preventDefault();
        onError(null);
        api.post(`${base}/report-schedules`, { title, frequency, aiSummary: ai }).then(() => {
          setTitle('');
          onDone();
        }, onError);
      }}
    >
      <Field label={t('reports.scheduleTitle')} htmlFor="sch-title">
        <input
          id="sch-title"
          required
          minLength={2}
          maxLength={200}
          value={title}
          onChange={(e) => {
            setTitle(e.target.value);
          }}
        />
      </Field>
      <Field label={t('reports.frequencyLabel')} htmlFor="sch-frequency">
        <select
          id="sch-frequency"
          value={frequency}
          onChange={(e) => {
            setFrequency(e.target.value as 'weekly' | 'monthly');
          }}
        >
          <option value="weekly">{t('reports.frequency.weekly')}</option>
          <option value="monthly">{t('reports.frequency.monthly')}</option>
        </select>
      </Field>
      {canAi && (
        <label className="checkbox">
          <input
            type="checkbox"
            checked={ai}
            onChange={(e) => {
              setAi(e.target.checked);
            }}
          />{' '}
          {t('reports.aiSummary')}
        </label>
      )}
      <button type="submit" className="btn-secondary">
        {t('reports.addSchedule')}
      </button>
    </form>
  );
}
