import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { getResourceKind } from '@amos/shared';
import { navigate } from '../../lib/router';
import { Card, PageHeader } from '../../ui';
import { ResourceForm } from '../resources/ResourceForm';
import { resourcesApi } from '../resources/resources-api';

const STEPS = ['company_profile', 'brand_kit', 'product', 'audience'] as const;

/**
 * Guided onboarding: profile → brand kit → first product → first audience, then the setup
 * checklist. Opened automatically after a company is created.
 */
export function OnboardingWizard({ companyId }: { companyId: string }) {
  const { t } = useTranslation();
  const [step, setStep] = useState(0);
  const kind = STEPS[step] ?? 'company_profile';
  const def = getResourceKind(kind);
  if (!def) return null;
  const client = resourcesApi(companyId, kind);
  const next = () => {
    if (step + 1 < STEPS.length) setStep(step + 1);
    else navigate(`/c/${companyId}/setup`);
  };
  return (
    <div>
      <PageHeader title={t('onboarding.title')} subtitle={t('onboarding.subtitle')} />
      <ol className="stepper" aria-label={t('onboarding.progress')}>
        {STEPS.map((s, i) => (
          <li
            key={s}
            aria-current={i === step ? 'step' : undefined}
            className={i < step ? 'done' : i === step ? 'current' : ''}
          >
            {t(`kinds.${s}.title`)}
          </li>
        ))}
      </ol>
      <Card
        title={t(`kinds.${kind}.title`)}
        actions={
          <button type="button" className="btn-secondary" onClick={next}>
            {t('onboarding.skip')}
          </button>
        }
      >
        <ResourceForm
          key={kind}
          def={def}
          initial={{ name: '', status: def.initialStatus, data: def.data.parse({}) }}
          submitLabel={step + 1 < STEPS.length ? t('onboarding.saveNext') : t('onboarding.finish')}
          onSubmit={async (d) => {
            if (def.singleton)
              await client.putSingleton({
                data: d.data,
                ...(kind === 'company_profile' ? { status: 'complete' } : {}),
              });
            else await client.create(d);
            next();
          }}
        />
      </Card>
    </div>
  );
}
