import { useState } from 'react';
import { useTranslation } from 'react-i18next';

interface Point {
  day: string;
  spendMicros: number;
}

/**
 * Single-series daily spend columns (one hue, no legend). Each column has an enlarged hover/focus
 * target with a tooltip; the same numbers are available as a table for screen readers.
 */
export function DailyChart({ points, currency }: { points: Point[]; currency: string }) {
  const { t, i18n } = useTranslation();
  const [hover, setHover] = useState<number | null>(null);
  if (points.length === 0) return null;
  const money = (m: number) =>
    new Intl.NumberFormat(i18n.language, { style: 'currency', currency }).format(m / 1e6);
  const day = (d: string) =>
    new Intl.DateTimeFormat(i18n.language, {
      month: 'short',
      day: 'numeric',
      timeZone: 'UTC',
    }).format(new Date(`${d}T00:00:00Z`));
  const W = 640;
  const H = 180;
  const pad = { top: 12, bottom: 24, side: 8 };
  const max = Math.max(...points.map((p) => p.spendMicros), 1);
  const slot = (W - pad.side * 2) / points.length;
  const barW = Math.max(2, Math.min(28, slot - 2)); // ≥ 2px surface gap between columns
  const y = (v: number) => H - pad.bottom - (v / max) * (H - pad.top - pad.bottom);
  const active = hover === null ? null : points[hover];
  return (
    <figure className="chart">
      <figcaption className="muted small">{t('analytics.dailySpend')}</figcaption>
      <div className="chart-plot">
        <svg
          viewBox={`0 0 ${W} ${H}`}
          role="group"
          aria-label={t('analytics.dailySpend')}
          direction="ltr"
        >
          <line
            x1={pad.side}
            x2={W - pad.side}
            y1={H - pad.bottom}
            y2={H - pad.bottom}
            className="chart-axis"
          />
          {points.map((p, i) => {
            const x = pad.side + i * slot + (slot - barW) / 2;
            const top = y(p.spendMicros);
            const h = Math.max(0, H - pad.bottom - top);
            return (
              <g
                key={p.day}
                tabIndex={0}
                role="img"
                aria-label={`${day(p.day)}: ${money(p.spendMicros)}`}
                onMouseEnter={() => {
                  setHover(i);
                }}
                onMouseLeave={() => {
                  setHover(null);
                }}
                onFocus={() => {
                  setHover(i);
                }}
                onBlur={() => {
                  setHover(null);
                }}
              >
                <rect
                  x={pad.side + i * slot}
                  y={pad.top}
                  width={slot}
                  height={H - pad.top - pad.bottom}
                  className="chart-hit"
                />
                {h > 0 && (
                  <path
                    className={`chart-bar${hover === i ? ' chart-bar-active' : ''}`}
                    d={`M${x},${H - pad.bottom} V${top + Math.min(4, h)} q0,-${Math.min(4, h)} ${Math.min(4, barW / 2)},-${Math.min(4, h)} H${x + barW - Math.min(4, barW / 2)} q${Math.min(4, barW / 2)},0 ${Math.min(4, barW / 2)},${Math.min(4, h)} V${H - pad.bottom} Z`}
                  />
                )}
                {(i === 0 || i === points.length - 1) && (
                  <text x={x + barW / 2} y={H - 6} textAnchor="middle" className="chart-tick">
                    {day(p.day)}
                  </text>
                )}
              </g>
            );
          })}
        </svg>
        {active && (
          <div className="chart-tooltip" role="status">
            <strong>{day(active.day)}</strong> {money(active.spendMicros)}
          </div>
        )}
      </div>
      <details>
        <summary>{t('analytics.showTable')}</summary>
        <table className="table">
          <thead>
            <tr>
              <th scope="col">{t('analytics.day')}</th>
              <th scope="col">{t('kpis.spend')}</th>
            </tr>
          </thead>
          <tbody>
            {points.map((p) => (
              <tr key={p.day}>
                <td>{day(p.day)}</td>
                <td>{money(p.spendMicros)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </figure>
  );
}
