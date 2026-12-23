import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  LEAD_IMPORT_COLUMNS,
  LEAD_SOURCES,
  LEAD_STATUSES,
  Permission,
  type CrmSettingsView,
  type LeadImportResult,
  type LeadSource,
  type LeadStatus,
  type LeadView,
} from '@amos/shared';
import { api } from '../../lib/api-client';
import { toBase64 } from '../../lib/files';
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
  formatMoney,
} from '../../ui';

const MAX_IMPORT_BYTES = 2_000_000;
/** Base64 grows by a third and the JSON body limit is 1 MB. */
const MAX_XLSX_BYTES = 700_000;

export function LeadsPage({
  companyId,
  can,
}: {
  companyId: string;
  can: (p: Permission) => boolean;
}) {
  const { t } = useTranslation();
  const base = `/companies/${companyId}/crm`;
  const manage = can(Permission.CRM_MANAGE);
  const [status, setStatus] = useState<LeadStatus | ''>('');
  const [source, setSource] = useState<LeadSource | ''>('');
  const q = new URLSearchParams({
    ...(status ? { status } : {}),
    ...(source ? { source } : {}),
  }).toString();
  const list = useAsync(
    () => api.get<{ data: LeadView[] }>(`${base}/leads${q ? `?${q}` : ''}`),
    [base, q],
  );
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState('');
  const done = (msg: string) => {
    setError(null);
    setNotice(msg);
    list.reload();
  };
  return (
    <>
      <PageHeader title={t('nav.leads')} subtitle={t('crm.subtitle')} />
      {notice && <SuccessAlert message={notice} />}
      {error !== null && <ErrorAlert error={error} />}
      {manage && (
        <div className="grid-2">
          <AddLead
            base={base}
            onDone={() => {
              done(t('crm.added'));
            }}
            onError={setError}
          />
          <Card title={t('crm.importTitle')}>
            <ImportLeads base={base} onDone={done} onError={setError} />
            <hr />
            <p className="muted small">{t('crm.syncHint')}</p>
            <button
              type="button"
              className="btn-secondary"
              onClick={() => {
                setError(null);
                api.post<{ created: number; updated: number }>(`${base}/sync`).then((r) => {
                  done(t('crm.synced', { created: r.created, updated: r.updated }));
                }, setError);
              }}
            >
              {t('crm.syncMock')}
            </button>
          </Card>
        </div>
      )}
      <Card title={t('crm.listTitle')}>
        {!manage && <p className="muted small">{t('crm.maskedHint')}</p>}
        <div className="filter-bar">
          <Field label={t('crm.status')} htmlFor="lead-status-filter">
            <select
              id="lead-status-filter"
              value={status}
              onChange={(e) => {
                setStatus(e.target.value as LeadStatus | '');
              }}
            >
              <option value="">{t('common.all')}</option>
              {LEAD_STATUSES.map((s) => (
                <option key={s} value={s}>
                  {t(`crm.statuses.${s}`)}
                </option>
              ))}
            </select>
          </Field>
          <Field label={t('crm.source')} htmlFor="lead-source-filter">
            <select
              id="lead-source-filter"
              value={source}
              onChange={(e) => {
                setSource(e.target.value as LeadSource | '');
              }}
            >
              <option value="">{t('common.all')}</option>
              {LEAD_SOURCES.map((s) => (
                <option key={s} value={s}>
                  {t(`crm.sources.${s}`)}
                </option>
              ))}
            </select>
          </Field>
        </div>
        <AsyncView state={list.state} onRetry={list.reload}>
          {(d) =>
            d.data.length === 0 ? (
              <EmptyState message={t('crm.empty')} />
            ) : (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th scope="col">{t('crm.contact')}</th>
                      <th scope="col">{t('crm.score')}</th>
                      <th scope="col">{t('crm.status')}</th>
                      <th scope="col">{t('crm.campaign')}</th>
                      <th scope="col">{t('crm.appointment')}</th>
                      <th scope="col">{t('crm.value')}</th>
                      {manage && <th scope="col">{t('common.actions')}</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {d.data.map((l) => (
                      <LeadRow
                        key={l.id}
                        lead={l}
                        base={base}
                        manage={manage}
                        onChanged={() => {
                          done(t('crm.updated'));
                        }}
                        onError={setError}
                      />
                    ))}
                  </tbody>
                </table>
              </div>
            )
          }
        </AsyncView>
      </Card>
      <RetentionCard base={base} manage={manage} />
    </>
  );
}

/** Booked / attended flags: checkboxes for managers, text for readers. */
function Appointment({
  lead: l,
  who,
  base,
  manage,
  onChanged,
  onError,
}: {
  lead: LeadView;
  who: string;
  base: string;
  manage: boolean;
  onChanged: () => void;
  onError: (e: unknown) => void;
}) {
  const { t } = useTranslation();
  if (!manage)
    return (
      <span className="small">
        {l.attendedAt ? t('crm.attended') : l.bookedAt ? t('crm.booked') : '—'}
      </span>
    );
  const set = (change: { booked?: boolean; attended?: boolean }) => {
    api.patch(`${base}/leads/${l.id}`, { version: l.version, ...change }).then(onChanged, onError);
  };
  return (
    <div className="small">
      <label className="block">
        <input
          type="checkbox"
          checked={l.bookedAt !== null}
          aria-label={t('crm.bookedFor', { lead: who })}
          onChange={(e) => {
            set({ booked: e.target.checked });
          }}
        />{' '}
        {t('crm.booked')}
      </label>
      <label className="block">
        <input
          type="checkbox"
          checked={l.attendedAt !== null}
          aria-label={t('crm.attendedFor', { lead: who })}
          onChange={(e) => {
            set({ attended: e.target.checked });
          }}
        />{' '}
        {t('crm.attended')}
      </label>
    </div>
  );
}

function LeadRow({
  lead: l,
  base,
  manage,
  onChanged,
  onError,
}: {
  lead: LeadView;
  base: string;
  manage: boolean;
  onChanged: () => void;
  onError: (e: unknown) => void;
}) {
  const { t, i18n } = useTranslation();
  const who = l.anonymized
    ? t('crm.anonymized')
    : [l.contact?.name, l.contact?.email, l.contact?.phone].filter(Boolean).join(' · ') || '—';
  const reasons = l.scoreReasons
    .map(
      (r) =>
        `${t(`crm.reasons.${r.code}`, { defaultValue: r.code })} ${r.points > 0 ? '+' : ''}${String(r.points)}`,
    )
    .join(', ');
  return (
    <tr>
      <td>
        {who} {l.mock && <MockBadge />}
        {l.contact?.company && <div className="muted small">{l.contact.company}</div>}
        <div className="muted small">
          {t(`crm.sources.${l.source}`)} · {l.leadDate}
        </div>
      </td>
      <td>
        <strong>{l.score}</strong>
        <div className="muted small" title={reasons}>
          {reasons}
        </div>
      </td>
      <td>
        {manage ? (
          <select
            aria-label={t('crm.statusFor', { lead: who })}
            value={l.status}
            onChange={(e) => {
              api
                .patch(`${base}/leads/${l.id}`, { version: l.version, status: e.target.value })
                .then(onChanged, onError);
            }}
          >
            {LEAD_STATUSES.map((s) => (
              <option key={s} value={s}>
                {t(`crm.statuses.${s}`)}
              </option>
            ))}
          </select>
        ) : (
          <Badge
            tone={
              l.status === 'won'
                ? 'ok'
                : l.status === 'unqualified' || l.status === 'lost'
                  ? 'danger'
                  : 'info'
            }
          >
            {t(`crm.statuses.${l.status}`)}
          </Badge>
        )}
      </td>
      <td>
        {l.campaignName ?? l.externalCampaignId ?? t('crm.unattributed')}
        {l.platform && (
          <div className="muted small">
            {t(`integrations.platform.${l.platform}`, { defaultValue: l.platform })}
          </div>
        )}
      </td>
      <td>
        <Appointment
          lead={l}
          who={who}
          base={base}
          manage={manage}
          onChanged={onChanged}
          onError={onError}
        />
      </td>
      <td>{l.valueMicros > 0 ? formatMoney(l.valueMicros, i18n.language, l.currency) : '—'}</td>
      {manage && (
        <td>
          <span className="row-actions">
            {!l.anonymized && (
              <ConfirmButton
                label={t('crm.erase')}
                confirm={t('crm.eraseConfirm')}
                onConfirm={() => {
                  api.post(`${base}/leads/${l.id}/erase`).then(onChanged, onError);
                }}
              />
            )}
            <ConfirmButton
              label={t('common.delete')}
              confirm={t('common.confirmDelete')}
              onConfirm={() => {
                api.del(`${base}/leads/${l.id}`).then(onChanged, onError);
              }}
            />
          </span>
        </td>
      )}
    </tr>
  );
}

function AddLead({
  base,
  onDone,
  onError,
}: {
  base: string;
  onDone: () => void;
  onError: (e: unknown) => void;
}) {
  const { t } = useTranslation();
  const empty = { name: '', email: '', phone: '', company: '', value: '' };
  const [f, setF] = useState(empty);
  const [status, setStatus] = useState<LeadStatus>('new');
  const set = (k: keyof typeof empty) => (e: React.ChangeEvent<HTMLInputElement>) => {
    setF({ ...f, [k]: e.target.value });
  };
  return (
    <Card title={t('crm.addTitle')}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          onError(null);
          const contact = Object.fromEntries(
            (['name', 'email', 'phone', 'company'] as const)
              .filter((k) => f[k].trim())
              .map((k) => [k, f[k].trim()]),
          );
          api
            .post(`${base}/leads`, {
              contact,
              status,
              ...(f.value ? { value: Number(f.value) } : {}),
            })
            .then(() => {
              setF(empty);
              setStatus('new');
              onDone();
            }, onError);
        }}
      >
        <Field label={t('crm.name')} htmlFor="lead-name">
          <input id="lead-name" maxLength={200} value={f.name} onChange={set('name')} />
        </Field>
        <Field label={t('crm.email')} htmlFor="lead-email">
          <input
            id="lead-email"
            type="email"
            maxLength={254}
            value={f.email}
            onChange={set('email')}
          />
        </Field>
        <Field label={t('crm.phone')} htmlFor="lead-phone">
          <input
            id="lead-phone"
            type="tel"
            dir="ltr"
            maxLength={25}
            value={f.phone}
            onChange={set('phone')}
          />
        </Field>
        <Field label={t('crm.company')} htmlFor="lead-company">
          <input id="lead-company" maxLength={200} value={f.company} onChange={set('company')} />
        </Field>
        <Field label={t('crm.status')} htmlFor="lead-status">
          <select
            id="lead-status"
            value={status}
            onChange={(e) => {
              setStatus(e.target.value as LeadStatus);
            }}
          >
            {LEAD_STATUSES.map((s) => (
              <option key={s} value={s}>
                {t(`crm.statuses.${s}`)}
              </option>
            ))}
          </select>
        </Field>
        <Field label={t('crm.dealValue')} htmlFor="lead-value">
          <input
            id="lead-value"
            type="number"
            min={0}
            step="0.01"
            value={f.value}
            onChange={set('value')}
          />
        </Field>
        <button type="submit" className="btn-primary">
          {t('crm.add')}
        </button>
      </form>
    </Card>
  );
}

function ImportLeads({
  base,
  onDone,
  onError,
}: {
  base: string;
  onDone: (msg: string) => void;
  onError: (e: unknown) => void;
}) {
  const { t } = useTranslation();
  const [result, setResult] = useState<LeadImportResult | null>(null);
  return (
    <>
      <p className="muted small">
        {t('crm.importHint')} <code dir="ltr">{LEAD_IMPORT_COLUMNS.join(', ')}</code>
      </p>
      <Field label={t('crm.csvFile')} htmlFor="lead-csv">
        <input
          id="lead-csv"
          type="file"
          accept=".csv,text/csv,.xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
          onChange={(e) => {
            const file = e.target.files?.[0];
            e.target.value = '';
            if (!file) return;
            const xlsx = /\.xlsx$/i.test(file.name);
            if (file.size > (xlsx ? MAX_XLSX_BYTES : MAX_IMPORT_BYTES)) {
              onError(new Error(t('crm.fileTooLarge')));
              return;
            }
            onError(null);
            (xlsx
              ? file.arrayBuffer().then((b) =>
                  api.post<LeadImportResult>(`${base}/leads/import-xlsx`, {
                    xlsx: toBase64(b),
                  }),
                )
              : file
                  .text()
                  .then((csv) => api.post<LeadImportResult>(`${base}/leads/import`, { csv }))
            ).then((r) => {
              setResult(r);
              onDone(
                t('crm.imported', {
                  created: r.created,
                  updated: r.updated,
                  rejected: r.errors.length,
                }),
              );
            }, onError);
          }}
        />
      </Field>
      {result && result.errors.length > 0 && (
        <details>
          <summary>{t('crm.importErrors', { count: result.errors.length })}</summary>
          <ul className="small">
            {result.errors.slice(0, 50).map((e) => (
              <li key={e.line}>
                {t('crm.line', { line: e.line })}: <span dir="ltr">{e.message}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </>
  );
}

function RetentionCard({ base, manage }: { base: string; manage: boolean }) {
  const { t, i18n } = useTranslation();
  const s = useAsync(() => api.get<CrmSettingsView>(`${base}/settings`), [base]);
  const [days, setDays] = useState<number | null>(null);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<unknown>(null);
  return (
    <Card title={t('crm.retentionTitle')}>
      <AsyncView state={s.state} onRetry={s.reload}>
        {(v) => (
          <form
            className="inline-form"
            onSubmit={(e) => {
              e.preventDefault();
              setError(null);
              api
                .put(`${base}/settings`, {
                  piiRetentionDays: days ?? v.piiRetentionDays,
                  version: v.version,
                })
                .then(() => {
                  setSaved(true);
                  s.reload();
                }, setError);
            }}
          >
            <p className="muted small">
              {t('crm.retentionHint')}{' '}
              {v.lastPurgeAt &&
                t('crm.lastPurge', { date: new Date(v.lastPurgeAt).toLocaleString(i18n.language) })}
            </p>
            {error !== null && <ErrorAlert error={error} />}
            {saved && <SuccessAlert message={t('crm.retentionSaved')} />}
            <Field label={t('crm.retentionDays')} htmlFor="crm-retention">
              <input
                id="crm-retention"
                type="number"
                min={30}
                max={3650}
                disabled={!manage}
                value={days ?? v.piiRetentionDays}
                onChange={(e) => {
                  setSaved(false);
                  setDays(Number(e.target.value));
                }}
              />
            </Field>
            {manage && (
              <button type="submit" className="btn-secondary">
                {t('common.save')}
              </button>
            )}
          </form>
        )}
      </AsyncView>
    </Card>
  );
}
