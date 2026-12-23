import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  CHANNELS,
  COPY_FORMATS,
  copyLimit,
  type Channel,
  type CopyFormat,
  type ResourceRecord,
} from '@amos/shared';
import { api } from '../../lib/api-client';
import { Badge, Card, ErrorAlert, Field, MockBadge, SuccessAlert } from '../../ui';
import { useAsync } from '../../lib/use-async';
import { ResourceListPage } from '../resources/ResourceListPage';
import { resourcesApi } from '../resources/resources-api';

interface Variant {
  text: string;
  length: number;
  withinLimit: boolean;
  brand: { compliant: boolean; score: number; issues: { code: string; term?: string }[] } | null;
}

function CopyGenerator({ companyId, onCreated }: { companyId: string; onCreated: () => void }) {
  const { t } = useTranslation();
  const [name, setName] = useState('');
  const [channel, setChannel] = useState<Channel>('meta');
  const [format, setFormat] = useState<CopyFormat>('primary_text');
  const [language, setLanguage] = useState<'en' | 'ar'>('en');
  const [variants, setVariants] = useState(3);
  const [brief, setBrief] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  return (
    <Card title={t('creative.copyTitle')}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          setBusy(true);
          setError(null);
          api
            .post<ResourceRecord>(`/companies/${companyId}/creative/copy/generate`, {
              name,
              channel,
              format,
              language,
              variants,
              brief,
            })
            .then(() => {
              setName('');
              onCreated();
            }, setError)
            .finally(() => {
              setBusy(false);
            });
        }}
      >
        <div className="grid-2">
          <Field label={t('common.name')} htmlFor="copy-name">
            <input
              id="copy-name"
              required
              minLength={2}
              value={name}
              onChange={(e) => {
                setName(e.target.value);
              }}
            />
          </Field>
          <Field label={t('creative.channel')} htmlFor="copy-channel">
            <select
              id="copy-channel"
              value={channel}
              onChange={(e) => {
                setChannel(e.target.value as Channel);
              }}
            >
              {CHANNELS.map((c) => (
                <option key={c} value={c}>
                  {t(`channels.${c}`)}
                </option>
              ))}
            </select>
          </Field>
          <Field
            label={t('creative.format')}
            htmlFor="copy-format"
            hint={t('creative.limit', { n: copyLimit(channel, format) })}
          >
            <select
              id="copy-format"
              value={format}
              onChange={(e) => {
                setFormat(e.target.value as CopyFormat);
              }}
            >
              {COPY_FORMATS.map((f) => (
                <option key={f} value={f}>
                  {t(`creative.formats.${f}`)}
                </option>
              ))}
            </select>
          </Field>
          <Field label={t('creative.language')} htmlFor="copy-language">
            <select
              id="copy-language"
              value={language}
              onChange={(e) => {
                setLanguage(e.target.value as 'en' | 'ar');
              }}
            >
              <option value="en">English</option>
              <option value="ar">العربية</option>
            </select>
          </Field>
          <Field label={t('creative.variants')} htmlFor="copy-variants">
            <input
              id="copy-variants"
              type="number"
              min={1}
              max={5}
              value={variants}
              onChange={(e) => {
                setVariants(Number(e.target.value));
              }}
            />
          </Field>
        </div>
        <Field label={t('creative.brief')} htmlFor="copy-brief">
          <textarea
            id="copy-brief"
            rows={4}
            required
            minLength={10}
            value={brief}
            onChange={(e) => {
              setBrief(e.target.value);
            }}
          />
        </Field>
        <div className="form-actions">
          <button
            type="submit"
            disabled={busy || name.trim().length < 2 || brief.trim().length < 10}
          >
            {busy ? t('research.generating') : t('creative.generateCopy')}
          </button>
        </div>
      </form>
      {error !== null && <ErrorAlert error={error} />}
    </Card>
  );
}

function CopySetView({
  companyId,
  set,
  canWrite,
  onClose,
}: {
  companyId: string;
  set: ResourceRecord;
  canWrite: boolean;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const [done, setDone] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [imageAssetId, setImage] = useState('');
  const [videoProjectId, setVideo] = useState('');
  const media = useAsync(
    () =>
      Promise.all([
        api
          .get<{ data: { id: string; originalName: string; category: string }[] }>(
            `/companies/${companyId}/assets?category=image`,
          )
          .then((r) => r.data)
          .catch(() => []),
        resourcesApi(companyId, 'video_project')
          .list('rendered')
          .then((r) => r.data),
      ]),
    [companyId],
  );
  const d = set.data as {
    limit: number;
    variants: Variant[];
    generatedBy: { mock: boolean } | null;
  };
  return (
    <Card
      title={set.name}
      actions={
        <button type="button" className="btn-secondary" onClick={onClose}>
          {t('common.close')}
        </button>
      }
    >
      <div data-testid="copy-variants">
        {d.generatedBy?.mock && <MockBadge />}
        {done && <SuccessAlert message={t('creative.composed', { name: done })} />}
        {error !== null && <ErrorAlert error={error} />}
        {canWrite && media.state.status === 'ready' && (
          <div className="grid-2">
            <Field label={t('creative.attachImage')} htmlFor="compose-image">
              <select
                id="compose-image"
                value={imageAssetId}
                onChange={(e) => {
                  setImage(e.target.value);
                }}
              >
                <option value="">{t('creative.none')}</option>
                {media.state.data[0].map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.originalName}
                  </option>
                ))}
              </select>
            </Field>
            <Field label={t('creative.attachVideo')} htmlFor="compose-video">
              <select
                id="compose-video"
                value={videoProjectId}
                onChange={(e) => {
                  setVideo(e.target.value);
                }}
              >
                <option value="">{t('creative.none')}</option>
                {media.state.data[1].map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.name}
                  </option>
                ))}
              </select>
            </Field>
          </div>
        )}
        <ol className="variants">
          {d.variants.map((v, i) => (
            <li key={i} className="variant">
              <p className="prewrap">{v.text}</p>
              <p>
                <Badge tone={v.withinLimit ? 'ok' : 'warn'}>
                  {t('creative.length', { n: v.length, max: d.limit })}
                </Badge>{' '}
                {v.brand && (
                  <Badge tone={v.brand.compliant ? 'ok' : 'danger'}>
                    {v.brand.compliant ? t('brand.compliant') : t('brand.nonCompliant')}
                  </Badge>
                )}{' '}
                {v.brand?.issues.map((issue, n) => (
                  <span key={n} className="muted">
                    {t(`brand.issues.${issue.code}`, { term: issue.term ?? '' })}{' '}
                  </span>
                ))}
              </p>
              {canWrite && (
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => {
                    const name = `${set.name} — ${t('creative.variant', { n: i + 1 })}`;
                    setError(null);
                    api
                      .post(`/companies/${companyId}/creative/creatives/compose`, {
                        name,
                        copySetId: set.id,
                        variantIndex: i,
                        ...(imageAssetId ? { imageAssetId } : {}),
                        ...(videoProjectId ? { videoProjectId } : {}),
                      })
                      .then(() => {
                        setDone(name);
                      }, setError);
                  }}
                >
                  {t('creative.useVariant')}
                </button>
              )}
            </li>
          ))}
        </ol>
      </div>
    </Card>
  );
}

export function CopyStudio({ companyId, canWrite }: { companyId: string; canWrite: boolean }) {
  const { t } = useTranslation();
  const [tick, setTick] = useState(0);
  const [viewing, setViewing] = useState<ResourceRecord | null>(null);
  return (
    <div>
      {canWrite && (
        <CopyGenerator
          companyId={companyId}
          onCreated={() => {
            setTick((n) => n + 1);
          }}
        />
      )}
      {viewing && (
        <CopySetView
          companyId={companyId}
          set={viewing}
          canWrite={canWrite}
          onClose={() => {
            setViewing(null);
          }}
        />
      )}
      <ResourceListPage
        companyId={companyId}
        kind="copy_set"
        canWrite={canWrite}
        allowCreate={false}
        allowEdit={false}
        refreshKey={tick}
        summary={(r) =>
          `${t(`channels.${String(r.data['channel'])}`)} · ${t(`creative.formats.${String(r.data['format'])}`)}`
        }
        extraActions={(r) => (
          <button
            type="button"
            className="btn-secondary"
            onClick={() => {
              setViewing(r);
            }}
          >
            {t('common.view')}
          </button>
        )}
      />
    </div>
  );
}
