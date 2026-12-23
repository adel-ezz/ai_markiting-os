import { useState, type SubmitEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { ROLES, type InvitationView } from '@amos/shared';
import { api } from '../../lib/api-client';
import { useAsync } from '../../lib/use-async';
import { AsyncView, Badge, Card, ConfirmButton, ErrorAlert, Field, formatDate } from '../../ui';

/** PP-05: email invitations (single-use, 7 days, role capped by the server). */
export function InvitationsCard({ companyId }: { companyId: string }) {
  const { t, i18n } = useTranslation();
  const base = `/companies/${companyId}/invitations`;
  const { state, reload } = useAsync(
    () => api.get<{ data: InvitationView[] }>(base).then((r) => r.data),
    [base],
  );
  const [email, setEmail] = useState('');
  const [role, setRole] = useState('viewer');
  const [error, setError] = useState<unknown>(null);
  const [sent, setSent] = useState(false);
  const invite = (e: SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    setError(null);
    setSent(false);
    api.post(base, { email, role }).then(() => {
      setEmail('');
      setSent(true);
      reload();
    }, setError);
  };
  return (
    <Card title={t('invitations.title')}>
      <p className="muted">{t('invitations.hint')}</p>
      <form className="form inline-3" onSubmit={invite}>
        <Field label={t('auth.email')} htmlFor="inv-email">
          <input
            id="inv-email"
            type="email"
            dir="ltr"
            required
            value={email}
            onChange={(e) => {
              setEmail(e.target.value);
            }}
          />
        </Field>
        <Field label={t('members.role')} htmlFor="inv-role">
          <select
            id="inv-role"
            value={role}
            onChange={(e) => {
              setRole(e.target.value);
            }}
          >
            {ROLES.map((r) => (
              <option key={r} value={r}>
                {t(`roles.${r}`)}
              </option>
            ))}
          </select>
        </Field>
        <div className="form-actions">
          <button type="submit">{t('invitations.send')}</button>
        </div>
      </form>
      {sent && <p role="status">{t('invitations.sent')}</p>}
      {error !== null && <ErrorAlert error={error} />}
      <AsyncView state={state} onRetry={reload}>
        {(rows) =>
          rows.length === 0 ? null : (
            <ul className="plain-list" data-testid="invitations">
              {rows.map((inv) => (
                <li key={inv.id}>
                  <span dir="ltr">{inv.email}</span> · {t(`roles.${inv.role}`)} ·{' '}
                  <Badge
                    tone={
                      inv.status === 'pending' ? 'info' : inv.status === 'accepted' ? 'ok' : 'warn'
                    }
                  >
                    {t(`invitations.status.${inv.status}`)}
                  </Badge>{' '}
                  <span className="small muted">{formatDate(inv.expiresAt, i18n.language)}</span>{' '}
                  {inv.status === 'pending' && (
                    <ConfirmButton
                      label={t('invitations.revoke')}
                      confirm={t('invitations.revokeConfirm', { email: inv.email })}
                      onConfirm={() => {
                        api.del(`${base}/${inv.id}`).then(reload, setError);
                      }}
                    />
                  )}
                </li>
              ))}
            </ul>
          )
        }
      </AsyncView>
    </Card>
  );
}

/** PP-01: company-wide MFA requirement. */
export function CompanySecurityCard({ companyId }: { companyId: string }) {
  const { t } = useTranslation();
  const base = `/companies/${companyId}/security`;
  const { state, reload } = useAsync(() => api.get<{ requireMfa: boolean }>(base), [base]);
  const [error, setError] = useState<unknown>(null);
  return (
    <Card title={t('invitations.securityTitle')}>
      <AsyncView state={state} onRetry={reload}>
        {(s) => (
          <label>
            <input
              type="checkbox"
              checked={s.requireMfa}
              onChange={(e) => {
                setError(null);
                api.put(base, { requireMfa: e.target.checked }).then(reload, setError);
              }}
            />{' '}
            {t('invitations.requireMfa')}
          </label>
        )}
      </AsyncView>
      {error !== null && <ErrorAlert error={error} />}
    </Card>
  );
}
