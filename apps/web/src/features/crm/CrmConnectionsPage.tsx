import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  CRM_PROVIDERS,
  LEAD_STAGES,
  Permission,
  ZOHO_DATA_CENTERS,
  type CrmConnectionView,
  type CrmMapping,
  type CrmProvider,
  type CrmSyncResult,
  type LeadHookCreated,
  type LeadHookView,
  type LeadStage,
} from '@amos/shared';
import { api } from '../../lib/api-client';
import { useAsync } from '../../lib/use-async';
import {
  AsyncView,
  Badge,
  Card,
  ConfirmButton,
  EmptyState,
  ErrorAlert,
  Field,
  PageHeader,
  SuccessAlert,
  formatDate,
} from '../../ui';

/**
 * CRM connections and lead webhooks (Phase 20, ADR-0033). Connections are read-only pulls from
 * the customer's own CRM; credentials are write-only and never shown again after saving.
 */
export function CrmConnectionsPage({
  companyId,
  can,
}: {
  companyId: string;
  can: (p: Permission) => boolean;
}) {
  const { t } = useTranslation();
  const base = `/companies/${companyId}/crm`;
  const admin = can(Permission.INTEGRATIONS_MANAGE);
  const sync = can(Permission.CRM_MANAGE);
  const [error, setError] = useState<unknown>(null);
  const [message, setMessage] = useState('');
  const conns = useAsync(
    () => api.get<{ data: CrmConnectionView[] }>(`${base}/connections`),
    [base],
  );
  const done = (msg: string) => {
    setError(null);
    setMessage(msg);
    conns.reload();
  };
  const fail = (e: unknown) => {
    setMessage('');
    setError(e);
  };
  return (
    <>
      <PageHeader title={t('crmConn.title')} subtitle={t('crmConn.subtitle')} />
      {error !== null && <ErrorAlert error={error} />}
      {message && <SuccessAlert message={message} />}
      <Card title={t('crmConn.connections')}>
        <AsyncView state={conns.state} onRetry={conns.reload}>
          {(d) =>
            d.data.length === 0 ? (
              <EmptyState message={t('crmConn.empty')} />
            ) : (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th scope="col">{t('crmConn.name')}</th>
                      <th scope="col">{t('crmConn.status')}</th>
                      <th scope="col">{t('crmConn.lastSync')}</th>
                      {(admin || sync) && <th scope="col">{t('common.actions')}</th>}
                    </tr>
                  </thead>
                  <tbody>
                    {d.data.map((c) => (
                      <ConnectionRow
                        key={c.id}
                        c={c}
                        base={base}
                        admin={admin}
                        sync={sync}
                        onDone={done}
                        onError={fail}
                      />
                    ))}
                  </tbody>
                </table>
              </div>
            )
          }
        </AsyncView>
      </Card>
      {admin && (
        <Card title={t('crmConn.add')}>
          <AddConnection base={base} onDone={done} onError={fail} />
        </Card>
      )}
      <Hooks base={base} admin={admin} onError={fail} />
    </>
  );
}

function ConnectionRow({
  c,
  base,
  admin,
  sync,
  onDone,
  onError,
}: {
  c: CrmConnectionView;
  base: string;
  admin: boolean;
  sync: boolean;
  onDone: (msg: string) => void;
  onError: (e: unknown) => void;
}) {
  const { t, i18n } = useTranslation();
  const [busy, setBusy] = useState(false);
  const url = `${base}/connections/${c.id}`;
  return (
    <tr>
      <td>
        {c.name}
        <div className="muted small">
          {t(`crmConn.providers.${c.provider}`)}
          {c.settings.dataCenter ? ` · ${c.settings.dataCenter}` : ''}
          {c.settings.instanceUrl ? (
            <>
              {' · '}
              <span dir="ltr">{c.settings.instanceUrl}</span>
            </>
          ) : null}
        </div>
      </td>
      <td>
        <Badge tone={c.status === 'active' ? 'ok' : 'danger'}>
          {t(`crmConn.statuses.${c.status}`)}
        </Badge>
        {c.lastError && <div className="muted small">{c.lastError}</div>}
        <div className="muted small">
          {c.autoSync ? t('crmConn.autoSyncOn') : t('crmConn.autoSyncOff')}
        </div>
      </td>
      <td>{c.lastSyncAt ? formatDate(c.lastSyncAt, i18n.language) : t('crmConn.never')}</td>
      {(admin || sync) && (
        <td>
          <span className="row-actions">
            {sync && (
              <button
                type="button"
                className="btn-secondary"
                disabled={busy}
                onClick={() => {
                  setBusy(true);
                  api
                    .post<{ data: CrmSyncResult }>(`${url}/sync`)
                    .then(
                      (r) => {
                        onDone(t('crmConn.synced', { ...r.data }));
                      },
                      (e: unknown) => {
                        onError(e);
                      },
                    )
                    .finally(() => {
                      setBusy(false);
                    });
                }}
              >
                {busy ? t('crmConn.syncing') : t('crmConn.syncNow')}
              </button>
            )}
            {admin && (
              <button
                type="button"
                className="btn-secondary"
                onClick={() => {
                  api.put(url, { autoSync: !c.autoSync }).then(() => {
                    onDone(t('crmConn.saved'));
                  }, onError);
                }}
              >
                {c.autoSync ? t('crmConn.pause') : t('crmConn.resume')}
              </button>
            )}
            {admin && (
              <ConfirmButton
                label={t('crmConn.remove')}
                confirm={t('crmConn.removeConfirm', { name: c.name })}
                onConfirm={() => {
                  api.del(url).then(() => {
                    onDone(t('crmConn.removed'));
                  }, onError);
                }}
              />
            )}
          </span>
        </td>
      )}
    </tr>
  );
}

/** "CRM value = stage" lines → status map; unknown stages are reported, not dropped silently. */
export function parseStatusMap(text: string): { map: Record<string, LeadStage>; bad: string[] } {
  const map: Record<string, LeadStage> = {};
  const bad: string[] = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    const i = line.lastIndexOf('=');
    const key = line.slice(0, i).trim();
    const stage = line.slice(i + 1).trim() as LeadStage;
    if (i < 1 || !key || !(LEAD_STAGES as readonly string[]).includes(stage)) bad.push(line.trim());
    else map[key] = stage;
  }
  return { map, bad };
}

function AddConnection({
  base,
  onDone,
  onError,
}: {
  base: string;
  onDone: (msg: string) => void;
  onError: (e: unknown) => void;
}) {
  const { t } = useTranslation();
  const [provider, setProvider] = useState<CrmProvider>('hubspot');
  const [v, setV] = useState<Record<string, string>>({ currency: 'USD', dataCenter: 'com' });
  const set = (k: string) => (e: { target: { value: string } }) => {
    setV((cur) => ({ ...cur, [k]: e.target.value }));
  };
  const input = (k: string, type = 'text', dir: 'ltr' | 'auto' = 'ltr') => (
    <Field label={t(`crmConn.fields.${k}`)} htmlFor={`crm-${k}`}>
      <input
        id={`crm-${k}`}
        type={type}
        dir={dir}
        autoComplete="off"
        value={v[k] ?? ''}
        onChange={set(k)}
      />
    </Field>
  );
  const secrets: Record<CrmProvider, string[]> = {
    hubspot: ['accessToken'],
    zoho: ['clientId', 'clientSecret', 'refreshToken'],
    salesforce: ['instanceUrl', 'clientId', 'clientSecret'],
  };
  const mapped = ['campaignField', 'platformField', 'valueField', 'bookedField', 'attendedField'];
  return (
    <form
      onSubmit={(e) => {
        e.preventDefault();
        const status = parseStatusMap(v.statusMap ?? '');
        if (status.bad.length) {
          onError(new Error(t('crmConn.badStatusMap', { lines: status.bad.join(', ') })));
          return;
        }
        const mapping: CrmMapping = { statusMap: status.map };
        for (const k of [...mapped, 'statusField'] as const) {
          const val = v[k]?.trim();
          if (val) mapping[k as Exclude<keyof CrmMapping, 'statusMap'>] = val;
        }
        const body: Record<string, unknown> = {
          provider,
          name: v.name ?? '',
          currency: v.currency ?? 'USD',
          mapping,
        };
        if (provider === 'zoho') body.dataCenter = v.dataCenter;
        for (const k of secrets[provider]) body[k] = v[k] ?? '';
        api.post(`${base}/connections`, body).then(() => {
          setV({ currency: 'USD', dataCenter: 'com' });
          onDone(t('crmConn.created'));
        }, onError);
      }}
    >
      <p className="muted small">{t(`crmConn.help.${provider}`)}</p>
      <div className="grid-2">
        <Field label={t('crmConn.provider')} htmlFor="crm-provider">
          <select
            id="crm-provider"
            value={provider}
            onChange={(e) => {
              setProvider(e.target.value as CrmProvider);
            }}
          >
            {CRM_PROVIDERS.map((p) => (
              <option key={p} value={p}>
                {t(`crmConn.providers.${p}`)}
              </option>
            ))}
          </select>
        </Field>
        {input('name', 'text', 'auto')}
        {input('currency')}
        {provider === 'zoho' && (
          <Field label={t('crmConn.fields.dataCenter')} htmlFor="crm-dataCenter">
            <select id="crm-dataCenter" value={v.dataCenter} onChange={set('dataCenter')}>
              {ZOHO_DATA_CENTERS.map((d) => (
                <option key={d} value={d}>
                  {d}
                </option>
              ))}
            </select>
          </Field>
        )}
        {secrets[provider].map((k) =>
          input(k, k === 'instanceUrl' || k === 'clientId' ? 'text' : 'password'),
        )}
      </div>
      <details>
        <summary>{t('crmConn.mapping')}</summary>
        <p className="muted small">{t('crmConn.mappingHint')}</p>
        <div className="grid-2">
          {input('statusField')}
          {mapped.map((k) => input(k))}
        </div>
        <Field
          label={t('crmConn.fields.statusMap')}
          htmlFor="crm-statusMap"
          hint={t('crmConn.statusMapHint', { stages: LEAD_STAGES.join(', ') })}
        >
          <textarea
            id="crm-statusMap"
            rows={4}
            dir="auto"
            value={v.statusMap ?? ''}
            onChange={set('statusMap')}
          />
        </Field>
      </details>
      <button type="submit">{t('crmConn.save')}</button>
    </form>
  );
}

function Hooks({
  base,
  admin,
  onError,
}: {
  base: string;
  admin: boolean;
  onError: (e: unknown) => void;
}) {
  const { t, i18n } = useTranslation();
  const hooks = useAsync(() => api.get<{ data: LeadHookView[] }>(`${base}/hooks`), [base]);
  const [name, setName] = useState('');
  const [currency, setCurrency] = useState('USD');
  const [created, setCreated] = useState<LeadHookCreated | null>(null);
  return (
    <Card title={t('crmConn.hooks')}>
      <p className="muted small">{t('crmConn.hooksHint')}</p>
      <pre className="small" dir="ltr">
        {`POST <url>
x-amos-timestamp: <unix seconds>
x-amos-signature: hex(HMAC-SHA256(secret, timestamp + "." + body))

{"events":[{"externalId":"123","stage":"booked","email":"a@example.com",
  "platform":"meta","campaignId":"<ad campaign id>","value":1500}]}`}
      </pre>
      {created && (
        <div role="status" className="alert alert-ok">
          <p>{t('crmConn.hookCreated')}</p>
          <p>
            {t('crmConn.hookUrl')}: <code dir="ltr">{created.url}</code>
          </p>
          {created.secret && (
            <p>
              {t('crmConn.hookSecret')}: <code dir="ltr">{created.secret}</code>
            </p>
          )}
        </div>
      )}
      <AsyncView state={hooks.state} onRetry={hooks.reload}>
        {(d) =>
          d.data.length === 0 ? (
            <EmptyState message={t('crmConn.noHooks')} />
          ) : (
            <ul className="small">
              {d.data.map((h) => (
                <li key={h.id}>
                  <strong>{h.name}</strong> · {t(`crmConn.hookKinds.${h.kind}`)} ·{' '}
                  {t(`crmConn.hookStatus.${h.status}`)} ·{' '}
                  {t('crmConn.hookCounts', {
                    received: h.receivedCount,
                    rejected: h.rejectedCount,
                  })}
                  {h.lastReceivedAt && ` · ${formatDate(h.lastReceivedAt, i18n.language)}`}
                  {admin && (
                    <>
                      {' '}
                      <button
                        type="button"
                        className="btn-secondary"
                        onClick={() => {
                          api
                            .put(`${base}/hooks/${h.id}/status`, {
                              status: h.status === 'active' ? 'disabled' : 'active',
                            })
                            .then(hooks.reload, onError);
                        }}
                      >
                        {h.status === 'active' ? t('crmConn.disable') : t('crmConn.enable')}
                      </button>{' '}
                      <ConfirmButton
                        label={t('crmConn.remove')}
                        confirm={t('crmConn.removeConfirm', { name: h.name })}
                        onConfirm={() => {
                          api.del(`${base}/hooks/${h.id}`).then(hooks.reload, onError);
                        }}
                      />
                    </>
                  )}
                </li>
              ))}
            </ul>
          )
        }
      </AsyncView>
      {admin && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            api.post<{ data: LeadHookCreated }>(`${base}/hooks`, { name, currency }).then((r) => {
              setCreated(r.data);
              setName('');
              hooks.reload();
            }, onError);
          }}
        >
          <div className="grid-2">
            <Field label={t('crmConn.fields.name')} htmlFor="hook-name">
              <input
                id="hook-name"
                dir="auto"
                required
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                }}
              />
            </Field>
            <Field label={t('crmConn.fields.currency')} htmlFor="hook-currency">
              <input
                id="hook-currency"
                dir="ltr"
                value={currency}
                onChange={(e) => {
                  setCurrency(e.target.value.toUpperCase());
                }}
              />
            </Field>
          </div>
          <button type="submit">{t('crmConn.createHook')}</button>
        </form>
      )}
    </Card>
  );
}
