import { useTranslation } from 'react-i18next';
import type { AiReadiness } from '@amos/shared';
import { api } from '../../lib/api-client';
import { useAsync } from '../../lib/use-async';
import { AsyncView, Badge, Card, MockBadge } from '../../ui';

/** Local readiness checks per AI capability. Never states that a live call was verified. */
export function AiReadinessCard({ companyId }: { companyId: string }) {
  const { t } = useTranslation();
  const state = useAsync(
    () => api.get<AiReadiness>(`/companies/${companyId}/ai/readiness`),
    [companyId],
  );
  return (
    <Card title={t('aiReadiness.title')}>
      <p className="muted small">{t('aiReadiness.subtitle')}</p>
      <AsyncView state={state.state} onRetry={state.reload}>
        {(r) => (
          <div className="table-wrap">
            <table data-testid="ai-readiness">
              <thead>
                <tr>
                  <th scope="col">{t('aiReadiness.capability')}</th>
                  <th scope="col">{t('aiReadiness.provider')}</th>
                  <th scope="col">{t('aiReadiness.status')}</th>
                  <th scope="col">{t('aiReadiness.issues')}</th>
                </tr>
              </thead>
              <tbody>
                {r.capabilities.map((c) => (
                  <tr key={c.capability}>
                    <th scope="row">{t(`aiReadiness.cap.${c.capability}`)}</th>
                    <td>
                      {c.provider} · {c.model} {c.mock && <MockBadge />}
                    </td>
                    <td>
                      <Badge tone={c.ready ? 'ok' : 'warn'}>
                        {c.ready ? t('aiReadiness.ready') : t('aiReadiness.notReady')}
                      </Badge>
                    </td>
                    <td>
                      {c.issues.length
                        ? c.issues.map((i) => t(`aiReadiness.issue.${i}`)).join(' · ')
                        : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="muted small">
              {t('aiReadiness.available', {
                text: r.available.text.join(', ') || '—',
                image: r.available.image.join(', ') || '—',
                video: r.available.video.join(', ') || '—',
              })}
            </p>
          </div>
        )}
      </AsyncView>
    </Card>
  );
}
