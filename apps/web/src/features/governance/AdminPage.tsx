import { useState, type SubmitEvent } from 'react';
import { useTranslation } from 'react-i18next';
import type { AuditEventView, SecurityAlert } from '@amos/shared';
import { api } from '../../lib/api-client';
import { useAsync } from '../../lib/use-async';
import { AdAppsCard } from '../integrations/AdAppsCard';
import { LicenseCard } from '../licensing/License';
import {
  AsyncView,
  Badge,
  Card,
  EmptyState,
  ErrorAlert,
  Field,
  PageHeader,
  SuccessAlert,
  formatDate,
} from '../../ui';

/** `#/admin` — platform administrators: security alerts, platform audit, account unlock. */
export function AdminPage() {
  const { t, i18n } = useTranslation();
  const alerts = useAsync(
    () => api.get<{ data: SecurityAlert[] }>('/admin/security-alerts?hours=24').then((r) => r.data),
    [],
  );
  const audit = useAsync(
    () => api.get<{ data: AuditEventView[] }>('/admin/audit?limit=50').then((r) => r.data),
    [],
  );
  const [email, setEmail] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [done, setDone] = useState(false);
  const unlock = (e: SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    setError(null);
    setDone(false);
    api.post('/admin/users/unlock', { email }).then(() => {
      setDone(true);
      setEmail('');
    }, setError);
  };
  return (
    <div>
      <PageHeader title={t('admin.title')} subtitle={t('admin.subtitle')} />
      <LicenseCard />
      <AdAppsCard />
      <Card title={t('admin.alerts')}>
        <AsyncView state={alerts.state} onRetry={alerts.reload}>
          {(rows) =>
            rows.length === 0 ? (
              <EmptyState message={t('admin.noAlerts')} />
            ) : (
              <ul className="plain-list" data-testid="security-alerts">
                {rows.map((a, i) => (
                  <li key={i}>
                    <Badge tone="warn">{t(`admin.kinds.${a.kind}`)}</Badge> × {a.count}{' '}
                    <span className="small muted" dir="ltr">
                      {a.subject}
                    </span>{' '}
                    <span className="small muted">{formatDate(a.lastAt, i18n.language)}</span>
                  </li>
                ))}
              </ul>
            )
          }
        </AsyncView>
      </Card>
      <Card title={t('admin.unlock')}>
        <form className="form inline-3" onSubmit={unlock}>
          <Field label={t('auth.email')} htmlFor="adm-email">
            <input
              id="adm-email"
              type="email"
              dir="ltr"
              required
              value={email}
              onChange={(e) => {
                setEmail(e.target.value);
              }}
            />
          </Field>
          <div className="form-actions">
            <button type="submit">{t('admin.unlockAction')}</button>
          </div>
        </form>
        {error !== null && <ErrorAlert error={error} />}
        {done && <SuccessAlert message={t('admin.unlocked')} />}
      </Card>
      <Card title={t('admin.audit')}>
        <AsyncView state={audit.state} onRetry={audit.reload}>
          {(rows) => (
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th scope="col">{t('admin.time')}</th>
                    <th scope="col">{t('admin.action')}</th>
                    <th scope="col">{t('admin.outcome')}</th>
                    <th scope="col">{t('admin.target')}</th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.id}>
                      <td>{formatDate(r.createdAt, i18n.language)}</td>
                      <td dir="ltr">{r.action}</td>
                      <td>
                        <Badge tone={r.outcome === 'success' ? 'ok' : 'danger'}>{r.outcome}</Badge>
                      </td>
                      <td className="small" dir="ltr">
                        {r.targetType ?? ''} {r.targetId ?? ''}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </AsyncView>
      </Card>
    </div>
  );
}
