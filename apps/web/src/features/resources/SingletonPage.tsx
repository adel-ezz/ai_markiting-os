import { useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { getResourceKind } from '@amos/shared';
import { useAsync } from '../../lib/use-async';
import { AsyncView, Card, PageHeader, SuccessAlert } from '../../ui';
import { ResourceForm } from './ResourceForm';
import { resourcesApi } from './resources-api';

/** Edit page for a per-company singleton (company profile, brand kit). */
export function SingletonPage({
  companyId,
  kind,
  canWrite,
  aside,
  onSaved,
}: {
  companyId: string;
  kind: string;
  canWrite: boolean;
  aside?: ReactNode;
  onSaved?: () => void;
}) {
  const { t } = useTranslation();
  const def = getResourceKind(kind);
  const client = resourcesApi(companyId, kind);
  const { state, reload } = useAsync(
    () => client.singleton().then((r) => r.data),
    [companyId, kind],
  );
  const [saved, setSaved] = useState(false);
  if (!def) return null;
  return (
    <div>
      <PageHeader
        title={t(`kinds.${kind}.title`)}
        subtitle={t(`kinds.${kind}.subtitle`, { defaultValue: '' })}
      />
      <div className={aside ? 'split' : undefined}>
        <Card>
          <AsyncView state={state} onRetry={reload}>
            {(row) => (
              <ResourceForm
                key={row?.version ?? 0}
                def={def}
                showName={false}
                initial={{
                  name: kind,
                  status: row?.status ?? def.initialStatus,
                  data: row?.data ?? def.data.parse({}),
                }}
                submitLabel={canWrite ? t('common.save') : t('common.readOnly')}
                onSubmit={async (d) => {
                  if (!canWrite) return;
                  setSaved(false);
                  await client.putSingleton({
                    data: d.data,
                    ...(row ? { version: row.version } : {}),
                  });
                  setSaved(true);
                  reload();
                  onSaved?.();
                }}
              />
            )}
          </AsyncView>
          {saved && <SuccessAlert message={t('common.saved')} />}
        </Card>
        {aside}
      </div>
    </div>
  );
}
