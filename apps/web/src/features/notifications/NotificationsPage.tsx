import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { NotificationView } from '@amos/shared';
import { api } from '../../lib/api-client';
import { useAsync } from '../../lib/use-async';
import { AsyncView, Card, EmptyState, ErrorAlert, PageHeader, formatDate } from '../../ui';
import { NOTIFICATIONS_CHANGED, notificationText } from './notifications';

type Inbox = { data: NotificationView[]; unread: number };

/** The signed-in member's own notifications (server and RLS restrict rows to the recipient). */
export function NotificationsPage({ companyId }: { companyId: string }) {
  const { t, i18n } = useTranslation();
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const base = `/companies/${companyId}/notifications`;
  const { state, reload } = useAsync(
    () => api.get<Inbox>(`${base}?unread=${String(unreadOnly)}`),
    [base, unreadOnly],
  );
  const act = (path: string) => {
    setError(null);
    api.post(path, {}).then(() => {
      window.dispatchEvent(new Event(NOTIFICATIONS_CHANGED));
      reload();
    }, setError);
  };
  return (
    <div>
      <PageHeader
        title={t('nav.notifications')}
        subtitle={t('notifications.subtitle')}
        actions={
          <button
            type="button"
            className="btn-secondary"
            onClick={() => {
              act(`${base}/read-all`);
            }}
          >
            {t('notifications.markAll')}
          </button>
        }
      />
      <div className="filter-bar">
        <label>
          <input
            type="checkbox"
            checked={unreadOnly}
            onChange={(e) => {
              setUnreadOnly(e.target.checked);
            }}
          />{' '}
          {t('notifications.unreadOnly')}
        </label>
      </div>
      {error !== null && <ErrorAlert error={error} />}
      <AsyncView state={state} onRetry={reload}>
        {(d) =>
          d.data.length === 0 ? (
            <EmptyState message={t('notifications.empty')} />
          ) : (
            <Card>
              <ul className="notification-list" data-testid="notifications">
                {d.data.map((n) => (
                  <li key={n.id} className={n.readAt ? 'read' : 'unread'}>
                    <div>
                      {!n.readAt && <span className="sr-only">{t('notifications.unread')}: </span>}
                      <a href={`#/c/${companyId}/${n.link}`}>{notificationText(t, n)}</a>
                      <p className="small muted">{formatDate(n.createdAt, i18n.language)}</p>
                    </div>
                    {!n.readAt && (
                      <button
                        type="button"
                        className="btn-secondary"
                        onClick={() => {
                          act(`${base}/${n.id}/read`);
                        }}
                      >
                        {t('notifications.markRead')}
                      </button>
                    )}
                  </li>
                ))}
              </ul>
            </Card>
          )
        }
      </AsyncView>
    </div>
  );
}
