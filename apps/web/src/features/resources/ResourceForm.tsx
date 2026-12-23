import { useState, type SubmitEvent } from 'react';
import { useTranslation } from 'react-i18next';
import type { FieldDef, ResourceKindDef } from '@amos/shared';
import { ErrorAlert, Field, TagInput } from '../../ui';

export interface ResourceDraft {
  name: string;
  status: string;
  data: Record<string, unknown>;
}

const asString = (v: unknown) =>
  typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '';
const asList = (v: unknown) =>
  Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [];

/** Form generated from the shared kind definition, so UI and API validation stay in sync. */
export function ResourceForm({
  def,
  initial,
  onSubmit,
  submitLabel,
  showName = !def.singleton,
}: {
  def: ResourceKindDef;
  initial: ResourceDraft;
  onSubmit: (draft: ResourceDraft) => Promise<unknown>;
  submitLabel: string;
  showName?: boolean;
}) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState<ResourceDraft>(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const set = (key: string, value: unknown) => {
    setDraft((d) => ({ ...d, data: { ...d.data, [key]: value } }));
  };
  const label = (f: FieldDef) => t(`fields.${def.kind}.${f.key}`, { defaultValue: f.key });

  const submit = (e: SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    onSubmit(draft)
      .catch((err: unknown) => {
        setError(err);
      })
      .finally(() => {
        setBusy(false);
      });
  };

  const input = (f: FieldDef) => {
    const id = `${def.kind}-${f.key}`;
    const v = draft.data[f.key];
    switch (f.type) {
      case 'textarea':
        return (
          <textarea
            id={id}
            rows={4}
            value={asString(v)}
            onChange={(e) => {
              set(f.key, e.target.value);
            }}
          />
        );
      case 'number':
        return (
          <input
            id={id}
            type="number"
            inputMode="decimal"
            value={asString(v)}
            onChange={(e) => {
              set(f.key, e.target.value === '' ? null : Number(e.target.value));
            }}
          />
        );
      case 'boolean':
        return (
          <input
            id={id}
            type="checkbox"
            checked={v === true}
            onChange={(e) => {
              set(f.key, e.target.checked);
            }}
          />
        );
      case 'select':
        return (
          <select
            id={id}
            value={asString(v)}
            onChange={(e) => {
              set(f.key, e.target.value);
            }}
          >
            {(f.options ?? []).map((o) => (
              <option key={o} value={o}>
                {t(`options.${o}`, { defaultValue: o })}
              </option>
            ))}
          </select>
        );
      case 'tags':
        return (
          <TagInput
            id={id}
            value={asList(v)}
            onChange={(list) => {
              set(f.key, list);
            }}
          />
        );
      case 'color-list':
        return (
          <div className="colors">
            <TagInput
              id={id}
              value={asList(v)}
              validate={(c) => /^#[0-9a-fA-F]{6}$/.test(c)}
              onChange={(list) => {
                set(f.key, list);
              }}
            />
            <div className="swatches" aria-hidden="true">
              {asList(v).map((c) => (
                <span key={c} className="swatch" style={{ background: c }} />
              ))}
            </div>
          </div>
        );
      case 'date':
      case 'datetime':
        return (
          <input
            id={id}
            type={f.type === 'date' ? 'date' : 'datetime-local'}
            value={asString(v).slice(0, f.type === 'date' ? 10 : 16)}
            onChange={(e) => {
              set(
                f.key,
                f.type === 'date'
                  ? e.target.value
                  : e.target.value
                    ? new Date(e.target.value).toISOString()
                    : '',
              );
            }}
          />
        );
      default:
        return (
          <input
            id={id}
            type={f.type === 'url' ? 'url' : 'text'}
            dir={f.type === 'url' ? 'ltr' : undefined}
            required={f.required}
            value={asString(v)}
            onChange={(e) => {
              set(f.key, e.target.value);
            }}
          />
        );
    }
  };

  return (
    <form className="form grid-form" onSubmit={submit} noValidate={false}>
      {showName && (
        <Field label={t('common.name')} htmlFor={`${def.kind}-name`}>
          <input
            id={`${def.kind}-name`}
            required
            value={draft.name}
            onChange={(e) => {
              setDraft((d) => ({ ...d, name: e.target.value }));
            }}
          />
        </Field>
      )}
      {def.fields.map((f) => (
        <Field key={f.key} label={label(f)} htmlFor={`${def.kind}-${f.key}`}>
          {input(f)}
        </Field>
      ))}
      {error !== null && <ErrorAlert error={error} />}
      <div className="form-actions">
        <button type="submit" disabled={busy}>
          {busy ? t('common.saving') : submitLabel}
        </button>
      </div>
    </form>
  );
}
