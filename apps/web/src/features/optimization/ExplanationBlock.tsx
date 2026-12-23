import { useTranslation } from 'react-i18next';
import type { Explanation } from '@amos/shared';

/** Expected impact and risks of a recommendation (shared by rules, intelligence and plans). */
export function ExplanationBlock({ explanation }: { explanation: Explanation | undefined }) {
  const { t, i18n } = useTranslation();
  if (!explanation) return null;
  const { impact, risks } = explanation;
  const amount =
    impact.amount !== null && impact.currency
      ? new Intl.NumberFormat(i18n.language, {
          style: 'currency',
          currency: impact.currency,
        }).format(impact.amount)
      : null;
  return (
    <dl className="small explanation" data-testid="explanation">
      <dt>{t('explain.expectedImpact')}</dt>
      <dd>
        {t(`explain.impact.${impact.kind}`)}
        {amount && <> · {t('explain.atStake', { amount })}</>}
      </dd>
      <dt>{t('explain.risks')}</dt>
      <dd>
        {risks.length === 0 ? (
          t('explain.noRisks')
        ) : (
          <ul className="plain-list">
            {risks.map((r) => (
              <li key={r}>{t(`explain.risk.${r}`)}</li>
            ))}
          </ul>
        )}
      </dd>
    </dl>
  );
}
