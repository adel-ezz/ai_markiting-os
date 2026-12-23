import { useCallback, useEffect, useEffectEvent, useState } from 'react';

export type AsyncState<T> =
  { status: 'loading' } | { status: 'error'; error: unknown } | { status: 'ready'; data: T };

/**
 * Loads data with explicit loading/error/ready states. Reloads when `deps` change or `reload()` is
 * called; stale responses are ignored.
 */
export function useAsync<T>(load: () => Promise<T>, deps: readonly unknown[]) {
  const [tick, setTick] = useState(0);
  const id = `${JSON.stringify(deps)}#${String(tick)}`;
  const [result, setResult] = useState<{ id: string; state: AsyncState<T> } | null>(null);
  const run = useEffectEvent(load);
  useEffect(() => {
    let active = true;
    run().then(
      (data) => {
        if (active) setResult({ id, state: { status: 'ready', data } });
      },
      (error: unknown) => {
        if (active) setResult({ id, state: { status: 'error', error } });
      },
    );
    return () => {
      active = false;
    };
  }, [id]);
  const reload = useCallback(() => {
    setTick((n) => n + 1);
  }, []);
  const state: AsyncState<T> = result?.id === id ? result.state : { status: 'loading' };
  return { state, reload };
}
