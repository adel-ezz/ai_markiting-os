import { useTranslation } from 'react-i18next';
import { ROLE_PERMISSIONS, type Permission } from '@amos/shared';
import type { CompanySummary } from '../../lib/api-client';
import { EmptyState } from '../../ui';
import { useUnreadCount } from '../notifications/notifications';
import { SECTIONS } from './sections';

const GROUPS = ['workspace', 'content', 'ads', 'sales', 'insights', 'admin'] as const;

/** Company workspace: permission-aware side navigation + the active section. */
export function Workspace({ company, path }: { company: CompanySummary; path: string[] }) {
  const { t } = useTranslation();
  const permissions: readonly Permission[] =
    (ROLE_PERMISSIONS as Partial<Record<string, readonly Permission[]>>)[company.myRole] ?? [];
  const can = (p: Permission) => permissions.includes(p);
  const visible = SECTIONS.filter((s) => can(s.permission));
  const active = visible.find((s) => s.id === path[0]) ?? visible[0];
  const unread = useUnreadCount(company.id);
  return (
    <div className="workspace">
      <nav className="sidenav" aria-label={t('nav.label')}>
        <p className="sidenav-company">{company.name}</p>
        <a
          className="bell"
          href={`#/c/${company.id}/notifications`}
          aria-current={active?.id === 'notifications' ? 'page' : undefined}
          data-testid="bell"
        >
          <span aria-hidden="true">🔔</span> {t('nav.notifications')}
          {unread > 0 && (
            <span className="bell-count">
              {unread}
              <span className="sr-only"> {t('notifications.unread')}</span>
            </span>
          )}
        </a>
        {GROUPS.map((g) => {
          const items = visible.filter((s) => s.group === g && !s.hidden);
          if (!items.length) return null;
          return (
            <div key={g} className="nav-group">
              <p className="nav-group-title">{t(`nav.groups.${g}`)}</p>
              <ul>
                {items.map((s) => (
                  <li key={s.id}>
                    <a
                      href={`#/c/${company.id}/${s.id}`}
                      aria-current={s.id === active?.id ? 'page' : undefined}
                    >
                      {t(`nav.${s.id}`)}
                    </a>
                  </li>
                ))}
              </ul>
            </div>
          );
        })}
      </nav>
      <div className="workspace-main">
        {active ? (
          active.render({ companyId: company.id, can, rest: path.slice(1) })
        ) : (
          <EmptyState message={t('nav.noAccess')} />
        )}
      </div>
    </div>
  );
}
