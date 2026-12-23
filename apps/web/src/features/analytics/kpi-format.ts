import type { ScoreItem } from '@amos/shared';

/** Formats a KPI value by its unit; null means "not computable" and renders as an em dash. */
export function formatKpi(
  item: Pick<ScoreItem, 'value' | 'unit'>,
  locale: string,
  currency: string,
) {
  const v = item.value;
  if (v === null) return '—';
  switch (item.unit) {
    case 'currency':
      return new Intl.NumberFormat(locale, {
        style: 'currency',
        currency,
        maximumFractionDigits: 2,
      }).format(v);
    case 'percent':
      return `${new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(v)}%`;
    case 'ratio':
      return new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(v);
    default:
      return new Intl.NumberFormat(locale, { maximumFractionDigits: 0 }).format(v);
  }
}

export function formatChange(change: number | null, locale: string) {
  if (change === null) return null;
  const pct = new Intl.NumberFormat(locale, {
    style: 'percent',
    maximumFractionDigits: 1,
    signDisplay: 'exceptZero',
  }).format(change);
  return pct;
}
