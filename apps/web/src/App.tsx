import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { SUPPORTED_LOCALES, isSupportedLocale, type SessionResponse } from '@amos/shared';
import { SystemStatus } from './features/system/SystemStatus';
import { LoginForm } from './features/auth/LoginForm';
import { CompaniesPanel } from './features/companies/CompaniesPanel';
import { authApi, companiesApi, setCsrfToken, type CompanySummary } from './lib/api-client';
import { hashRoute, navigate, useHashPath } from './lib/router';
import { AccountPage } from './features/account/AccountPage';
import { OAuthConsentPage } from './features/oauth/OAuthConsentPage';
import { AdminPage } from './features/governance/AdminPage';
import { LicenseBanner } from './features/licensing/License';
import { InvitePage, ResetPasswordPage, VerifyEmailPage } from './features/account/TokenPages';
import { api } from './lib/api-client';
import { useAsync } from './lib/use-async';
import { AsyncView } from './ui';
import { Workspace } from './features/workspace/Workspace';

type AuthState =
  { kind: 'checking' } | { kind: 'anonymous' } | { kind: 'signed-in'; session: SessionResponse };

export function App() {
  const { t, i18n } = useTranslation();
  const [auth, setAuth] = useState<AuthState>({ kind: 'checking' });
  useHashPath(); // re-render on navigation
  const route = hashRoute();
  const token = route.query.get('token') ?? '';

  const signedIn = (session: SessionResponse) => {
    setCsrfToken(session.csrfToken);
    setAuth({ kind: 'signed-in', session });
  };

  const refresh = () => {
    authApi
      .session()
      .then(signedIn)
      .catch(() => {
        setAuth({ kind: 'anonymous' });
      });
  };
  useEffect(refresh, []);

  const signOut = () => {
    void authApi.logout().finally(() => {
      setCsrfToken(null);
      window.location.hash = '/';
      setAuth({ kind: 'anonymous' });
    });
  };

  return (
    <div className="shell">
      <a className="skip-link" href="#main">
        {t('common.skipToContent')}
      </a>
      <header className="header">
        <div>
          <h1>
            <a href="#/">{t('app.title')}</a>
          </h1>
          <p className="muted">{t('app.tagline')}</p>
        </div>
        <div className="toolbar">
          <label className="lang">
            <span>{t('language.label')}</span>
            <select
              value={i18n.language}
              onChange={(e) => {
                if (isSupportedLocale(e.target.value)) void i18n.changeLanguage(e.target.value);
              }}
            >
              {SUPPORTED_LOCALES.map((l) => (
                <option key={l} value={l}>
                  {t(`language.${l}`)}
                </option>
              ))}
            </select>
          </label>
          {auth.kind === 'signed-in' && (
            <>
              {auth.session.user.isPlatformAdmin && <a href="#/admin">{t('admin.title')}</a>}
              <a href="#/account" data-testid="current-user">
                {auth.session.user.displayName}
              </a>
              <button type="button" onClick={signOut}>
                {t('auth.signOut')}
              </button>
            </>
          )}
        </div>
      </header>
      <main id="main">
        {route.name === 'reset' ? (
          <ResetPasswordPage token={token} />
        ) : route.name === 'verify-email' ? (
          <VerifyEmailPage token={token} onVerified={refresh} />
        ) : (
          <>
            {route.name === 'invite' && (
              <InvitePage token={token} signedIn={auth.kind === 'signed-in'} />
            )}
            {auth.kind === 'anonymous' && <LoginForm onSignedIn={signedIn} />}
            {auth.kind === 'signed-in' && <LicenseBanner />}
            {auth.kind === 'signed-in' && !auth.session.user.emailVerified && <VerifyBanner />}
            {auth.kind === 'signed-in' &&
              route.name !== 'invite' &&
              (route.name === 'account' ? (
                <AccountPage session={auth.session} onChanged={refresh} />
              ) : route.name === 'oauth' ? (
                <OAuthConsentPage query={route.query} />
              ) : route.name === 'admin' && auth.session.user.isPlatformAdmin ? (
                <AdminPage />
              ) : (
                <SignedIn />
              ))}
          </>
        )}
      </main>
      <footer className="footer">
        <SystemStatus />
      </footer>
    </div>
  );
}

/** Routes: `#/` company list, `#/c/<companyId>/<section>/...` company workspace. */
function SignedIn() {
  const path = useHashPath();
  const { state, reload } = useAsync(() => companiesApi.list().then((r) => r.data), []);
  const [created, setCreated] = useState<CompanySummary[]>([]);
  const companyId = path[0] === 'c' ? path[1] : undefined;
  return (
    <AsyncView state={state} onRetry={reload}>
      {(loaded: CompanySummary[]) => {
        const companies = [...loaded, ...created.filter((c) => !loaded.some((l) => l.id === c.id))];
        const company = companies.find((c) => c.id === companyId);
        return company ? (
          <Workspace company={company} path={path.slice(2)} />
        ) : (
          <CompaniesPanel
            companies={companies}
            onCreated={(c) => {
              setCreated((x) => [...x, c]);
              // New customers go straight into guided onboarding (Phase 18).
              navigate(`/c/${c.id}/onboarding`);
            }}
          />
        );
      }}
    </AsyncView>
  );
}

/** PP-03: company data stays locked until the address is confirmed. */
function VerifyBanner() {
  const { t } = useTranslation();
  const [sent, setSent] = useState(false);
  return (
    <div className="banner warn" role="status">
      <span>{t('account.verifyBanner')}</span>{' '}
      {sent ? (
        <span>{t('account.verificationSent')}</span>
      ) : (
        <button
          type="button"
          className="btn-secondary"
          onClick={() => {
            void api.post('/auth/email/send-verification').then(() => {
              setSent(true);
            });
          }}
        >
          {t('account.resendVerification')}
        </button>
      )}
    </div>
  );
}
