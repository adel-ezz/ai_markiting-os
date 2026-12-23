import { useState, type SubmitEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../../lib/api-client';
import { useAsync } from '../../lib/use-async';
import {
  AsyncView,
  Card,
  ConfirmButton,
  EmptyState,
  ErrorAlert,
  Field,
  SuccessAlert,
  formatDate,
} from '../../ui';

interface SecretView {
  id: string;
  provider: string;
  label: string;
  hint: string;
  createdAt: string;
}

/** Providers whose keys the AI adapters accept (ADR-0029: a key is bound to its provider). */
const PROVIDERS = ['openai', 'anthropic', 'gemini'] as const;

/**
 * The company's own API keys (customer-owned credentials, ADR-0031). Keys are write-only: they
 * are encrypted on the server and only a short hint is ever shown again.
 */
export function CredentialsCard({
  companyId,
  onChanged,
}: {
  companyId: string;
  onChanged: () => void;
}) {
  const { t, i18n } = useTranslation();
  const base = `/companies/${companyId}/secrets`;
  const list = useAsync(() => api.get<{ data: SecretView[] }>(base), [companyId]);
  const [provider, setProvider] = useState<string>(PROVIDERS[0]);
  const [label, setLabel] = useState('');
  const [value, setValue] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState('');
  const changed = (message: string) => {
    setNotice(message);
    list.reload();
    onChanged();
  };
  const submit = (e: SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    setError(null);
    setNotice('');
    api.post(base, { provider, label, value }).then(() => {
      setLabel('');
      setValue('');
      changed(t('credentials.saved'));
    }, setError);
  };
  return (
    <Card title={t('credentials.title')}>
      <p className="muted">{t('credentials.hint')}</p>
      {notice && <SuccessAlert message={notice} />}
      {error !== null && <ErrorAlert error={error} />}
      <AsyncView state={list.state} onRetry={list.reload}>
        {(d) =>
          d.data.length === 0 ? (
            <EmptyState message={t('credentials.empty')} />
          ) : (
            <ul className="plain-list" data-testid="credentials">
              {d.data.map((s) => (
                <li key={s.id}>
                  <strong>{s.label}</strong> · {s.provider}{' '}
                  <span className="small muted" dir="ltr">
                    {s.hint}
                  </span>{' '}
                  <span className="small muted">{formatDate(s.createdAt, i18n.language)}</span>{' '}
                  <ConfirmButton
                    label={t('credentials.delete')}
                    confirm={t('credentials.confirmDelete', { label: s.label })}
                    onConfirm={() => {
                      setError(null);
                      api.del(`${base}/${s.id}`).then(() => {
                        changed(t('credentials.deleted'));
                      }, setError);
                    }}
                  />
                </li>
              ))}
            </ul>
          )
        }
      </AsyncView>
      <form onSubmit={submit} autoComplete="off" aria-label={t('credentials.add')}>
        <div className="grid-2">
          <Field label={t('credentials.provider')} htmlFor="cred-provider">
            <select
              id="cred-provider"
              value={provider}
              onChange={(e) => {
                setProvider(e.target.value);
              }}
            >
              {PROVIDERS.map((p) => (
                <option key={p} value={p}>
                  {t(`credentials.providers.${p}`)}
                </option>
              ))}
            </select>
          </Field>
          <Field label={t('credentials.label')} htmlFor="cred-label">
            <input
              id="cred-label"
              required
              maxLength={100}
              value={label}
              onChange={(e) => {
                setLabel(e.target.value);
              }}
            />
          </Field>
        </div>
        <Field
          label={t('credentials.value')}
          htmlFor="cred-value"
          hint={t('credentials.valueHint')}
        >
          <input
            id="cred-value"
            type="password"
            required
            maxLength={10_000}
            dir="ltr"
            autoComplete="new-password"
            value={value}
            onChange={(e) => {
              setValue(e.target.value);
            }}
          />
        </Field>
        <button type="submit">{t('credentials.add')}</button>
      </form>
    </Card>
  );
}
