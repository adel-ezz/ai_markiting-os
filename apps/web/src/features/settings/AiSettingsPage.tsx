import { useState, type SubmitEvent } from 'react';
import { useTranslation } from 'react-i18next';
import type { AiProviderInfo, AiSettings } from '@amos/shared';
import { api } from '../../lib/api-client';
import { AiReadinessCard } from './AiReadinessCard';
import { CredentialsCard } from './CredentialsCard';
import { useAsync } from '../../lib/use-async';
import {
  AsyncView,
  Card,
  ErrorAlert,
  Field,
  MockBadge,
  PageHeader,
  SuccessAlert,
  formatMoney,
} from '../../ui';

interface SecretOption {
  id: string;
  provider: string;
  label: string;
}

interface Usage {
  month: { tokens: number; costMicros: number; requests: number };
  limits: { tokens: number; costMicros: number };
}

function SettingsForm({
  companyId,
  initial,
  providers,
  secrets,
  onSaved,
}: {
  companyId: string;
  initial: AiSettings;
  providers: AiProviderInfo[];
  secrets: SecretOption[];
  onSaved: () => void;
}) {
  const { t } = useTranslation();
  const [s, setS] = useState(initial);
  const [error, setError] = useState<unknown>(null);
  const [saved, setSaved] = useState(false);
  const provider = providers.find((p) => p.id === s.provider);
  const num = (k: keyof AiSettings) => (e: React.ChangeEvent<HTMLInputElement>) => {
    setS({ ...s, [k]: Number(e.target.value) });
  };
  const submit = (e: SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    setError(null);
    setSaved(false);
    api.put(`/companies/${companyId}/ai/settings`, s).then(() => {
      setSaved(true);
      onSaved();
    }, setError);
  };
  return (
    <form className="form grid-form" onSubmit={submit}>
      <Field
        label={t('aiSettings.enabled')}
        htmlFor="ai-enabled"
        hint={t('aiSettings.enabledHint')}
      >
        <input
          id="ai-enabled"
          type="checkbox"
          checked={s.enabled}
          onChange={(e) => {
            setS({ ...s, enabled: e.target.checked });
          }}
        />
      </Field>
      <Field label={t('aiSettings.providerOnly')} htmlFor="ai-provider">
        <select
          id="ai-provider"
          value={s.provider}
          onChange={(e) => {
            const next = providers.find((p) => p.id === e.target.value);
            setS({
              ...s,
              provider: e.target.value,
              model: next?.models[0]?.id ?? '',
              credentialSecretId: null,
            });
          }}
        >
          {providers.map((p) => (
            <option key={p.id} value={p.id}>
              {p.mock ? t('aiSettings.mockProvider', { id: p.id }) : p.id}
            </option>
          ))}
        </select>
        {provider?.mock && <MockBadge />}
      </Field>
      <Field
        label={t('aiSettings.model')}
        htmlFor="ai-model"
        {...(provider && !provider.models.length ? { hint: t('aiSettings.noModels') } : {})}
      >
        <select
          id="ai-model"
          value={s.model}
          onChange={(e) => {
            setS({ ...s, model: e.target.value });
          }}
        >
          {(provider?.models ?? []).map((m) => (
            <option key={m.id} value={m.id}>
              {m.id}
            </option>
          ))}
        </select>
      </Field>
      {provider?.requiresCredential && (
        <Field
          label={t('aiSettings.credential')}
          htmlFor="ai-credential"
          hint={t('aiSettings.credentialHint', { provider: provider.id })}
        >
          <select
            id="ai-credential"
            value={s.credentialSecretId ?? ''}
            onChange={(e) => {
              setS({ ...s, credentialSecretId: e.target.value || null });
            }}
          >
            <option value="">{t('aiSettings.noCredential')}</option>
            {secrets
              .filter((x) => x.provider === provider.id)
              .map((x) => (
                <option key={x.id} value={x.id}>
                  {x.label}
                </option>
              ))}
          </select>
        </Field>
      )}
      <Field label={t('aiSettings.monthlyTokenLimit')} htmlFor="ai-tokens">
        <input
          id="ai-tokens"
          type="number"
          min={0}
          value={s.monthlyTokenLimit}
          onChange={num('monthlyTokenLimit')}
        />
      </Field>
      <Field
        label={t('aiSettings.monthlyCostLimit')}
        htmlFor="ai-cost"
        hint={t('aiSettings.microsHint')}
      >
        <input
          id="ai-cost"
          type="number"
          min={0}
          value={s.monthlyCostLimitMicros}
          onChange={num('monthlyCostLimitMicros')}
        />
      </Field>
      <Field label={t('aiSettings.perRequestMaxTokens')} htmlFor="ai-req">
        <input
          id="ai-req"
          type="number"
          min={64}
          max={32000}
          value={s.perRequestMaxTokens}
          onChange={num('perRequestMaxTokens')}
        />
      </Field>
      <Field
        label={t('aiSettings.autonomyLevel')}
        htmlFor="ai-autonomy"
        hint={t('aiSettings.autonomyHint')}
      >
        <select
          id="ai-autonomy"
          value={s.autonomyLevel}
          onChange={(e) => {
            setS({ ...s, autonomyLevel: Number(e.target.value) as AiSettings['autonomyLevel'] });
          }}
        >
          {[0, 1, 2, 3].map((l) => (
            <option key={l} value={l}>
              {t(`autonomy.${l}`)}
            </option>
          ))}
        </select>
      </Field>
      <Field label={t('aiSettings.redactPii')} htmlFor="ai-pii">
        <input
          id="ai-pii"
          type="checkbox"
          checked={s.redactPii}
          onChange={(e) => {
            setS({ ...s, redactPii: e.target.checked });
          }}
        />
      </Field>
      {error !== null && <ErrorAlert error={error} />}
      {saved && <SuccessAlert message={t('common.saved')} />}
      <div className="form-actions">
        <button type="submit">{t('common.save')}</button>
      </div>
    </form>
  );
}

export function AiSettingsPage({ companyId }: { companyId: string }) {
  const { t, i18n } = useTranslation();
  const settings = useAsync(
    () => api.get<AiSettings>(`/companies/${companyId}/ai/settings`),
    [companyId],
  );
  const usage = useAsync(() => api.get<Usage>(`/companies/${companyId}/ai/usage`), [companyId]);
  const options = useAsync(
    () =>
      Promise.all([
        api.get<{ data: AiProviderInfo[] }>(`/companies/${companyId}/ai/providers`),
        // Credentials are optional context: a role that cannot list secrets still sees the form.
        api
          .get<{ data: SecretOption[] }>(`/companies/${companyId}/secrets`)
          .catch(() => ({ data: [] as SecretOption[] })),
      ]),
    [companyId],
  );
  return (
    <div>
      <PageHeader title={t('aiSettings.title')} subtitle={t('aiSettings.subtitle')} />
      <AiReadinessCard companyId={companyId} />
      <CredentialsCard companyId={companyId} onChanged={options.reload} />
      <div className="split">
        <Card>
          <AsyncView state={settings.state} onRetry={settings.reload}>
            {(s) => (
              <AsyncView state={options.state} onRetry={options.reload}>
                {([providers, secrets]) => (
                  <SettingsForm
                    companyId={companyId}
                    initial={s}
                    providers={providers.data}
                    secrets={secrets.data}
                    onSaved={usage.reload}
                  />
                )}
              </AsyncView>
            )}
          </AsyncView>
        </Card>
        <Card title={t('aiSettings.usage')}>
          <AsyncView state={usage.state} onRetry={usage.reload}>
            {(u) => (
              <dl className="stats">
                <div>
                  <dt>{t('aiSettings.requests')}</dt>
                  <dd>{u.month.requests}</dd>
                </div>
                <div>
                  <dt>{t('aiSettings.tokens')}</dt>
                  <dd>
                    {u.month.tokens.toLocaleString(i18n.language)} /{' '}
                    {u.limits.tokens.toLocaleString(i18n.language)}
                    <meter
                      min={0}
                      max={u.limits.tokens}
                      value={u.month.tokens}
                      aria-label={t('aiSettings.tokens')}
                    />
                  </dd>
                </div>
                <div>
                  <dt>
                    {t('aiSettings.cost')} <MockBadge />
                  </dt>
                  <dd>
                    {formatMoney(u.month.costMicros, i18n.language)} /{' '}
                    {formatMoney(u.limits.costMicros, i18n.language)}
                    <meter
                      min={0}
                      max={u.limits.costMicros}
                      value={u.month.costMicros}
                      aria-label={t('aiSettings.cost')}
                    />
                  </dd>
                </div>
              </dl>
            )}
          </AsyncView>
        </Card>
      </div>
    </div>
  );
}
