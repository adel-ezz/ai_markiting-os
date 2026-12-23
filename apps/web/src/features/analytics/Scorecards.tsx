import { useTranslation } from 'react-i18next';
import type { Scorecard, ScoreItem } from '@amos/shared';
import { formatChange, formatKpi } from './kpi-format';

function Tile({ item, currency, small }: { item: ScoreItem; currency: string; small?: boolean }) {
  const { t, i18n } = useTranslation();
  const change = formatChange(item.change, i18n.language);
  return (
    <div className={`kpi-tile${small ? ' kpi-tile-small' : ''}`}>
      <span className="kpi-label">
        {t(`kpis.${item.id}`)}
        {item.approximate && (
          <abbr title={t('analytics.approximate')} className="kpi-approx">
            ≈
          </abbr>
        )}
      </span>
      <span className="kpi-value">{formatKpi(item, i18n.language, currency)}</span>
      {change && (
        <span
          className={`kpi-change ${item.improved === null ? '' : item.improved ? 'kpi-up' : 'kpi-down'}`}
        >
          {item.improved === null ? '' : item.improved ? '▲ ' : '▼ '}
          {t('analytics.vsPrevious', { change })}
          <span className="sr-only">
            {item.improved === null
              ? ''
              : item.improved
                ? ` (${t('analytics.better')})`
                : ` (${t('analytics.worse')})`}
          </span>
        </span>
      )}
    </div>
  );
}

/** One scorecard per objective: judged by its own KPIs; misleading KPIs are named, not scored. */
export function ObjectiveScorecard({ card, currency }: { card: Scorecard; currency: string }) {
  const { t } = useTranslation();
  return (
    <section className="card scorecard" aria-label={t(`objectives.${card.objective ?? 'other'}`)}>
      <div className="card-head">
        <h3>
          {card.objective ? t(`objectives.${card.objective}`) : t('analytics.otherObjective')}
        </h3>
      </div>
      <div className="kpi-grid">
        {card.primary.map((i) => (
          <Tile key={i.id} item={i} currency={currency} />
        ))}
      </div>
      <div className="kpi-grid">
        {card.secondary.map((i) => (
          <Tile key={i.id} item={i} currency={currency} small />
        ))}
      </div>
      {card.notUsed.length > 0 && (
        <p className="muted small">
          {t('analytics.notUsed', {
            kpis: card.notUsed.map((k) => t(`kpis.${k}`)).join(', '),
          })}
        </p>
      )}
    </section>
  );
}
