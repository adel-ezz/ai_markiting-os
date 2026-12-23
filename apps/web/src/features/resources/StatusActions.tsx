import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { getResourceKind, type Permission, type ResourceRecord } from '@amos/shared';
import { ErrorAlert } from '../../ui';
import { resourcesApi } from './resources-api';

/**
 * Buttons for the status transitions a kind allows from the current status. Transitions that need
 * an extra permission (e.g. approval) are shown only to users who hold it; the server re-checks.
 */
export function StatusActions({
  companyId,
  record,
  can,
  canWrite,
  onChanged,
}: {
  companyId: string;
  record: ResourceRecord;
  can: (p: Permission) => boolean;
  canWrite: boolean;
  onChanged: () => void;
}) {
  const { t } = useTranslation();
  const [error, setError] = useState<unknown>(null);
  const def = getResourceKind(record.kind);
  if (!def?.transitions || !canWrite) return null;
  const targets = (def.transitions[record.status] ?? []).filter((to) => {
    const extra = def.transitionPermissions?.[to];
    return !extra || can(extra);
  });
  return (
    <>
      {targets.map((to) => (
        <button
          key={to}
          type="button"
          className={to === 'approved' ? '' : 'btn-secondary'}
          onClick={() => {
            setError(null);
            resourcesApi(companyId, record.kind)
              .update(record.id, { status: to, version: record.version })
              .then(onChanged, setError);
          }}
        >
          {t(`transition.${to}`, { defaultValue: to })}
        </button>
      ))}
      {error !== null && <ErrorAlert error={error} />}
    </>
  );
}
