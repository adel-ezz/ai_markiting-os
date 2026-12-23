import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { IMAGE_SIZES, type ImageSize } from '@amos/shared';
import { api } from '../../lib/api-client';
import { useAsync } from '../../lib/use-async';
import { Badge, Card, ErrorAlert, Field, MockBadge, PageHeader } from '../../ui';
import { resourcesApi } from '../resources/resources-api';

interface Result {
  provider: string;
  mock: boolean;
  assets: { id: string; originalName: string }[];
  rejected: { index: number; code: string }[];
}

export function ImageStudio({ companyId, canWrite }: { companyId: string; canWrite: boolean }) {
  const { t } = useTranslation();
  const templates = useAsync(
    () =>
      resourcesApi(companyId, 'design_template')
        .list('active')
        .then((r) => r.data),
    [companyId],
  );
  const [prompt, setPrompt] = useState('');
  const [size, setSize] = useState<ImageSize>('1080x1080');
  const [count, setCount] = useState(1);
  const [templateId, setTemplateId] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [result, setResult] = useState<Result | null>(null);
  return (
    <div>
      <PageHeader title={t('creative.imagesTitle')} subtitle={t('creative.imagesHint')} />
      {canWrite && (
        <Card>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              setBusy(true);
              setError(null);
              api
                .post<Result>(`/companies/${companyId}/creative/images/generate`, {
                  prompt,
                  size,
                  count,
                  ...(templateId ? { templateId } : {}),
                })
                .then(setResult, setError)
                .finally(() => {
                  setBusy(false);
                });
            }}
          >
            <Field label={t('creative.prompt')} htmlFor="image-prompt">
              <textarea
                id="image-prompt"
                rows={3}
                required
                minLength={3}
                value={prompt}
                onChange={(e) => {
                  setPrompt(e.target.value);
                }}
              />
            </Field>
            <div className="grid-3">
              <Field label={t('creative.size')} htmlFor="image-size">
                <select
                  id="image-size"
                  value={size}
                  disabled={templateId !== ''}
                  onChange={(e) => {
                    setSize(e.target.value as ImageSize);
                  }}
                >
                  {IMAGE_SIZES.map((s) => (
                    <option key={s} value={s}>
                      {s}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label={t('creative.count')} htmlFor="image-count">
                <input
                  id="image-count"
                  type="number"
                  min={1}
                  max={4}
                  value={count}
                  onChange={(e) => {
                    setCount(Number(e.target.value));
                  }}
                />
              </Field>
              <Field label={t('creative.template')} htmlFor="image-template">
                <select
                  id="image-template"
                  value={templateId}
                  onChange={(e) => {
                    setTemplateId(e.target.value);
                  }}
                >
                  <option value="">{t('creative.noTemplate')}</option>
                  {templates.state.status === 'ready' &&
                    templates.state.data.map((tpl) => (
                      <option key={tpl.id} value={tpl.id}>
                        {tpl.name}
                      </option>
                    ))}
                </select>
              </Field>
            </div>
            <div className="form-actions">
              <button type="submit" disabled={busy || prompt.trim().length < 3}>
                {busy ? t('research.generating') : t('creative.generateImages')}
              </button>
            </div>
          </form>
          {error !== null && <ErrorAlert error={error} />}
        </Card>
      )}
      {result && (
        <Card title={t('creative.results')}>
          <div data-testid="image-results" aria-live="polite">
            {result.mock && <MockBadge />}
            <div className="asset-grid">
              {result.assets.map((a) => (
                <figure key={a.id} className="asset">
                  <img
                    src={`/api/v1/companies/${companyId}/assets/${a.id}/content?inline=1`}
                    alt={t('creative.generatedAlt')}
                  />
                  <figcaption className="muted">{a.originalName}</figcaption>
                </figure>
              ))}
            </div>
            {result.rejected.map((r) => (
              <p key={r.index}>
                <Badge tone="danger">{t(`errors.${r.code}`, { defaultValue: r.code })}</Badge>
              </p>
            ))}
          </div>
        </Card>
      )}
    </div>
  );
}
