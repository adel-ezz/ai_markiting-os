import { useState, type SubmitEvent } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Permission,
  type AdConnectionView,
  type AdEntityView,
  type LeadHookCreated,
  type ResourceRecord,
} from '@amos/shared';
import { api } from '../../lib/api-client';
import { useAsync } from '../../lib/use-async';
import {
  AsyncView,
  Badge,
  Card,
  EmptyState,
  ErrorAlert,
  Field,
  MockBadge,
  SuccessAlert,
  formatDate,
  formatMoney,
} from '../../ui';

const CTAS = ['LEARN_MORE', 'SIGN_UP', 'SHOP_NOW', 'CONTACT_US', 'DOWNLOAD'] as const;
const GOALS = [
  'reach',
  'link_clicks',
  'leads',
  'conversions',
  'video_views',
  'app_installs',
] as const;

interface Props {
  base: string;
  companyId: string;
  connection: AdConnectionView;
  can: (p: Permission) => boolean;
  onChanged: () => void;
}

/**
 * One connected ad account: campaign → ad set → ad tree, per-level pause/resume requests,
 * connection settings, lead import and ad set / ad creation. Every platform change goes to the
 * approvals queue; nothing here writes to a platform directly.
 */
export function AdManager({ base, companyId, connection: c, can, onChanged }: Props) {
  const { t, i18n } = useTranslation();
  const url = `${base}/connections/${c.id}`;
  const tree = useAsync(() => api.get<{ data: AdEntityView[] }>(`${url}/structure`), [url]);
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState('');
  const [hook, setHook] = useState<LeadHookCreated | null>(null);
  const manageCampaigns = can(Permission.CAMPAIGNS_MANAGE);
  const run = (p: Promise<unknown>, message: string, reload = false) => {
    setError(null);
    setNotice('');
    p.then(() => {
      setNotice(message);
      if (reload) {
        tree.reload();
        onChanged();
      }
    }, setError);
  };
  const requestStatus = (e: AdEntityView, status: 'paused' | 'active') => {
    run(
      api.post(`${url}/actions`, {
        action: 'set_status',
        level: e.level,
        campaignId: e.id,
        status,
      }),
      t('integrations.sentForApproval'),
    );
  };

  return (
    <Card title={t('ads.manageTitle', { name: c.accountName })}>
      <p className="muted">
        {t(`integrations.platform.${c.platform}`)} · {c.currency}{' '}
        {c.mode === 'mock' ? <MockBadge /> : <Badge tone="warn">{t('ads.liveUnverified')}</Badge>}
      </p>
      {c.lastError && <div className="alert alert-error">{c.lastError}</div>}
      {notice && <SuccessAlert message={notice} />}
      {error !== null && <ErrorAlert error={error} />}

      <h3>{t('ads.structure')}</h3>
      <AsyncView state={tree.state} onRetry={tree.reload}>
        {(d) =>
          d.data.length === 0 ? (
            <EmptyState message={t('ads.noEntities')} />
          ) : (
            <div className="table-wrap">
              <table className="table" data-testid="ad-structure">
                <thead>
                  <tr>
                    <th scope="col">{t('ads.name')}</th>
                    <th scope="col">{t('ads.level')}</th>
                    <th scope="col">{t('integrations.col.status')}</th>
                    <th scope="col">{t('integrations.dailyBudget')}</th>
                    {manageCampaigns && <th scope="col">{t('common.actions')}</th>}
                  </tr>
                </thead>
                <tbody>
                  {ordered(d.data).map(({ e, depth }) => (
                    <tr key={`${e.level}:${e.id}`}>
                      <td style={{ paddingInlineStart: `${String(0.75 + depth * 1.5)}rem` }}>
                        {e.name}
                      </td>
                      <td>{t(`ads.levels.${e.level}`)}</td>
                      <td>
                        <Badge
                          tone={
                            e.status === 'active'
                              ? 'ok'
                              : e.status === 'paused'
                                ? 'warn'
                                : 'neutral'
                          }
                        >
                          {t(`ads.status.${e.status}`)}
                        </Badge>
                      </td>
                      <td>
                        {e.dailyBudget === null
                          ? '—'
                          : formatMoney(e.dailyBudget * 1_000_000, i18n.language, c.currency)}
                      </td>
                      {manageCampaigns && (
                        <td>
                          {e.status === 'active' && (
                            <button
                              type="button"
                              className="btn-secondary"
                              aria-label={t('ads.pauseNamed', { name: e.name })}
                              onClick={() => {
                                requestStatus(e, 'paused');
                              }}
                            >
                              {t('ads.pause')}
                            </button>
                          )}
                          {e.status === 'paused' && (
                            <button
                              type="button"
                              className="btn-secondary"
                              aria-label={t('ads.resumeNamed', { name: e.name })}
                              onClick={() => {
                                requestStatus(e, 'active');
                              }}
                            >
                              {t('ads.resume')}
                            </button>
                          )}
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        }
      </AsyncView>

      {can(Permission.INTEGRATIONS_MANAGE) && (
        <Settings
          url={url}
          connection={c}
          onSaved={() => {
            setNotice(t('ads.settingsSaved'));
            onChanged();
          }}
          onError={setError}
        />
      )}

      <AccountLimit
        url={url}
        connection={c}
        editable={can(Permission.SPEND_APPROVE)}
        onSaved={() => {
          setNotice(t('ads.limitSaved'));
          onChanged();
        }}
        onError={setError}
      />

      {can(Permission.INTEGRATIONS_MANAGE) && (
        <div className="row-actions">
          <button
            type="button"
            className="btn-secondary"
            onClick={() => {
              setError(null);
              setNotice('');
              api
                .post<{ supported: boolean; created: number; updated: number }>(`${url}/leads/sync`)
                .then((r) => {
                  setNotice(
                    r.supported
                      ? t('ads.leadsImported', { created: r.created, updated: r.updated })
                      : t('ads.leadsNotSupported'),
                  );
                  onChanged();
                }, setError);
            }}
          >
            {t('ads.importLeads')}
          </button>
          {c.platform === 'snapchat' && (
            <button
              type="button"
              className="btn-secondary"
              onClick={() => {
                setError(null);
                setNotice('');
                api.post<{ data: LeadHookCreated }>(`${url}/lead-hook`).then((r) => {
                  setHook(r.data);
                }, setError);
              }}
            >
              {t('ads.leadHook.create')}
            </button>
          )}
          {c.lastLeadSyncAt && (
            <span className="small muted">
              {t('ads.lastLeadSync', { at: formatDate(c.lastLeadSyncAt, i18n.language) })}
            </span>
          )}
        </div>
      )}

      {hook && (
        <div className="alert alert-ok" role="status">
          <p>
            {hook.secret
              ? t('ads.leadHook.createdMock')
              : t('ads.leadHook.createdLive', { forms: hook.forms ?? 0 })}
          </p>
          <p className="small">
            {t('ads.leadHook.url')}: <code dir="ltr">{hook.url}</code>
          </p>
          {hook.secret && (
            <p className="small">
              {t('ads.leadHook.secret')}: <code dir="ltr">{hook.secret}</code>
            </p>
          )}
          <p className="small muted">{t('ads.leadHook.once')}</p>
        </div>
      )}

      {can(Permission.SPEND_APPROVE) && tree.state.status === 'ready' && (
        <AdSetForm
          url={url}
          campaigns={tree.state.data.data.filter((e) => e.level === 'campaign')}
          onSent={() => {
            setNotice(t('integrations.sentForApproval'));
          }}
          onError={setError}
        />
      )}
      {manageCampaigns && tree.state.status === 'ready' && (
        <AdForm
          url={url}
          platform={c.platform}
          companyId={companyId}
          adSets={tree.state.data.data.filter((e) => e.level === 'ad_set')}
          onSent={() => {
            setNotice(t('integrations.sentForApproval'));
          }}
          onError={setError}
        />
      )}
    </Card>
  );
}

/** Depth-first order so each ad set follows its campaign and each ad its ad set. */
function ordered(items: AdEntityView[]) {
  const out: { e: AdEntityView; depth: number }[] = [];
  const children = (parent: string, level: AdEntityView['level']) =>
    items.filter((x) => x.level === level && x.parentId === parent);
  const placed = new Set<AdEntityView>();
  for (const camp of items.filter((x) => x.level === 'campaign')) {
    out.push({ e: camp, depth: 0 });
    placed.add(camp);
    for (const set of children(camp.id, 'ad_set')) {
      out.push({ e: set, depth: 1 });
      placed.add(set);
      for (const ad of children(set.id, 'ad')) {
        out.push({ e: ad, depth: 2 });
        placed.add(ad);
      }
    }
  }
  for (const e of items) if (!placed.has(e)) out.push({ e, depth: 0 });
  return out;
}

function Settings({
  url,
  connection,
  onSaved,
  onError,
}: {
  url: string;
  connection: AdConnectionView;
  onSaved: () => void;
  onError: (e: unknown) => void;
}) {
  const { t } = useTranslation();
  const [identityId, setIdentity] = useState(connection.identityId);
  const [autoSync, setAutoSync] = useState(connection.autoSync);
  const save = (e: SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    onError(null);
    api.put(`${url}/settings`, { identityId, autoSync }).then(onSaved, onError);
  };
  const id = connection.id.slice(0, 8);
  return (
    <form onSubmit={save} aria-label={t('ads.settings')}>
      <h3>{t('ads.settings')}</h3>
      <div className="grid-2">
        <Field
          label={t(`ads.identity.${connection.platform}`, { defaultValue: t('ads.identityLabel') })}
          hint={t('ads.identityHint')}
          htmlFor={`identity-${id}`}
        >
          <input
            id={`identity-${id}`}
            maxLength={100}
            pattern="[A-Za-z0-9_\-]*"
            dir="ltr"
            value={identityId}
            onChange={(e) => {
              setIdentity(e.target.value);
            }}
          />
        </Field>
        <div className="field">
          <label>
            <input
              type="checkbox"
              checked={autoSync}
              onChange={(e) => {
                setAutoSync(e.target.checked);
              }}
            />{' '}
            {t('ads.autoSync')}
          </label>
          <small className="muted">{t('ads.autoSyncHint')}</small>
        </div>
      </div>
      <button type="submit" className="btn-secondary">
        {t('common.save')}
      </button>
    </form>
  );
}

/** Account-level daily budget cap: tighter than, never instead of, the company spend controls. */
function AccountLimit({
  url,
  connection,
  editable,
  onSaved,
  onError,
}: {
  url: string;
  connection: AdConnectionView;
  editable: boolean;
  onSaved: () => void;
  onError: (e: unknown) => void;
}) {
  const { t } = useTranslation();
  const [value, setValue] = useState(
    connection.maxDailyBudget === null ? '' : String(connection.maxDailyBudget),
  );
  const id = `limit-${connection.id.slice(0, 8)}`;
  const save = (e: SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    onError(null);
    api
      .put(`${url}/limits`, { maxDailyBudget: value.trim() === '' ? null : Number(value) })
      .then(onSaved, onError);
  };
  if (!editable)
    return (
      <p className="small" data-testid="account-limit">
        {t('ads.accountLimit')}:{' '}
        {connection.maxDailyBudget === null
          ? t('ads.noAccountLimit')
          : `${String(connection.maxDailyBudget)} ${connection.currency}`}
      </p>
    );
  return (
    <form onSubmit={save} aria-label={t('ads.accountLimit')}>
      <Field label={t('ads.accountLimit')} hint={t('ads.accountLimitHint')} htmlFor={id}>
        <input
          id={id}
          type="number"
          min="0.01"
          step="0.01"
          dir="ltr"
          value={value}
          onChange={(e) => {
            setValue(e.target.value);
          }}
        />
      </Field>
      <button type="submit" className="btn-secondary">
        {t('common.save')}
      </button>
    </form>
  );
}

function AdSetForm({
  url,
  campaigns,
  onSent,
  onError,
}: {
  url: string;
  campaigns: AdEntityView[];
  onSent: () => void;
  onError: (e: unknown) => void;
}) {
  const { t } = useTranslation();
  const [campaignId, setCampaign] = useState('');
  const [name, setName] = useState('');
  const [dailyBudget, setBudget] = useState(20);
  const [goal, setGoal] = useState<(typeof GOALS)[number]>('link_clicks');
  const [countries, setCountries] = useState('SA');
  const [ageMin, setAgeMin] = useState(18);
  const [ageMax, setAgeMax] = useState(65);
  const camp = campaignId || campaigns[0]?.id || '';
  if (campaigns.length === 0) return null;
  const submit = (e: SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    onError(null);
    api
      .post(`${url}/ad-sets`, {
        campaignId: camp,
        name,
        dailyBudget,
        optimizationGoal: goal,
        countries: countries
          .split(/[\s,]+/)
          .map((x) => x.trim().toUpperCase())
          .filter(Boolean),
        ageMin,
        ageMax,
      })
      .then(() => {
        setName('');
        onSent();
      }, onError);
  };
  return (
    <form onSubmit={submit} aria-label={t('ads.newAdSet')}>
      <h3>{t('ads.newAdSet')}</h3>
      <p className="small muted">{t('ads.createdPaused')}</p>
      <div className="grid-3">
        <Field label={t('integrations.col.campaign')} htmlFor="as-campaign">
          <select
            id="as-campaign"
            value={camp}
            onChange={(e) => {
              setCampaign(e.target.value);
            }}
          >
            {campaigns.map((x) => (
              <option key={x.id} value={x.id}>
                {x.name}
              </option>
            ))}
          </select>
        </Field>
        <Field label={t('ads.name')} htmlFor="as-name">
          <input
            id="as-name"
            required
            maxLength={200}
            value={name}
            onChange={(e) => {
              setName(e.target.value);
            }}
          />
        </Field>
        <Field label={t('integrations.dailyBudget')} htmlFor="as-budget">
          <input
            id="as-budget"
            type="number"
            min={1}
            step="0.01"
            required
            value={dailyBudget}
            onChange={(e) => {
              setBudget(Number(e.target.value));
            }}
          />
        </Field>
        <Field label={t('ads.goal')} htmlFor="as-goal">
          <select
            id="as-goal"
            value={goal}
            onChange={(e) => {
              setGoal(e.target.value as (typeof GOALS)[number]);
            }}
          >
            {GOALS.map((g) => (
              <option key={g} value={g}>
                {t(`ads.goals.${g}`)}
              </option>
            ))}
          </select>
        </Field>
        <Field label={t('ads.countries')} hint={t('ads.countriesHint')} htmlFor="as-countries">
          <input
            id="as-countries"
            required
            dir="ltr"
            value={countries}
            onChange={(e) => {
              setCountries(e.target.value);
            }}
          />
        </Field>
        <Field label={t('ads.ages')} htmlFor="as-age-min">
          <span className="row-actions">
            <input
              id="as-age-min"
              type="number"
              min={13}
              max={65}
              aria-label={t('ads.ageMin')}
              value={ageMin}
              onChange={(e) => {
                setAgeMin(Number(e.target.value));
              }}
            />
            <input
              type="number"
              min={13}
              max={65}
              aria-label={t('ads.ageMax')}
              value={ageMax}
              onChange={(e) => {
                setAgeMax(Number(e.target.value));
              }}
            />
          </span>
        </Field>
      </div>
      <button type="submit" className="btn-primary">
        {t('integrations.requestApproval')}
      </button>
    </form>
  );
}

function AdForm({
  url,
  platform,
  companyId,
  adSets,
  onSent,
  onError,
}: {
  url: string;
  platform: string;
  companyId: string;
  adSets: AdEntityView[];
  onSent: () => void;
  onError: (e: unknown) => void;
}) {
  const { t } = useTranslation();
  const creatives = useAsync(
    () =>
      api.get<{ data: ResourceRecord[] }>(
        `/companies/${companyId}/resources/creative?status=approved&limit=100`,
      ),
    [companyId],
  );
  const [adSetId, setAdSet] = useState('');
  const [creativeId, setCreative] = useState('');
  const [name, setName] = useState('');
  const [headline, setHeadline] = useState('');
  const [linkUrl, setLink] = useState('https://');
  const [cta, setCta] = useState<(typeof CTAS)[number]>('LEARN_MORE');
  const [more, setMore] = useState('');
  const [descriptions, setDescriptions] = useState('');
  const [longHeadline, setLongHeadline] = useState('');
  const [businessName, setBusinessName] = useState('');
  const [squareId, setSquare] = useState('');
  const google = platform === 'google';
  const lines = (v: string) =>
    v
      .split('\n')
      .map((x) => x.trim())
      .filter(Boolean);
  if (adSets.length === 0) return null;
  const set = adSetId || adSets[0]?.id || '';
  const list = creatives.state.status === 'ready' ? creatives.state.data.data : [];
  const cr = creativeId || list[0]?.id || '';
  const submit = (e: SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    onError(null);
    api
      .post(`${url}/ads`, {
        adSetId: set,
        creativeId: cr,
        name,
        headline,
        linkUrl,
        callToAction: cta,
        ...(google && lines(more).length ? { headlines: lines(more) } : {}),
        ...(google && lines(descriptions).length ? { descriptions: lines(descriptions) } : {}),
        ...(google && longHeadline.trim() ? { longHeadline: longHeadline.trim() } : {}),
        ...(google && businessName.trim() ? { businessName: businessName.trim() } : {}),
        ...(google && squareId ? { squareCreativeId: squareId } : {}),
      })
      .then(() => {
        setName('');
        onSent();
      }, onError);
  };
  return (
    <form onSubmit={submit} aria-label={t('ads.newAd')}>
      <h3>{t('ads.newAd')}</h3>
      <p className="small muted">{t('ads.adHint')}</p>
      {creatives.state.status === 'ready' && list.length === 0 ? (
        <EmptyState message={t('ads.noApprovedCreatives')} />
      ) : (
        <>
          <div className="grid-3">
            <Field label={t('ads.levels.ad_set')} htmlFor="ad-set">
              <select
                id="ad-set"
                value={set}
                onChange={(e) => {
                  setAdSet(e.target.value);
                }}
              >
                {adSets.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.name}
                  </option>
                ))}
              </select>
            </Field>
            <Field label={t('ads.creative')} htmlFor="ad-creative">
              <select
                id="ad-creative"
                value={cr}
                onChange={(e) => {
                  setCreative(e.target.value);
                }}
              >
                {list.map((x) => (
                  <option key={x.id} value={x.id}>
                    {x.name}
                  </option>
                ))}
              </select>
            </Field>
            <Field label={t('ads.name')} htmlFor="ad-name">
              <input
                id="ad-name"
                required
                maxLength={200}
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                }}
              />
            </Field>
            <Field label={t('ads.headline')} htmlFor="ad-headline">
              <input
                id="ad-headline"
                required
                maxLength={100}
                value={headline}
                onChange={(e) => {
                  setHeadline(e.target.value);
                }}
              />
            </Field>
            <Field label={t('ads.link')} htmlFor="ad-link">
              <input
                id="ad-link"
                type="url"
                required
                dir="ltr"
                pattern="https://.+"
                value={linkUrl}
                onChange={(e) => {
                  setLink(e.target.value);
                }}
              />
            </Field>
            <Field label={t('ads.cta')} htmlFor="ad-cta">
              <select
                id="ad-cta"
                value={cta}
                onChange={(e) => {
                  setCta(e.target.value as (typeof CTAS)[number]);
                }}
              >
                {CTAS.map((x) => (
                  <option key={x} value={x}>
                    {t(`ads.ctas.${x}`)}
                  </option>
                ))}
              </select>
            </Field>
          </div>
          {google && (
            <fieldset>
              <legend>{t('ads.google.legend')}</legend>
              <p className="small muted">{t('ads.google.hint')}</p>
              <div className="grid-2">
                <Field label={t('ads.google.moreHeadlines')} htmlFor="ad-more-headlines">
                  <textarea
                    id="ad-more-headlines"
                    rows={4}
                    value={more}
                    onChange={(e) => {
                      setMore(e.target.value);
                    }}
                  />
                </Field>
                <Field label={t('ads.google.descriptions')} htmlFor="ad-descriptions">
                  <textarea
                    id="ad-descriptions"
                    rows={4}
                    value={descriptions}
                    onChange={(e) => {
                      setDescriptions(e.target.value);
                    }}
                  />
                </Field>
                <Field label={t('ads.google.longHeadline')} htmlFor="ad-long-headline">
                  <input
                    id="ad-long-headline"
                    maxLength={90}
                    value={longHeadline}
                    onChange={(e) => {
                      setLongHeadline(e.target.value);
                    }}
                  />
                </Field>
                <Field label={t('ads.google.businessName')} htmlFor="ad-business">
                  <input
                    id="ad-business"
                    maxLength={25}
                    value={businessName}
                    onChange={(e) => {
                      setBusinessName(e.target.value);
                    }}
                  />
                </Field>
                <Field label={t('ads.google.square')} htmlFor="ad-square">
                  <select
                    id="ad-square"
                    value={squareId}
                    onChange={(e) => {
                      setSquare(e.target.value);
                    }}
                  >
                    <option value="">{t('ads.google.noSquare')}</option>
                    {list.map((x) => (
                      <option key={x.id} value={x.id}>
                        {x.name}
                      </option>
                    ))}
                  </select>
                </Field>
              </div>
            </fieldset>
          )}
          <button type="submit" className="btn-primary" disabled={!cr}>
            {t('integrations.requestApproval')}
          </button>
        </>
      )}
    </form>
  );
}
