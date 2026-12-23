import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import type { SetupStatus, SetupStep } from '@amos/shared';
import { api } from '../../lib/api-client';
import { useAsync } from '../../lib/use-async';
import { AsyncView, Badge, Card, PageHeader } from '../../ui';

/** Steps that the integration setup wizard walks through. */
export const WIZARD_STEPS = ['ai', 'ads', 'spend', 'targets'] as const;

export function StepBadge({ step }: { step: SetupStep }) {
  const { t } = useTranslation();
  const tone =
    step.state === 'done'
      ? 'ok'
      : step.state === 'mock'
        ? 'warn'
        : step.state === 'attention'
          ? 'danger'
          : 'neutral';
  return <Badge tone={tone}>{t(`setup.state.${step.state}`)}</Badge>;
}

/** Explains a step's detail code, falling back to the generic text for unknown codes. */
export function stepDetail(t: TFunction, step: SetupStep): string {
  if (!step.detail) return '';
  const key = `setup.detail.${step.detail}`;
  const text = t(key, { defaultValue: '' });
  return text || t('setup.detail.other', { code: step.detail });
}

export const loadSetup = (companyId: string) =>
  api.get<SetupStatus>(`/companies/${companyId}/setup`);

/**
 * Setup checklist (Phase 18, ADR-0031): computed by the API from live state. "Done" for AI and
 * ads means a real adapter is configured — never that it was verified live.
 */
export function SetupPage({ companyId }: { companyId: string }) {
  const { t } = useTranslation();
  const { state, reload } = useAsync(() => loadSetup(companyId), [companyId]);
  const href = (s: string) => `#/c/${companyId}/${s}`;
  return (
    <div>
      <PageHeader
        title={t('setup.title')}
        subtitle={t('setup.subtitle')}
        actions={
          <>
            <a className="btn-secondary" href={href('onboarding')}>
              {t('setup.basicsWizard')}
            </a>
            <a className="btn" href={href('setup-integrations')}>
              {t('setup.integrationWizard')}
            </a>
          </>
        }
      />
      <AsyncView state={state} onRetry={reload}>
        {(d) => (
          <>
            <Card title={t('setup.progressTitle')}>
              <p data-testid="setup-progress">
                {t('setup.progress', { done: d.progress.done, total: d.progress.total })}
              </p>
              <meter min={0} max={d.progress.total} value={d.progress.done} />
              <p className={d.readyForLive ? '' : 'muted'}>
                {t(d.readyForLive ? 'setup.ready' : 'setup.notReady')}
              </p>
            </Card>
            <ol className="setup-list" data-testid="setup-steps">
              {d.steps.map((s) => (
                <li key={s.id} data-step={s.id}>
                  <div>
                    <strong>{t(`setup.steps.${s.id}.title`)}</strong> <StepBadge step={s} />{' '}
                    <span className="small muted">
                      {t(s.required ? 'setup.required' : 'setup.recommended')}
                    </span>
                    <p className="small muted">{t(`setup.steps.${s.id}.hint`)}</p>
                    {s.detail && <p className="small">{stepDetail(t, s)}</p>}
                  </div>
                  {s.state !== 'done' && s.id !== 'license' && (
                    <a
                      className="btn-secondary"
                      href={
                        (WIZARD_STEPS as readonly string[]).includes(s.id)
                          ? href(`setup-integrations/${s.id}`)
                          : href(s.section)
                      }
                    >
                      {t('setup.open', { step: t(`setup.steps.${s.id}.title`) })}
                    </a>
                  )}
                </li>
              ))}
            </ol>
          </>
        )}
      </AsyncView>
    </div>
  );
}
