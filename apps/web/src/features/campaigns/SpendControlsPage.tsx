import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { SpendControlsView } from '@amos/shared';
import { api } from '../../lib/api-client';
import { useAsync } from '../../lib/use-async';
import {
  AsyncView,
  Card,
  ErrorAlert,
  Field,
  PageHeader,
  SuccessAlert,
  formatMoney,
} from '../../ui';

export function SpendControlsPage({
  companyId,
  canWrite,
}: {
  companyId: string;
  canWrite: boolean;
}) {
  const { t } = useTranslation();
  const url = `/companies/${companyId}/spend-controls`;
  const state = useAsync(() => api.get<SpendControlsView>(url), [url]);
  const [saved, setSaved] = useState(false);
  return (
    <>
      <PageHeader title={t('nav.spend-controls')} subtitle={t('spend.subtitle')} />
      {saved && <SuccessAlert message={t('common.saved')} />}
      <AsyncView state={state.state} onRetry={state.reload}>
        {(v) => (
          <Form
            key={v.version}
            url={url}
            v={v}
            canWrite={canWrite}
            onSaving={() => {
              setSaved(false);
            }}
            onSaved={() => {
              setSaved(true);
              state.reload();
            }}
          />
        )}
      </AsyncView>
    </>
  );
}

function Form({
  url,
  v,
  canWrite,
  onSaving,
  onSaved,
}: {
  url: string;
  v: SpendControlsView;
  canWrite: boolean;
  onSaving: () => void;
  onSaved: () => void;
}) {
  const { t, i18n } = useTranslation();
  const [currency, setCurrency] = useState(v.currency);
  const [limit, setLimit] = useState(v.committedBudgetLimitMicros / 1e6);
  const [daily, setDaily] = useState(v.maxDailyBudgetMicros / 1e6);
  const [separate, setSeparate] = useState(v.requireSeparateApprover);
  const [error, setError] = useState<unknown>(null);
  return (
    <Card>
      <p className="muted">
        {t('spend.committedNow', {
          amount: formatMoney(v.committedMicros, i18n.language, v.currency),
        })}
      </p>
      {!v.configured && (
        <div role="status" className="alert alert-error">
          {t('campaigns.notConfigured')}
        </div>
      )}
      {error !== null && <ErrorAlert error={error} />}
      <form
        onSubmit={(e) => {
          e.preventDefault();
          setError(null);
          onSaving();
          api
            .put(url, {
              currency,
              committedBudgetLimit: limit,
              maxDailyBudget: daily,
              requireSeparateApprover: separate,
              version: v.version,
            })
            .then(onSaved, setError);
        }}
      >
        <fieldset disabled={!canWrite} className="fieldset">
          <div className="grid-3">
            <Field label={t('spend.currency')} htmlFor="sp-currency">
              <input
                id="sp-currency"
                required
                pattern="[A-Z]{3}"
                maxLength={3}
                value={currency}
                onChange={(e) => {
                  setCurrency(e.target.value.toUpperCase());
                }}
              />
            </Field>
            <Field label={t('spend.limit')} htmlFor="sp-limit">
              <input
                id="sp-limit"
                type="number"
                min={0}
                step="0.01"
                required
                value={limit}
                onChange={(e) => {
                  setLimit(Number(e.target.value));
                }}
              />
            </Field>
            <Field label={t('spend.maxDaily')} htmlFor="sp-daily">
              <input
                id="sp-daily"
                type="number"
                min={0}
                step="0.01"
                required
                value={daily}
                onChange={(e) => {
                  setDaily(Number(e.target.value));
                }}
              />
            </Field>
          </div>
          <label className="checkbox">
            <input
              type="checkbox"
              checked={separate}
              onChange={(e) => {
                setSeparate(e.target.checked);
              }}
            />{' '}
            {t('spend.separateApprover')}
          </label>
          {canWrite && (
            <button type="submit" className="btn-primary">
              {t('common.save')}
            </button>
          )}
        </fieldset>
      </form>
    </Card>
  );
}
