import { useTranslation } from 'react-i18next';
import type { LicenseStatus } from '@amos/shared';
import { api } from '../../lib/api-client';
import { useAsync } from '../../lib/use-async';
import { AsyncView, Badge, Card, formatDate } from '../../ui';

type BannerStatus = Pick<LicenseStatus, 'state' | 'expiresAt' | 'graceEndsAt'>;

/** Shown to every signed-in user while the license is in grace, expired or invalid. */
export function LicenseBanner() {
  const { t, i18n } = useTranslation();
  const status = useAsync(() => api.get<BannerStatus>('/license/status'), []);
  if (status.state.status !== 'ready') return null;
  const s = status.state.data;
  if (s.state === 'valid' || s.state === 'development') return null;
  const date = s.graceEndsAt ? formatDate(s.graceEndsAt, i18n.language) : '';
  return (
    <div
      className={`banner ${s.state === 'grace' ? 'warn' : 'danger'}`}
      role={s.state === 'grace' ? 'status' : 'alert'}
      data-testid="license-banner"
    >
      {t(`license.banner.${s.state}`, { date })}
    </div>
  );
}

const TONE = {
  valid: 'ok',
  development: 'info',
  grace: 'warn',
  expired: 'danger',
  invalid: 'danger',
} as const;

/** Platform admin view: state, licensee, limits against usage, features. */
export function LicenseCard() {
  const { t, i18n } = useTranslation();
  const status = useAsync(() => api.get<LicenseStatus>('/license'), []);
  return (
    <Card title={t('license.title')}>
      <AsyncView state={status.state} onRetry={status.reload}>
        {(s) => (
          <div data-testid="license-card">
            <p>
              <Badge tone={TONE[s.state]}>{t(`license.state.${s.state}`)}</Badge>{' '}
              {s.reason && <span className="small muted">{t(`license.reason.${s.reason}`)}</span>}
            </p>
            <dl className="stats">
              {s.licensee && (
                <div>
                  <dt>{t('license.licensee')}</dt>
                  <dd>
                    {s.licensee} ({t(`license.editions.${s.edition ?? 'starter'}`)})
                  </dd>
                </div>
              )}
              {s.expiresAt && (
                <div>
                  <dt>{t('license.expires')}</dt>
                  <dd>{formatDate(s.expiresAt, i18n.language)}</dd>
                </div>
              )}
              <div>
                <dt>{t('license.companies')}</dt>
                <dd>
                  {s.usage?.companies ?? 0} / {s.limits.maxCompanies ?? t('license.unlimited')}
                </dd>
              </div>
              <div>
                <dt>{t('license.users')}</dt>
                <dd>
                  {s.usage?.users ?? 0} / {s.limits.maxUsers ?? t('license.unlimited')}
                </dd>
              </div>
              <div>
                <dt>{t('license.features')}</dt>
                <dd>
                  {s.features.length === 0
                    ? t('license.noFeatures')
                    : s.features.map((f) => t(`license.feature.${f}`)).join(', ')}
                </dd>
              </div>
            </dl>
            <p className="small muted">{t('license.howTo')}</p>
          </div>
        )}
      </AsyncView>
    </Card>
  );
}
