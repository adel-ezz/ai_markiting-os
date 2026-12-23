import { useState, type SubmitEvent } from 'react';
import { useTranslation } from 'react-i18next';
import type { AdAppView, AdPlatform } from '@amos/shared';
import { api } from '../../lib/api-client';
import { useAsync } from '../../lib/use-async';
import { AsyncView, Badge, Card, ErrorAlert, Field, MockBadge, SuccessAlert } from '../../ui';

/**
 * Platform administrators: developer-app credentials per ad platform (ADR-0028). Secrets are
 * write-only: the API returns only whether one is stored.
 */
export function AdAppsCard() {
  const { t } = useTranslation();
  const apps = useAsync(() => api.get<{ data: AdAppView[] }>('/admin/ad-apps'), []);
  const [editing, setEditing] = useState<AdPlatform | ''>('');
  const [notice, setNotice] = useState('');
  return (
    <Card title={t('adApps.title')}>
      <p className="muted">{t('adApps.hint')}</p>
      {notice && <SuccessAlert message={notice} />}
      <AsyncView state={apps.state} onRetry={apps.reload}>
        {(d) => (
          <ul className="plain-list" data-testid="ad-apps">
            {d.data.map((a) => (
              <li key={a.platform}>
                <strong>{t(`integrations.platform.${a.platform}`)}</strong>{' '}
                {a.enabled ? <Badge tone="warn">{t('ads.liveUnverified')}</Badge> : <MockBadge />}{' '}
                <Badge tone={a.configured ? 'ok' : 'neutral'}>
                  {t(a.configured ? 'adApps.configured' : 'adApps.notConfigured')}
                </Badge>
                <div className="small muted">
                  {t('adApps.capabilities')}:{' '}
                  {(['leads', 'createAdSet', 'createAd'] as const)
                    .map((k) =>
                      a.capabilities[k]
                        ? t(`adApps.cap.${k}`)
                        : t('adApps.notSupported', { what: t(`adApps.cap.${k}`) }),
                    )
                    .join(' · ')}
                </div>
                <button
                  type="button"
                  className="btn-secondary"
                  aria-expanded={editing === a.platform}
                  onClick={() => {
                    setNotice('');
                    setEditing(editing === a.platform ? '' : a.platform);
                  }}
                >
                  {t('adApps.edit', { platform: t(`integrations.platform.${a.platform}`) })}
                </button>
                {editing === a.platform && (
                  <AppForm
                    app={a}
                    onSaved={() => {
                      setEditing('');
                      setNotice(t('adApps.saved'));
                      apps.reload();
                    }}
                  />
                )}
              </li>
            ))}
          </ul>
        )}
      </AsyncView>
    </Card>
  );
}

function AppForm({ app, onSaved }: { app: AdAppView; onSaved: () => void }) {
  const { t } = useTranslation();
  const [enabled, setEnabled] = useState(app.enabled);
  const [clientId, setClientId] = useState(app.clientId);
  const [clientSecret, setSecret] = useState('');
  const [apiVersion, setVersion] = useState(app.apiVersion || app.defaultApiVersion);
  const [developerToken, setDevToken] = useState('');
  const [loginCustomerId, setLogin] = useState(app.loginCustomerId);
  const [error, setError] = useState<unknown>(null);
  const google = app.platform === 'google';
  const id = (k: string) => `app-${app.platform}-${k}`;
  const submit = (e: SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    setError(null);
    api
      .put(`/admin/ad-apps/${app.platform}`, {
        enabled,
        clientId,
        apiVersion,
        ...(clientSecret ? { clientSecret } : {}),
        ...(google && developerToken ? { developerToken } : {}),
        ...(google ? { loginCustomerId } : {}),
      })
      .then(onSaved, setError);
  };
  return (
    <form onSubmit={submit} autoComplete="off">
      {error !== null && <ErrorAlert error={error} />}
      <div className="grid-2">
        <Field label={t('adApps.clientId')} htmlFor={id('client')}>
          <input
            id={id('client')}
            required
            maxLength={200}
            dir="ltr"
            value={clientId}
            onChange={(e) => {
              setClientId(e.target.value);
            }}
          />
        </Field>
        <Field
          label={t('adApps.clientSecret')}
          {...(app.hasClientSecret ? { hint: t('adApps.secretKept') } : {})}
          htmlFor={id('secret')}
        >
          <input
            id={id('secret')}
            type="password"
            minLength={8}
            maxLength={500}
            required={!app.hasClientSecret}
            dir="ltr"
            value={clientSecret}
            onChange={(e) => {
              setSecret(e.target.value);
            }}
          />
        </Field>
        <Field
          label={t('adApps.apiVersion')}
          hint={t('adApps.defaultVersion', { version: app.defaultApiVersion })}
          htmlFor={id('version')}
        >
          <input
            id={id('version')}
            required
            dir="ltr"
            value={apiVersion}
            onChange={(e) => {
              setVersion(e.target.value);
            }}
          />
        </Field>
        {google && (
          <>
            <Field
              label={t('adApps.developerToken')}
              {...(app.hasDeveloperToken ? { hint: t('adApps.secretKept') } : {})}
              htmlFor={id('dev')}
            >
              <input
                id={id('dev')}
                type="password"
                minLength={8}
                maxLength={200}
                dir="ltr"
                value={developerToken}
                onChange={(e) => {
                  setDevToken(e.target.value);
                }}
              />
            </Field>
            <Field label={t('adApps.loginCustomerId')} htmlFor={id('login')}>
              <input
                id={id('login')}
                dir="ltr"
                placeholder="123-456-7890"
                value={loginCustomerId}
                onChange={(e) => {
                  setLogin(e.target.value);
                }}
              />
            </Field>
          </>
        )}
      </div>
      <label>
        <input
          type="checkbox"
          checked={enabled}
          onChange={(e) => {
            setEnabled(e.target.checked);
          }}
        />{' '}
        {t('adApps.enabled')}
      </label>{' '}
      <button type="submit" className="btn-primary">
        {t('common.save')}
      </button>
    </form>
  );
}
