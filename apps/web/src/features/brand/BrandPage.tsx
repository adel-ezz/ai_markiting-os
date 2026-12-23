import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { BrandCheckResult } from '@amos/shared';
import { api } from '../../lib/api-client';
import { Badge, Card, ErrorAlert } from '../../ui';
import { SingletonPage } from '../resources/SingletonPage';

export function BrandCheckPanel({ companyId }: { companyId: string }) {
  const { t } = useTranslation();
  const [text, setText] = useState('');
  const [result, setResult] = useState<BrandCheckResult | null>(null);
  const [error, setError] = useState<unknown>(null);
  return (
    <Card title={t('brand.checkTitle')}>
      <p className="muted">{t('brand.checkHint')}</p>
      <label htmlFor="brand-check-text" className="sr-only">
        {t('brand.checkTitle')}
      </label>
      <textarea
        id="brand-check-text"
        rows={6}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
        }}
      />
      <div className="form-actions">
        <button
          type="button"
          disabled={!text.trim()}
          onClick={() => {
            setError(null);
            api
              .post<BrandCheckResult>(`/companies/${companyId}/brand/check`, { text })
              .then(setResult, setError);
          }}
        >
          {t('brand.check')}
        </button>
      </div>
      {error !== null && <ErrorAlert error={error} />}
      {result && (
        <div data-testid="brand-result" aria-live="polite">
          <p>
            <Badge tone={result.compliant ? 'ok' : 'danger'}>
              {result.compliant ? t('brand.compliant') : t('brand.nonCompliant')}
            </Badge>{' '}
            {t('brand.score', { score: result.score })}
          </p>
          <ul className="issues">
            {result.issues.map((i, n) => (
              <li key={n}>
                <Badge tone={i.severity === 'error' ? 'danger' : 'warn'}>
                  {t(`severity.${i.severity}`)}
                </Badge>{' '}
                {t(`brand.issues.${i.code}`, { term: i.term ?? '' })}
              </li>
            ))}
          </ul>
        </div>
      )}
    </Card>
  );
}

export function BrandPage({ companyId, canWrite }: { companyId: string; canWrite: boolean }) {
  return (
    <SingletonPage
      companyId={companyId}
      kind="brand_kit"
      canWrite={canWrite}
      aside={<BrandCheckPanel companyId={companyId} />}
    />
  );
}
