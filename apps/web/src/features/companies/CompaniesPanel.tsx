import { useState, type SubmitEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError, companiesApi, type CompanySummary } from '../../lib/api-client';

export function CompaniesPanel({
  companies,
  onCreated,
}: {
  companies: CompanySummary[];
  onCreated: (c: CompanySummary) => void;
}) {
  const { t } = useTranslation();
  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [error, setError] = useState<string | null>(null);

  const create = (e: SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    setError(null);
    companiesApi
      .create({ name, slug })
      .then((c) => {
        onCreated(c);
        setName('');
        setSlug('');
      })
      .catch((err: unknown) => {
        const code = err instanceof ApiError ? err.code : 'INTERNAL_ERROR';
        setError(t(`errors.${code}`, { defaultValue: t('errors.INTERNAL_ERROR') }));
      });
  };

  return (
    <section className="card" aria-labelledby="companies-heading">
      <h2 id="companies-heading">{t('companies.heading')}</h2>
      {companies.length === 0 ? (
        <p className="muted">{t('companies.empty')}</p>
      ) : (
        <ul className="list" data-testid="company-list">
          {companies.map((c) => (
            <li key={c.id}>
              <a href={`#/c/${c.id}/overview`}>
                <strong>{c.name}</strong>
              </a>{' '}
              <span className="muted">({t(`roles.${c.myRole}`)})</span>
            </li>
          ))}
        </ul>
      )}
      <form onSubmit={create} className="form inline">
        <label>
          {t('companies.name')}
          <input
            required
            value={name}
            onChange={(e) => {
              setName(e.target.value);
            }}
          />
        </label>
        <label>
          {t('companies.slug')}
          <input
            required
            dir="ltr"
            value={slug}
            onChange={(e) => {
              setSlug(e.target.value.toLowerCase());
            }}
          />
        </label>
        <button type="submit">{t('companies.create')}</button>
      </form>
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
    </section>
  );
}
