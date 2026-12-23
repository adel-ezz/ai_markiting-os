import { useTranslation } from 'react-i18next';
import { Permission } from '@amos/shared';
import { navigate } from '../../lib/router';
import { useAsync } from '../../lib/use-async';
import { Card, PageHeader } from '../../ui';
import { SpendControlsPage } from '../campaigns/SpendControlsPage';
import { IntegrationsPage } from '../integrations/IntegrationsPage';
import { SingletonPage } from '../resources/SingletonPage';
import { AiSettingsPage } from '../settings/AiSettingsPage';
import { StepBadge, WIZARD_STEPS, loadSetup, stepDetail } from './SetupPage';

type WizardStep = (typeof WIZARD_STEPS)[number];

/**
 * Integration setup wizard: AI provider → ad platform → spend limits → KPI targets. Each step
 * embeds the real settings page, so every action goes through the same API and permissions;
 * the step status comes from the server-side checklist.
 */
export function IntegrationWizard({
  companyId,
  can,
  step: requested,
}: {
  companyId: string;
  can: (p: Permission) => boolean;
  step: string | undefined;
}) {
  const { t } = useTranslation();
  const index = Math.max(0, WIZARD_STEPS.indexOf(requested as WizardStep));
  const step = WIZARD_STEPS[index] ?? 'ai';
  const status = useAsync(() => loadSetup(companyId), [companyId, step]);
  const current = status.state.status === 'ready' ? status.state.data : null;
  const info = current?.steps.find((s) => s.id === step);
  const go = (i: number) => {
    const next = WIZARD_STEPS[i];
    navigate(next ? `/c/${companyId}/setup-integrations/${next}` : `/c/${companyId}/setup`);
  };
  return (
    <div>
      <PageHeader title={t('setup.wizardTitle')} subtitle={t('setup.wizardSubtitle')} />
      <ol className="stepper" aria-label={t('onboarding.progress')}>
        {WIZARD_STEPS.map((s, i) => (
          <li
            key={s}
            aria-current={i === index ? 'step' : undefined}
            className={
              i === index
                ? 'current'
                : current?.steps.find((x) => x.id === s)?.state === 'done'
                  ? 'done'
                  : ''
            }
          >
            {t(`setup.steps.${s}.title`)}
          </li>
        ))}
      </ol>
      <Card
        title={t(`setup.steps.${step}.title`)}
        actions={
          <>
            {index > 0 && (
              <button
                type="button"
                className="btn-secondary"
                onClick={() => {
                  go(index - 1);
                }}
              >
                {t('setup.back')}
              </button>
            )}
            <button type="button" className="btn-secondary" onClick={status.reload}>
              {t('setup.recheck')}
            </button>
            <button
              type="button"
              onClick={() => {
                go(index + 1);
              }}
            >
              {index + 1 < WIZARD_STEPS.length ? t('setup.next') : t('setup.finish')}
            </button>
          </>
        }
      >
        <p className="muted">{t(`setup.steps.${step}.hint`)}</p>
        {info && (
          <p data-testid="wizard-step-status">
            <StepBadge step={info} /> {stepDetail(t, info)}
          </p>
        )}
      </Card>
      {step === 'ai' &&
        (can(Permission.AI_SETTINGS) ? (
          <AiSettingsPage companyId={companyId} />
        ) : (
          <p className="muted">{t('setup.noPermission')}</p>
        ))}
      {step === 'ads' && <IntegrationsPage companyId={companyId} can={can} result={undefined} />}
      {step === 'spend' && (
        <SpendControlsPage companyId={companyId} canWrite={can(Permission.SPEND_APPROVE)} />
      )}
      {step === 'targets' && (
        <SingletonPage
          companyId={companyId}
          kind="media_buying_targets"
          canWrite={can(Permission.OPTIMIZATION_MANAGE)}
        />
      )}
    </div>
  );
}
