import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../../lib/api-client';
import { useAsync } from '../../lib/use-async';
import {
  AsyncView,
  Badge,
  ConfirmButton,
  EmptyState,
  ErrorAlert,
  PageHeader,
  formatDate,
} from '../../ui';

export interface Asset {
  id: string;
  filename: string;
  mimeType: string;
  category: string;
  sizeBytes: number;
  scanStatus: 'clean' | 'unscanned';
  source: 'upload' | 'generated';
  tags: string[];
  createdAt: string;
}

const ACCEPT =
  'image/png,image/jpeg,image/gif,image/webp,application/pdf,video/mp4,video/quicktime,video/webm,audio/mpeg,audio/wav,audio/mp4,font/woff,font/woff2,font/ttf,font/otf';

export function AssetsPage({ companyId, canWrite }: { companyId: string; canWrite: boolean }) {
  const { t, i18n } = useTranslation();
  const base = `/companies/${companyId}/assets`;
  const { state, reload } = useAsync(
    () => api.get<{ data: Asset[] }>(base).then((r) => r.data),
    [companyId],
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [tags, setTags] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);

  const upload = (files: FileList | null) => {
    if (!files?.length) return;
    setBusy(true);
    setError(null);
    const uploads = Array.from(files).map((f) => {
      const form = new FormData();
      form.append('file', f);
      if (tags.trim()) form.append('tags', tags);
      return api.upload<Asset>(base, form);
    });
    Promise.all(uploads)
      .then(() => {
        if (fileRef.current) fileRef.current.value = '';
        reload();
      })
      .catch(setError)
      .finally(() => {
        setBusy(false);
      });
  };

  return (
    <div>
      <PageHeader title={t('assets.title')} subtitle={t('assets.subtitle')} />
      {canWrite && (
        <div
          className="dropzone"
          onDragOver={(e) => {
            e.preventDefault();
          }}
          onDrop={(e) => {
            e.preventDefault();
            upload(e.dataTransfer.files);
          }}
        >
          <label htmlFor="asset-file">{t('assets.drop')}</label>
          <input
            id="asset-file"
            ref={fileRef}
            type="file"
            multiple
            accept={ACCEPT}
            disabled={busy}
            onChange={(e) => {
              upload(e.target.files);
            }}
          />
          <label htmlFor="asset-tags">{t('assets.tags')}</label>
          <input
            id="asset-tags"
            value={tags}
            placeholder={t('assets.tagsHint')}
            onChange={(e) => {
              setTags(e.target.value);
            }}
          />
          {busy && <p role="status">{t('assets.uploading')}</p>}
          <small className="muted">{t('assets.allowed')}</small>
        </div>
      )}
      {error !== null && <ErrorAlert error={error} />}
      <AsyncView state={state} onRetry={reload}>
        {(rows) =>
          rows.length === 0 ? (
            <EmptyState message={t('assets.empty')} />
          ) : (
            <ul className="asset-grid" data-testid="asset-grid">
              {rows.map((a) => (
                <li key={a.id} className="asset">
                  {a.category === 'image' ? (
                    <img
                      src={`/api/v1${base}/${a.id}/content?inline=1`}
                      alt={a.filename}
                      loading="lazy"
                    />
                  ) : (
                    <div className="asset-icon" aria-hidden="true">
                      {a.category.toUpperCase()}
                    </div>
                  )}
                  <div className="asset-meta">
                    <strong title={a.filename}>{a.filename}</strong>
                    <span className="muted">
                      {(a.sizeBytes / 1024).toFixed(0)} KB ·{' '}
                      {formatDate(a.createdAt, i18n.language)}
                    </span>
                    <span>
                      <Badge tone={a.scanStatus === 'clean' ? 'ok' : 'warn'}>
                        {t(`assets.scan.${a.scanStatus}`)}
                      </Badge>{' '}
                      {a.source === 'generated' && (
                        <Badge tone="info">{t('assets.generated')}</Badge>
                      )}
                    </span>
                    {a.tags.length > 0 && <span className="muted">{a.tags.join(', ')}</span>}
                  </div>
                  <div className="row-actions">
                    <a className="btn-secondary" href={`/api/v1${base}/${a.id}/content`}>
                      {t('assets.download')}
                    </a>
                    {canWrite && (
                      <ConfirmButton
                        label={t('common.delete')}
                        confirm={t('common.confirmDelete', { item: a.filename })}
                        onConfirm={() => {
                          api.del(`${base}/${a.id}`).then(reload, setError);
                        }}
                      />
                    )}
                  </div>
                </li>
              ))}
            </ul>
          )
        }
      </AsyncView>
    </div>
  );
}
