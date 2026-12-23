import { useState, type SubmitEvent } from 'react';
import { useTranslation } from 'react-i18next';
import type {
  MfaEnabledResponse,
  MfaSetupResponse,
  OAuthGrantView,
  SessionResponse,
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
  PageHeader,
  SuccessAlert,
  formatDate,
} from '../../ui';

/** `#/account` — the signed-in user's own security settings (PP-01…PP-03). */
export function AccountPage({
  session,
  onChanged,
}: {
  session: SessionResponse;
  onChanged: () => void;
}) {
  const { t } = useTranslation();
  const user = session.user;
  return (
    <div>
      <PageHeader title={t('account.title')} subtitle={user.email} />
      <EmailCard verified={user.emailVerified} />
      <MfaCard enabled={user.mfaEnabled} onChanged={onChanged} />
      <PasswordCard />
      <ConnectedAppsCard />
    </div>
  );
}

function useAction() {
  const [error, setError] = useState<unknown>(null);
  const [ok, setOk] = useState<string | null>(null);
  const run = (p: Promise<unknown>, message: string) => {
    setError(null);
    setOk(null);
    p.then(() => {
      setOk(message);
    }, setError);
  };
  const feedback = (
    <>
      {error !== null && <ErrorAlert error={error} />}
      {ok && <SuccessAlert message={ok} />}
    </>
  );
  return { run, feedback, setError };
}

function EmailCard({ verified }: { verified: boolean }) {
  const { t } = useTranslation();
  const { run, feedback } = useAction();
  const [newEmail, setNewEmail] = useState('');
  const [password, setPassword] = useState('');
  const change = (e: SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    run(api.post('/auth/email/change', { newEmail, password }), t('account.changeSent'));
    setPassword('');
  };
  return (
    <Card title={t('account.emailTitle')}>
      <p>
        <Badge tone={verified ? 'ok' : 'warn'}>
          {verified ? t('account.emailVerified') : t('account.emailUnverified')}
        </Badge>
      </p>
      {!verified && (
        <button
          type="button"
          className="btn-secondary"
          onClick={() => {
            run(api.post('/auth/email/send-verification'), t('account.verificationSent'));
          }}
        >
          {t('account.resendVerification')}
        </button>
      )}
      <form className="form inline-3" onSubmit={change}>
        <Field label={t('account.newEmail')} htmlFor="acc-new-email">
          <input
            id="acc-new-email"
            type="email"
            dir="ltr"
            required
            value={newEmail}
            onChange={(e) => {
              setNewEmail(e.target.value);
            }}
          />
        </Field>
        <Field label={t('auth.password')} htmlFor="acc-email-pw">
          <input
            id="acc-email-pw"
            type="password"
            autoComplete="current-password"
            required
            value={password}
            onChange={(e) => {
              setPassword(e.target.value);
            }}
          />
        </Field>
        <div className="form-actions">
          <button type="submit">{t('account.changeEmail')}</button>
        </div>
      </form>
      {feedback}
    </Card>
  );
}

function MfaCard({ enabled, onChanged }: { enabled: boolean; onChanged: () => void }) {
  const { t } = useTranslation();
  const { run, feedback, setError } = useAction();
  const [setup, setSetup] = useState<MfaSetupResponse | null>(null);
  const [codes, setCodes] = useState<string[] | null>(null);
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');

  const enable = (e: SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    setError(null);
    api.post<MfaEnabledResponse>('/auth/mfa/enable', { code: code.trim() }).then((r) => {
      setCodes(r.recoveryCodes);
      setSetup(null);
      setCode('');
      onChanged();
    }, setError);
  };
  const disable = (e: SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    run(
      api.post('/auth/mfa/disable', { password, code: code.trim() }).then(onChanged),
      t('account.mfaDisabled'),
    );
    setPassword('');
    setCode('');
  };
  const codeField = (
    <Field label={t('account.authCode')} htmlFor="mfa-code">
      <input
        id="mfa-code"
        inputMode="numeric"
        autoComplete="one-time-code"
        dir="ltr"
        pattern="\d{6}"
        required
        value={code}
        onChange={(e) => {
          setCode(e.target.value);
        }}
      />
    </Field>
  );

  return (
    <Card title={t('account.mfaTitle')}>
      <p>
        <Badge tone={enabled ? 'ok' : 'warn'}>
          {enabled ? t('account.mfaOn') : t('account.mfaOff')}
        </Badge>
      </p>
      {codes && (
        <div role="status" data-testid="recovery-codes">
          <p>{t('account.recoveryCodesHint')}</p>
          <ul className="plain-list mono" dir="ltr">
            {codes.map((c) => (
              <li key={c}>{c}</li>
            ))}
          </ul>
        </div>
      )}
      {!enabled && !setup && (
        <button
          type="button"
          onClick={() => {
            setError(null);
            api.post<MfaSetupResponse>('/auth/mfa/setup').then(setSetup, setError);
          }}
        >
          {t('account.mfaStart')}
        </button>
      )}
      {!enabled && setup && (
        <form className="form" onSubmit={enable}>
          <p>{t('account.mfaScan')}</p>
          <p className="mono" dir="ltr" data-testid="mfa-secret">
            {setup.secret}
          </p>
          <p className="small muted" dir="ltr">
            {setup.otpauthUri}
          </p>
          {codeField}
          <button type="submit">{t('account.mfaEnable')}</button>
        </form>
      )}
      {enabled && (
        <form className="form inline-3" onSubmit={disable}>
          <Field label={t('auth.password')} htmlFor="mfa-pw">
            <input
              id="mfa-pw"
              type="password"
              autoComplete="current-password"
              required
              value={password}
              onChange={(e) => {
                setPassword(e.target.value);
              }}
            />
          </Field>
          {codeField}
          <div className="form-actions">
            <button type="submit" className="btn-danger">
              {t('account.mfaDisable')}
            </button>
          </div>
        </form>
      )}
      {feedback}
    </Card>
  );
}

function PasswordCard() {
  const { t } = useTranslation();
  const { run, feedback } = useAction();
  const [currentPassword, setCurrent] = useState('');
  const [newPassword, setNew] = useState('');
  const submit = (e: SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    run(api.post('/auth/password', { currentPassword, newPassword }), t('account.passwordChanged'));
    setCurrent('');
    setNew('');
  };
  return (
    <Card title={t('account.passwordTitle')}>
      <form className="form inline-3" onSubmit={submit}>
        <Field label={t('account.currentPassword')} htmlFor="pw-current">
          <input
            id="pw-current"
            type="password"
            autoComplete="current-password"
            required
            value={currentPassword}
            onChange={(e) => {
              setCurrent(e.target.value);
            }}
          />
        </Field>
        <Field label={t('account.newPassword')} htmlFor="pw-new" hint={t('account.passwordHint')}>
          <input
            id="pw-new"
            type="password"
            autoComplete="new-password"
            minLength={12}
            required
            value={newPassword}
            onChange={(e) => {
              setNew(e.target.value);
            }}
          />
        </Field>
        <div className="form-actions">
          <button type="submit">{t('account.changePassword')}</button>
        </div>
      </form>
      {feedback}
    </Card>
  );
}

/** External MCP clients the user has authorised (PP-13); revoking ends every token at once. */
function ConnectedAppsCard() {
  const { t, i18n } = useTranslation();
  const grants = useAsync(
    () => api.get<{ data: OAuthGrantView[] }>('/oauth/grants').then((r) => r.data),
    [],
  );
  const [error, setError] = useState<unknown>(null);
  return (
    <Card title={t('oauth.connectedApps')}>
      <p className="muted">{t('oauth.connectedHint')}</p>
      {error !== null && <ErrorAlert error={error} />}
      <AsyncView state={grants.state} onRetry={grants.reload}>
        {(list) =>
          list.length === 0 ? (
            <EmptyState message={t('oauth.noApps')} />
          ) : (
            <table>
              <thead>
                <tr>
                  <th>{t('oauth.client')}</th>
                  <th>{t('oauth.company')}</th>
                  <th>{t('oauth.permissions')}</th>
                  <th>{t('oauth.lastUsed')}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {list.map((g) => (
                  <tr key={g.familyId}>
                    <td>{g.clientName}</td>
                    <td>{g.companyName}</td>
                    <td>{g.scopes.join(', ')}</td>
                    <td>{g.lastUsedAt ? formatDate(g.lastUsedAt, i18n.language) : '—'}</td>
                    <td>
                      <ConfirmButton
                        label={t('oauth.revoke')}
                        confirm={t('oauth.revokeConfirm', { client: g.clientName })}
                        onConfirm={() => {
                          setError(null);
                          api.del(`/oauth/grants/${g.familyId}`).then(grants.reload, setError);
                        }}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )
        }
      </AsyncView>
    </Card>
  );
}
