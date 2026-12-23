import { useEffect, useState } from 'react';
import type { TFunction } from 'i18next';
import type { NotificationView } from '@amos/shared';
import { api } from '../../lib/api-client';

/** Window event fired after the user changes read state, so the bell refreshes at once. */
export const NOTIFICATIONS_CHANGED = 'amos:notifications-changed';
const POLL_MS = 30_000;

export function notificationText(t: TFunction, n: NotificationView): string {
  const p = n.params;
  const s = (k: string) => (typeof p[k] === 'string' ? p[k] : '');
  return t(`notifications.kinds.${n.kind}`, {
    actionType: s('actionType'),
    title: s('title'),
    campaignId: s('campaignId'),
    decision: s('decision') ? t(`notifications.decisions.${s('decision')}`) : '',
  });
}

/** Unread count for the bell: polled, refreshed on focus and after local changes. */
export function useUnreadCount(companyId: string): number {
  const [count, setCount] = useState(0);
  useEffect(() => {
    let alive = true;
    const load = () => {
      api
        .get<{ unread: number }>(`/companies/${companyId}/notifications?unread=true`)
        .then((r) => {
          if (alive) setCount(r.unread);
        })
        .catch(() => {
          // The bell is non-essential; the notifications page shows real errors.
        });
    };
    load();
    const timer = window.setInterval(load, POLL_MS);
    window.addEventListener(NOTIFICATIONS_CHANGED, load);
    window.addEventListener('focus', load);
    return () => {
      alive = false;
      window.clearInterval(timer);
      window.removeEventListener(NOTIFICATIONS_CHANGED, load);
      window.removeEventListener('focus', load);
    };
  }, [companyId]);
  return count;
}
