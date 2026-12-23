import { useState, type SubmitEvent } from 'react';
import { useTranslation } from 'react-i18next';
import type { MfaChallengeResponse, SessionResponse } from '@amos/shared';
import { ApiError, api, authApi } from '../../lib/api-client';

type Mode = 'password' | 'forgot' | 'forgot-sent';

export function LoginForm({ onSignedIn }: { onSignedIn: (session: SessionResponse) => void }) {
  const { t } = useTranslation();
  const [mode, setMode] = useState<Mode>('password');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [challenge, setChallenge] = useState<MfaChallengeResponse | null>(null);
  const [code, setCode] = useState('');
  const [useRecovery, setUseRecovery] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const fail = (err: unknown) => {
    const c = err instanceof ApiError ? err.code : 'INTERNAL_ERROR';
    setError(t(`errors.${c}`, { defaultValue: t('errors.INTERNAL_ERROR') }));
  };
  const run = (p: Promise<void>) => {
    setBusy(true);
    setError(null);
    p.catch(fail).finally(() => {
      setBusy(false);
    });
  };

  const submit = (e: SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    if (mode === 'forgot') {
      run(
        api.post('/auth/password-reset/request', { email }).then(() => {
          setMode('forgot-sent');
        }),
      );
      return;
    }
    if (challenge) {
      run(
        authApi
          .mfaVerify({
            mfaToken: challenge.mfaToken,
            ...(useRecovery ? { recoveryCode: code } : { code: code.replace(/\s/g, '') }),
          })
          .then(onSignedIn),
      );
      return;
    }
    run(
      authApi.login({ email, password }).then((r) => {
        if ('mfaRequired' in r) setChallenge(r);
        else onSignedIn(r);
      }),
    );
  };

  const heading = challenge
    ? t('account.mfaStep')
    : mode === 'password'
      ? t('auth.signIn')
      : t('account.forgotTitle');

  return (
    <section className="card" aria-labelledby="login-heading">
      <h2 id="login-heading">{heading}</h2>
      {mode === 'forgot-sent' ? (
        <>
          <p role="status">{t('account.resetSent')}</p>
          <button
            type="button"
            className="btn-secondary"
            onClick={() => {
              setMode('password');
            }}
          >
            {t('account.backToSignIn')}
          </button>
        </>
      ) : (
        <form onSubmit={submit} className="form" noValidate>
          {!challenge && (
            <label>
              {t('auth.email')}
              <input
                type="email"
                autoComplete="username"
                dir="ltr"
                required
                value={email}
                onChange={(e) => {
                  setEmail(e.target.value);
                }}
              />
            </label>
          )}
          {!challenge && mode === 'password' && (
            <label>
              {t('auth.password')}
              <input
                type="password"
                autoComplete="current-password"
                required
                value={password}
                onChange={(e) => {
                  setPassword(e.target.value);
                }}
              />
            </label>
          )}
          {challenge && (
            <label>
              {useRecovery ? t('account.recoveryCode') : t('account.authCode')}
              <input
                inputMode={useRecovery ? 'text' : 'numeric'}
                autoComplete="one-time-code"
                dir="ltr"
                required
                value={code}
                onChange={(e) => {
                  setCode(e.target.value);
                }}
              />
            </label>
          )}
          {error && (
            <p role="alert" className="error">
              {error}
            </p>
          )}
          <button type="submit" disabled={busy}>
            {challenge
              ? t('account.verify')
              : mode === 'forgot'
                ? t('account.sendResetLink')
                : t('auth.signIn')}
          </button>
          {challenge ? (
            <button
              type="button"
              className="link-button"
              onClick={() => {
                setUseRecovery((v) => !v);
                setCode('');
              }}
            >
              {useRecovery ? t('account.useAuthCode') : t('account.useRecoveryCode')}
            </button>
          ) : (
            <button
              type="button"
              className="link-button"
              onClick={() => {
                setError(null);
                setMode(mode === 'password' ? 'forgot' : 'password');
              }}
            >
              {mode === 'password' ? t('account.forgotLink') : t('account.backToSignIn')}
            </button>
          )}
        </form>
      )}
    </section>
  );
}
