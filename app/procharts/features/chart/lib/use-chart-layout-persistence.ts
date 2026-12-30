'use client';

import { useEffect, useLayoutEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import type { ChartLayoutIdentity } from '../../../lib/chartLayoutSync';
import { ChartLayoutController } from '../services/chart-layout-controller';
import type {
  ChartLayoutPersistence,
  ChartLayoutPersistenceOptions,
} from '../types/chart-layout-persistence';

const useBrowserLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect;

/** Changes in account identity dispose the previous account's complete sync lifecycle. */
export const useChartLayoutPersistence = <Layout extends ChartLayoutIdentity>(
  options: ChartLayoutPersistenceOptions<Layout>,
  authResolved: boolean,
): ChartLayoutPersistence<Layout> => {
  const callbacks = useRef(options);
  callbacks.current = options;
  const { userId, client } = options;
  const controller = useMemo(
    () =>
      new ChartLayoutController<Layout>({
        userId,
        client,
        isCurrentUser: () =>
          callbacks.current.userId === userId && callbacks.current.isCurrentUser(),
        createDefault: () => callbacks.current.createDefault(),
        migrate: (layouts) => callbacks.current.migrate(layouts),
        migrateLegacy: (layouts) => callbacks.current.migrateLegacy(layouts),
        needsMigration: (layout) => callbacks.current.needsMigration(layout),
        restore: (layout, accountRead) => callbacks.current.restore(layout, accountRead),
        limit: callbacks.current.limit,
      }),
    [userId, client],
  );
  const state = useSyncExternalStore(
    controller.subscribe,
    controller.getSnapshot,
    controller.getSnapshot,
  );
  useBrowserLayoutEffect(() => {
    if (!authResolved) return;
    controller.start();
    return controller.stop;
  }, [authResolved, controller]);
  useEffect(() => {
    window.addEventListener('online', controller.retry);
    return () => window.removeEventListener('online', controller.retry);
  }, [controller]);
  return { ...state, controller };
};
