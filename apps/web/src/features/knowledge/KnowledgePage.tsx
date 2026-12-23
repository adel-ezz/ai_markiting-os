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
  PageHeader,
  SuccessAlert,
  formatDate,
} from '../../ui';

interface Doc {
  id: string;
  title: string;
  sourceType: string;
  charCount: number;
  createdAt: string;
}
interface Hit {
  documentId: string;
  title: string;
  content: string;
}

export function KnowledgePage({ companyId, canWrite }: { companyId: string; canWrite: boolean }) {
  const { t, i18n } = useTranslation();
  const base = `/companies/${companyId}/knowledge`;
  const { state, reload } = useAsync(
    () => api.get<{ data: Doc[] }>(`${base}/documents`).then((r) => r.data),
    [companyId],
  );
  const [title, setTitle] = useState('');
  const [content, setContent] = useState('');
  const [query, setQuery] = useState('');
  const [hits, setHits] = useState<Hit[] | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [notice, setNotice] = useState('');

  const add = (e: SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    setError(null);
    api.post(`${base}/documents`, { title, content, sourceType: 'manual' }).then(() => {
      setTitle('');
      setContent('');
      reload();
    }, setError);
  };
  const search = (e: SubmitEvent<HTMLFormElement>) => {
    e.preventDefault();
    api.get<{ data: Hit[] }>(`${base}/search?q=${encodeURIComponent(query)}`).then((r) => {
      setHits(r.data);
    }, setError);
  };

  return (
    <div>
      <PageHeader
        title={t('knowledge.title')}
        subtitle={t('knowledge.subtitle')}
        {...(canWrite
          ? {
              actions: (
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    setError(null);
                    api.post<{ reindexed: number }>(`${base}/reindex`).then((r) => {
                      setNotice(t('knowledge.reindexed', { count: r.reindexed }));
                    }, setError);
                  }}
                >
                  {t('knowledge.reindex')}
                </button>
              ),
            }
          : {})}
      />
      {notice && <SuccessAlert message={notice} />}
      {error !== null && <ErrorAlert error={error} />}
      <div className="split">
        <Card title={t('knowledge.search')}>
          <form className="form inline-2" onSubmit={search} role="search">
            <label htmlFor="kq" className="sr-only">
              {t('knowledge.search')}
            </label>
            <input
              id="kq"
              value={query}
              minLength={2}
              required
              onChange={(e) => {
                setQuery(e.target.value);
              }}
            />
            <button type="submit">{t('knowledge.search')}</button>
          </form>
          {hits &&
            (hits.length === 0 ? (
              <p className="muted">{t('knowledge.noHits')}</p>
            ) : (
              <ul className="hits">
                {hits.map((h, i) => (
                  <li key={i}>
                    <strong>{h.title}</strong>
                    <p>{h.content.slice(0, 300)}</p>
                  </li>
                ))}
              </ul>
            ))}
        </Card>
        {canWrite && (
          <Card title={t('knowledge.add')}>
            <form className="form" onSubmit={add}>
              <Field label={t('knowledge.docTitle')} htmlFor="kt">
                <input
                  id="kt"
                  required
                  maxLength={200}
                  value={title}
                  onChange={(e) => {
                    setTitle(e.target.value);
                  }}
                />
              </Field>
              <Field label={t('knowledge.content')} htmlFor="kc">
                <textarea
                  id="kc"
                  required
                  rows={6}
                  value={content}
                  onChange={(e) => {
                    setContent(e.target.value);
                  }}
                />
              </Field>
              <div className="form-actions">
                <button type="submit">{t('common.save')}</button>
              </div>
            </form>
          </Card>
        )}
      </div>
      <AsyncView state={state} onRetry={reload}>
        {(docs) =>
          docs.length === 0 ? (
            <EmptyState message={t('knowledge.empty')} />
          ) : (
            <div className="table-wrap">
              <table className="table">
                <thead>
                  <tr>
                    <th scope="col">{t('knowledge.docTitle')}</th>
                    <th scope="col">{t('knowledge.size')}</th>
                    <th scope="col">{t('common.updated')}</th>
                    <th scope="col">
                      <span className="sr-only">{t('common.actions')}</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {docs.map((d) => (
                    <tr key={d.id}>
                      <td>{d.title}</td>
                      <td className="muted">{d.charCount.toLocaleString(i18n.language)}</td>
                      <td className="muted">{formatDate(d.createdAt, i18n.language)}</td>
                      <td className="row-actions">
                        {canWrite && (
                          <ConfirmButton
                            label={t('common.delete')}
                            confirm={t('common.confirmDelete', { item: d.title })}
                            onConfirm={() => {
                              api.del(`${base}/documents/${d.id}`).then(reload, setError);
                            }}
                          />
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
