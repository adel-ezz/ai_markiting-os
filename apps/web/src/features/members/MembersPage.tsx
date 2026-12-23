import { useState, type SubmitEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { ROLES } from '@amos/shared';
import { api } from '../../lib/api-client';
import { useAsync } from '../../lib/use-async';
import { CompanySecurityCard, InvitationsCard } from './InvitationsCard';
import {
  AsyncView,
  Card,
  ConfirmButton,
  ErrorAlert,
  Field,
  PageHeader,
  formatDate,
} from '../../ui';

interface Member {
  userId: string;
  email: string;
  displayName: string;
  role: string;
  joinedAt: string;
}

export function MembersPage({
  companyId,
  canManage,
  canSecure = false,
}: {
  companyId: string;
  canManage: boolean;
  canSecure?: boolean;
}) {
  const { t, i18n } = useTranslation();
  const base = `/companies/${companyId}/members`;
  const { state, reload } = useAsync(
    () => api.get<{ data: Member[] }>(base).then((r) => r.data),
    [companyId],
  );
  const [email, setEmail] = useState('');
  const [role, setRole] = useState('viewer');
  const [error, setError] = useState<unknown>(null);
  const add = (e: SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    setError(null);
    api.post(base, { email, role }).then(() => {
      setEmail('');
      reload();
    }, setError);
  };
  return (
    <div>
      <PageHeader title={t('members.title')} subtitle={t('members.subtitle')} />
      {error !== null && <ErrorAlert error={error} />}
      {canManage && (
        <Card title={t('members.add')}>
          <form className="form inline-3" onSubmit={add}>
            <Field label={t('auth.email')} htmlFor="m-email">
              <input
                id="m-email"
                type="email"
                dir="ltr"
                required
                value={email}
                onChange={(e) => {
                  setEmail(e.target.value);
                }}
              />
            </Field>
            <Field label={t('members.role')} htmlFor="m-role">
              <select
                id="m-role"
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
              <button type="submit">{t('members.add')}</button>
            </div>
          </form>
        </Card>
      )}
      {canManage && <InvitationsCard companyId={companyId} />}
      {canSecure && <CompanySecurityCard companyId={companyId} />}
      <AsyncView state={state} onRetry={reload}>
        {(rows) => (
          <div className="table-wrap">
            <table className="table">
              <thead>
                <tr>
                  <th scope="col">{t('members.name')}</th>
                  <th scope="col">{t('auth.email')}</th>
                  <th scope="col">{t('members.role')}</th>
                  <th scope="col">{t('members.joined')}</th>
                  <th scope="col">
                    <span className="sr-only">{t('common.actions')}</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {rows.map((m) => (
                  <tr key={m.userId}>
                    <td>{m.displayName}</td>
                    <td dir="ltr">{m.email}</td>
                    <td>
                      {canManage ? (
                        <select
                          aria-label={t('members.role')}
                          value={m.role}
                          onChange={(e) => {
                            api
                              .patch(`${base}/${m.userId}`, { role: e.target.value })
                              .then(reload, setError);
                          }}
                        >
                          {ROLES.map((r) => (
                            <option key={r} value={r}>
                              {t(`roles.${r}`)}
                            </option>
                          ))}
                        </select>
                      ) : (
                        t(`roles.${m.role}`)
                      )}
                    </td>
                    <td className="muted">{formatDate(m.joinedAt, i18n.language)}</td>
                    <td className="row-actions">
                      {canManage && (
                        <ConfirmButton
                          label={t('members.remove')}
                          confirm={t('common.confirmDelete', { item: m.email })}
                          onConfirm={() => {
                            api.del(`${base}/${m.userId}`).then(reload, setError);
                          }}
                        />
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </AsyncView>
    </div>
  );
}
