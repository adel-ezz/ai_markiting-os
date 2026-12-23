import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { errorKey } from '../lib/api-client';
import type { AsyncState } from '../lib/use-async';

/** Shared design-system primitives. Styling lives in styles.css (logical properties for RTL). */

export function PageHeader({
  title,
  actions,
  subtitle,
}: {
  title: string;
  subtitle?: string;
  actions?: ReactNode;
}) {
  return (
    <div className="page-header">
      <div>
        <h2>{title}</h2>
        {subtitle && <p className="muted">{subtitle}</p>}
      </div>
      {actions && <div className="toolbar">{actions}</div>}
    </div>
  );
}

export function Card({
  title,
  children,
  actions,
}: {
  title?: string;
  children: ReactNode;
  actions?: ReactNode;
}) {
  return (
    <section className="card">
      {(title ?? actions) && (
        <div className="card-head">
          {title && <h3>{title}</h3>}
          {actions}
        </div>
      )}
      {children}
    </section>
  );
}

export function Badge({
  tone = 'neutral',
  children,
}: {
  tone?: 'neutral' | 'ok' | 'warn' | 'danger' | 'info';
  children: ReactNode;
}) {
  return <span className={`badge badge-${tone}`}>{children}</span>;
}

/** Clearly marks synthetic/mock data or integrations (honesty rule). */
export function MockBadge() {
  const { t } = useTranslation();
  return (
    <Badge tone="warn">
      <span title={t('common.mockHint')}>{t('common.mock')}</span>
    </Badge>
  );
}

export function Loading() {
  const { t } = useTranslation();
  return (
    <p className="muted" role="status" aria-live="polite">
      {t('common.loading')}
    </p>
  );
}

export function EmptyState({ message, action }: { message: string; action?: ReactNode }) {
  return (
    <div className="empty">
      <p>{message}</p>
      {action}
    </div>
  );
}

export function ErrorAlert({ error, onRetry }: { error: unknown; onRetry?: () => void }) {
  const { t } = useTranslation();
  return (
    <div role="alert" className="alert alert-error">
      <span>{t(errorKey(error), { defaultValue: t('errors.INTERNAL_ERROR') })}</span>
      {onRetry && (
        <button type="button" className="btn-link" onClick={onRetry}>
          {t('common.retry')}
        </button>
      )}
    </div>
  );
}

export function SuccessAlert({ message }: { message: string }) {
  return (
    <div role="status" className="alert alert-ok">
      {message}
    </div>
  );
}

/** Renders loading / error / ready states uniformly. */
export function AsyncView<T>({
  state,
  onRetry,
  children,
}: {
  state: AsyncState<T>;
  onRetry?: () => void;
  children: (data: T) => ReactNode;
}) {
  if (state.status === 'loading') return <Loading />;
  if (state.status === 'error')
    return <ErrorAlert error={state.error} {...(onRetry ? { onRetry } : {})} />;
  return <>{children(state.data)}</>;
}

export function Field({
  label,
  hint,
  children,
  htmlFor,
}: {
  label: string;
  hint?: string;
  htmlFor: string;
  children: ReactNode;
}) {
  return (
    <div className="field">
      <label htmlFor={htmlFor}>{label}</label>
      {children}
      {hint && <small className="muted">{hint}</small>}
    </div>
  );
}

/** Free-form list editor (Enter or comma adds an item). */
export function TagInput({
  id,
  value,
  onChange,
  validate,
}: {
  id: string;
  value: string[];
  onChange: (v: string[]) => void;
  validate?: (item: string) => boolean;
}) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState('');
  const add = () => {
    const item = draft.trim();
    if (item && !value.includes(item) && (!validate || validate(item))) onChange([...value, item]);
    setDraft('');
  };
  return (
    <div className="tags">
      <ul aria-label={t('common.items')}>
        {value.map((v) => (
          <li key={v} className="tag">
            <span>{v}</span>
            <button
              type="button"
              className="tag-remove"
              aria-label={t('common.removeItem', { item: v })}
              onClick={() => {
                onChange(value.filter((x) => x !== v));
              }}
            >
              ×
            </button>
          </li>
        ))}
      </ul>
      <input
        id={id}
        value={draft}
        placeholder={t('common.addItemHint')}
        onChange={(e) => {
          setDraft(e.target.value);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ',') {
            e.preventDefault();
            add();
          }
        }}
        onBlur={add}
      />
    </div>
  );
}

export function ConfirmButton({
  label,
  confirm,
  onConfirm,
  className = 'btn-danger',
}: {
  label: string;
  confirm: string;
  onConfirm: () => void;
  className?: string;
}) {
  return (
    <button
      type="button"
      className={className}
      onClick={() => {
        if (window.confirm(confirm)) onConfirm();
      }}
    >
      {label}
    </button>
  );
}

export function formatDate(iso: string, locale: string): string {
  return new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(
    new Date(iso),
  );
}

export function formatMoney(micros: number, locale: string, currency = 'USD'): string {
  return new Intl.NumberFormat(locale, { style: 'currency', currency }).format(micros / 1_000_000);
}
