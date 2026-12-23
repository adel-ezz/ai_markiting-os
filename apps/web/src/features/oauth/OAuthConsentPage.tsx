import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { OAuthAuthorizeParams, OAuthConsentPreview } from '@amos/shared';
import { api } from '../../lib/api-client';
import { Badge, Card, ErrorAlert, Loading, PageHeader } from '../../ui';

const KEYS = [
  'response_type',
  'client_id',
  'redirect_uri',
  'code_challenge',
  'code_challenge_method',
  'scope',
  'state',
  'resource',
] as const;

function paramsFrom(search: string): OAuthAuthorizeParams {
  const query = new URLSearchParams(search);
  return Object.fromEntries(
    KEYS.flatMap((k) => {
      const v = query.get(k);
      return v === null ? [] : [[k, v]];
    }),
  ) as OAuthAuthorizeParams;
}

/**
 * `#/oauth/consent?…` — a signed-in member approves or denies an external MCP client's request
 * (PP-13). The server re-validates every parameter; this page only shows what will be granted.
 */
export function OAuthConsentPage({ query }: { query: URLSearchParams }) {
  const { t } = useTranslation();
  const key = query.toString();
  const params = paramsFrom(key);
  const [preview, setPreview] = useState<OAuthConsentPreview | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api
      .post<OAuthConsentPreview>('/oauth/consent/preview', { params: paramsFrom(key) })
      .then(setPreview, setError);
  }, [key]);

  const decide = (decision: 'approve' | 'deny') => {
    setBusy(true);
    api.post<{ redirectTo: string }>('/oauth/consent', { params, decision }).then(
      (r) => {
        window.location.assign(r.redirectTo);
      },
      (err: unknown) => {
        setBusy(false);
        setError(err);
      },
    );
  };

  return (
    <div>
      <PageHeader title={t('oauth.title')} subtitle={t('oauth.subtitle')} />
      <Card>
        {error !== null && <ErrorAlert error={error} />}
        {!preview && error === null && <Loading />}
        {preview && (
          <div data-testid="oauth-consent">
            <p>
              {t('oauth.request', {
                client: preview.clientName,
                company: preview.companyName,
              })}
            </p>
            <dl className="stats">
              <div>
                <dt>{t('oauth.client')}</dt>
                <dd>
                  {preview.clientName} <span className="mono">{preview.clientId}</span>
                </dd>
              </div>
              <div>
                <dt>{t('oauth.redirect')}</dt>
                <dd className="mono">{preview.redirectHost}</dd>
              </div>
            </dl>
            <h3>{t('oauth.permissions')}</h3>
            <ul>
              {preview.scopes.map((s) => (
                <li key={s}>
                  <Badge tone={s === 'mcp:tools:write' ? 'warn' : 'info'}>{s}</Badge>{' '}
                  {t(`oauth.scope.${s === 'mcp:tools:write' ? 'write' : 'read'}`)}
                </li>
              ))}
            </ul>
            <p className="muted">{t('oauth.note')}</p>
            <div className="form-actions">
              <button
                type="button"
                disabled={busy}
                onClick={() => {
                  decide('approve');
                }}
              >
                {t('oauth.approve')}
              </button>
              <button
                type="button"
                className="btn-secondary"
                disabled={busy}
                onClick={() => {
                  decide('deny');
                }}
              >
                {t('oauth.deny')}
              </button>
            </div>
          </div>
        )}
      </Card>
    </div>
  );
}
