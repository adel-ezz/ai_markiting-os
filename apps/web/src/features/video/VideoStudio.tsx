import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ASPECTS, type Aspect, type ResourceRecord } from '@amos/shared';
import { api } from '../../lib/api-client';
import { useAsync } from '../../lib/use-async';
import { Badge, Card, ErrorAlert, Field, MockBadge } from '../../ui';
import { ResourceListPage } from '../resources/ResourceListPage';
import { resourcesApi } from '../resources/resources-api';

function VideoGenerator({ companyId, onCreated }: { companyId: string; onCreated: () => void }) {
  const { t } = useTranslation();
  const templates = useAsync(
    () =>
      resourcesApi(companyId, 'motion_template')
        .list('active')
        .then((r) => r.data),
    [companyId],
  );
  const [name, setName] = useState('');
  const [prompt, setPrompt] = useState('');
  const [script, setScript] = useState('');
  const [aspect, setAspect] = useState<Aspect>('9:16');
  const [durationSec, setDuration] = useState(15);
  const [language, setLanguage] = useState<'en' | 'ar'>('en');
  const [motionTemplateId, setTemplate] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  return (
    <Card title={t('video.generateTitle')}>
      <p className="muted">{t('video.generateHint')}</p>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          setBusy(true);
          setError(null);
          api
            .post<ResourceRecord>(`/companies/${companyId}/video/generate`, {
              name,
              prompt,
              script,
              aspect,
              durationSec,
              language,
              ...(motionTemplateId ? { motionTemplateId } : {}),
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
          <Field label={t('common.name')} htmlFor="video-name">
            <input
              id="video-name"
              required
              minLength={2}
              value={name}
              onChange={(e) => {
                setName(e.target.value);
              }}
            />
          </Field>
          <Field label={t('video.motionTemplate')} htmlFor="video-template">
            <select
              id="video-template"
              value={motionTemplateId}
              onChange={(e) => {
                setTemplate(e.target.value);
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
          <Field label={t('video.aspect')} htmlFor="video-aspect">
            <select
              id="video-aspect"
              value={aspect}
              disabled={motionTemplateId !== ''}
              onChange={(e) => {
                setAspect(e.target.value as Aspect);
              }}
            >
              {ASPECTS.map((a) => (
                <option key={a} value={a}>
                  {a}
                </option>
              ))}
            </select>
          </Field>
          <Field label={t('video.duration')} htmlFor="video-duration">
            <input
              id="video-duration"
              type="number"
              min={3}
              max={60}
              disabled={motionTemplateId !== ''}
              value={durationSec}
              onChange={(e) => {
                setDuration(Number(e.target.value));
              }}
            />
          </Field>
          <Field label={t('creative.language')} htmlFor="video-language">
            <select
              id="video-language"
              value={language}
              onChange={(e) => {
                setLanguage(e.target.value as 'en' | 'ar');
              }}
            >
              <option value="en">English</option>
              <option value="ar">العربية</option>
            </select>
          </Field>
        </div>
        <Field label={t('creative.prompt')} htmlFor="video-prompt">
          <textarea
            id="video-prompt"
            rows={2}
            required
            minLength={3}
            value={prompt}
            onChange={(e) => {
              setPrompt(e.target.value);
            }}
          />
        </Field>
        <Field label={t('video.script')} htmlFor="video-script" hint={t('video.scriptHint')}>
          <textarea
            id="video-script"
            rows={3}
            value={script}
            onChange={(e) => {
              setScript(e.target.value);
            }}
          />
        </Field>
        <div className="form-actions">
          <button
            type="submit"
            disabled={busy || name.trim().length < 2 || prompt.trim().length < 3}
          >
            {busy ? t('video.rendering') : t('video.generate')}
          </button>
        </div>
      </form>
      {error !== null && <ErrorAlert error={error} />}
    </Card>
  );
}

function ProjectView({
  companyId,
  project,
  onClose,
}: {
  companyId: string;
  project: ResourceRecord;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const d = project.data as {
    videoAssetId: string;
    renderError: string;
    language: string;
    aspect: string;
    durationSec: number;
    generatedBy: { mock: boolean } | null;
  };
  const base = `/api/v1/companies/${companyId}/video/projects/${project.id}`;
  return (
    <Card
      title={project.name}
      actions={
        <button type="button" className="btn-secondary" onClick={onClose}>
          {t('common.close')}
        </button>
      }
    >
      <div data-testid="video-view">
        {d.generatedBy?.mock && <MockBadge />}{' '}
        <Badge tone="info">
          {d.aspect} · {t('video.seconds', { n: d.durationSec })}
        </Badge>
        {d.videoAssetId ? (
          <video
            className="video-player"
            controls
            preload="metadata"
            src={`/api/v1/companies/${companyId}/assets/${d.videoAssetId}/content?inline=1`}
          >
            <track
              kind="subtitles"
              src={`${base}/subtitles.vtt`}
              srcLang={d.language}
              label={t('video.subtitles')}
              default
            />
          </video>
        ) : (
          <p className="alert alert-error" role="alert">
            {t('video.renderFailed')} {d.renderError}
          </p>
        )}
        <p className="toolbar">
          <a className="btn-secondary btn" href={`${base}/subtitles.vtt`}>
            {t('video.downloadVtt')}
          </a>
          <a className="btn-secondary btn" href={`${base}/subtitles.srt`}>
            {t('video.downloadSrt')}
          </a>
        </p>
      </div>
    </Card>
  );
}

export function VideoStudio({ companyId, canWrite }: { companyId: string; canWrite: boolean }) {
  const { t } = useTranslation();
  const [tick, setTick] = useState(0);
  const [viewing, setViewing] = useState<ResourceRecord | null>(null);
  return (
    <div>
      {canWrite && (
        <VideoGenerator
          companyId={companyId}
          onCreated={() => {
            setTick((n) => n + 1);
          }}
        />
      )}
      {viewing && (
        <ProjectView
          companyId={companyId}
          project={viewing}
          onClose={() => {
            setViewing(null);
          }}
        />
      )}
      <ResourceListPage
        companyId={companyId}
        kind="video_project"
        canWrite={canWrite}
        allowCreate={false}
        allowEdit={false}
        refreshKey={tick}
        summary={(r) =>
          `${String(r.data['aspect'])} · ${t('video.seconds', { n: Number(r.data['durationSec']) })}`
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
