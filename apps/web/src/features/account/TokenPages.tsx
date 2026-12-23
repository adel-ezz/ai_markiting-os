import { useEffect, useState, type SubmitEvent } from 'react';
import { useTranslation } from 'react-i18next';
import type { InvitationPreview } from '@amos/shared';
import { api } from '../../lib/api-client';
import { navigate } from '../../lib/router';
import { ErrorAlert, Field, SuccessAlert } from '../../ui';

/** `#/reset?token=…` — choose a new password (all sessions end; sign in again). */
export function ResetPasswordPage({ token }: { token: string }) {
  const { t } = useTranslation();
  const [password, setPassword] = useState('');
  const [done, setDone] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const submit = (e: SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    setError(null);
    api.post('/auth/password-reset', { token, password }).then(() => {
      setDone(true);
    }, setError);
  };
  return (
    <section className="card" aria-labelledby="reset-h">
      <h2 id="reset-h">{t('account.resetTitle')}</h2>
      {done ? (
        <>
          <SuccessAlert message={t('account.resetDone')} />
          <a href="#/">{t('account.backToSignIn')}</a>
        </>
      ) : (
        <form className="form" onSubmit={submit}>
          <Field
            label={t('account.newPassword')}
            htmlFor="reset-pw"
            hint={t('account.passwordHint')}
          >
            <input
              id="reset-pw"
              type="password"
              autoComplete="new-password"
              minLength={12}
              required
              value={password}
              onChange={(e) => {
                setPassword(e.target.value);
              }}
            />
          </Field>
          {error !== null && <ErrorAlert error={error} />}
          <button type="submit">{t('account.setPassword')}</button>
        </form>
      )}
    </section>
  );
}

/** `#/verify-email?token=…` — confirms the address once, then offers to continue. */
export function VerifyEmailPage({ token, onVerified }: { token: string; onVerified: () => void }) {
  const { t } = useTranslation();
  const [state, setState] = useState<
    { kind: 'pending' } | { kind: 'done' } | { kind: 'error'; error: unknown }
  >({
    kind: 'pending',
  });
  useEffect(() => {
    api.post('/auth/email/verify', { token }).then(
      () => {
        setState({ kind: 'done' });
        onVerified();
      },
      (error: unknown) => {
        setState({ kind: 'error', error });
      },
    );
    // Run once per token.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);
  return (
    <section className="card" aria-labelledby="verify-h" aria-busy={state.kind === 'pending'}>
      <h2 id="verify-h">{t('account.verifyTitle')}</h2>
      {state.kind === 'pending' ? (
        <p>{t('common.loading')}</p>
      ) : state.kind === 'done' ? (
        <SuccessAlert message={t('account.verified')} />
      ) : (
        <ErrorAlert error={state.error} />
      )}
      <a href="#/">{t('account.continue')}</a>
    </section>
  );
}

/** `#/invite?token=…` — shows the invitation; signed-in users can accept it. */
export function InvitePage({ token, signedIn }: { token: string; signedIn: boolean }) {
  const { t } = useTranslation();
  const [preview, setPreview] = useState<InvitationPreview | null>(null);
  const [error, setError] = useState<unknown>(null);
  useEffect(() => {
    api.post<InvitationPreview>('/invitations/preview', { token }).then(setPreview, setError);
  }, [token]);
  const accept = () => {
    setError(null);
    api.post<{ companyId: string }>('/invitations/accept', { token }).then((r) => {
      navigate(`/c/${r.companyId}/overview`);
      window.location.reload();
    }, setError);
  };
  return (
    <section className="card" aria-labelledby="invite-h">
      <h2 id="invite-h">{t('account.inviteTitle')}</h2>
      {preview && (
        <p>
          {t('account.inviteText', {
            company: preview.companyName,
            role: t(`roles.${preview.role}`),
          })}
        </p>
      )}
      {error !== null && <ErrorAlert error={error} />}
      {preview &&
        (signedIn ? (
          <button type="button" onClick={accept}>
            {t('account.acceptInvite')}
          </button>
        ) : (
          <p className="muted">{t('account.signInToAccept', { email: preview.email })}</p>
        ))}
    </section>
  );
}
