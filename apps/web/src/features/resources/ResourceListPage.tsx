import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { getResourceKind, type ResourceRecord } from '@amos/shared';
import { useAsync } from '../../lib/use-async';
import {
  AsyncView,
  Badge,
  Card,
  ConfirmButton,
  EmptyState,
  ErrorAlert,
  PageHeader,
  formatDate,
} from '../../ui';
import { ResourceForm } from './ResourceForm';
import { resourcesApi } from './resources-api';

/** Generic list + create/edit page for any non-singleton resource kind. */
export function ResourceListPage({
  companyId,
  kind,
  canWrite,
  summary,
  extraActions,
  allowCreate = true,
  allowEdit = true,
  refreshKey = 0,
}: {
  companyId: string;
  kind: string;
  canWrite: boolean;
  summary?: (r: ResourceRecord) => string;
  extraActions?: (r: ResourceRecord, reload: () => void) => React.ReactNode;
  /** Hide the generic create form (for kinds created by a dedicated generator). */
  allowCreate?: boolean;
  allowEdit?: boolean;
  /** Changes when the list should refetch (e.g. after a generator creates an item). */
  refreshKey?: number;
}) {
  const { t, i18n } = useTranslation();
  const def = getResourceKind(kind);
  const client = resourcesApi(companyId, kind);
  const { state, reload } = useAsync(
    () => client.list().then((r) => r.data),
    [companyId, kind, refreshKey],
  );
  const [editing, setEditing] = useState<ResourceRecord | 'new' | null>(null);
  const [error, setError] = useState<unknown>(null);
  if (!def) return null;

  // Kinds with required data (e.g. generated plans) have no blank draft; they use a generator.
  const blank = def.data.safeParse({});
  const emptyDraft = {
    name: '',
    status: def.initialStatus,
    data: blank.success ? blank.data : {},
  };

  return (
    <div>
      <PageHeader
        title={t(`kinds.${kind}.title`)}
        subtitle={t(`kinds.${kind}.subtitle`, { defaultValue: '' })}
        actions={
          canWrite && allowCreate && editing === null ? (
            <button
              type="button"
              onClick={() => {
                setEditing('new');
              }}
            >
              {t('common.add', { item: t(`kinds.${kind}.singular`) })}
            </button>
          ) : null
        }
      />
      {editing !== null && (
        <Card
          title={
            editing === 'new'
              ? t('common.add', { item: t(`kinds.${kind}.singular`) })
              : editing.name
          }
          actions={
            <button
              type="button"
              className="btn-secondary"
              onClick={() => {
                setEditing(null);
              }}
            >
              {t('common.cancel')}
            </button>
          }
        >
          <ResourceForm
            def={def}
            initial={
              editing === 'new'
                ? emptyDraft
                : { name: editing.name, status: editing.status, data: editing.data }
            }
            submitLabel={t('common.save')}
            onSubmit={async (d) => {
              if (editing === 'new') await client.create(d);
              else
                await client.update(editing.id, {
                  name: d.name,
                  data: d.data,
                  version: editing.version,
                });
              setEditing(null);
              reload();
            }}
          />
        </Card>
      )}
      {error !== null && <ErrorAlert error={error} />}
      <AsyncView state={state} onRetry={reload}>
        {(rows) =>
          rows.length === 0 ? (
            <EmptyState message={t(`kinds.${kind}.empty`)} />
          ) : (
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th scope="col">{t('common.name')}</th>
                    <th scope="col">{t('common.status')}</th>
                    {summary && <th scope="col">{t('common.details')}</th>}
                    <th scope="col">{t('common.updated')}</th>
                    <th scope="col">
                      <span className="sr-only">{t('common.actions')}</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {rows.map((r) => (
                    <tr key={r.id}>
                      <td>{r.name}</td>
                      <td>
                        <Badge
                          tone={
                            ['active', 'approved', 'published', 'complete'].includes(r.status)
                              ? 'ok'
                              : 'neutral'
                          }
                        >
                          {t(`status.${r.status}`, { defaultValue: r.status })}
                        </Badge>
                      </td>
                      {summary && <td className="muted">{summary(r)}</td>}
                      <td className="muted">{formatDate(r.updatedAt, i18n.language)}</td>
                      <td className="row-actions">
                        {extraActions?.(r, reload)}
                        {canWrite && (
                          <>
                            {allowEdit && (
                              <button
                                type="button"
                                className="btn-secondary"
                                onClick={() => {
                                  setEditing(r);
                                }}
                              >
                                {t('common.edit')}
                              </button>
                            )}
                            <ConfirmButton
                              label={t('common.delete')}
                              confirm={t('common.confirmDelete', { item: r.name })}
                              onConfirm={() => {
                                client.remove(r.id).then(reload, setError);
                              }}
                            />
                          </>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )
        }
      </AsyncView>
    </div>
  );
}
