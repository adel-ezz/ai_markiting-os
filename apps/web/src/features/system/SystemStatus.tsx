import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { HealthResponse } from '@amos/shared';
import { fetchHealth } from '../../lib/api-client';

type State = { kind: 'loading' } | { kind: 'loaded'; health: HealthResponse } | { kind: 'error' };

export function SystemStatus() {
  const { t } = useTranslation();
  const [state, setState] = useState<State>({ kind: 'loading' });

  useEffect(() => {
    let active = true;
    fetchHealth()
      .then((health) => {
        if (active) setState({ kind: 'loaded', health });
      })
      .catch(() => {
        if (active) setState({ kind: 'error' });
      });
    return () => {
      active = false;
    };
  }, []);

  return (
    <section aria-labelledby="system-heading" className="card">
      <h2 id="system-heading">{t('system.heading')}</h2>
      <p
        role="status"
        data-testid="api-status"
        data-state={state.kind === 'loaded' ? state.health.status : state.kind}
      >
        {state.kind === 'loading' && t('system.checking')}
        {state.kind === 'error' && t('system.unreachable')}
        {state.kind === 'loaded' &&
          t(state.health.status === 'ok' ? 'system.ok' : 'system.degraded')}
      </p>
      {state.kind === 'loaded' && (
        <p className="muted">{t('system.version', { version: state.health.version })}</p>
      )}
    </section>
  );
}
