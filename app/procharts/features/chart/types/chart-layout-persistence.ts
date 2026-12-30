import type { SupabaseClient } from '@supabase/supabase-js';
import type { ChartLayoutIdentity } from '../../../lib/chartLayoutSync';
import type { ChartLayoutStorageSnapshot } from './chart-layout-storage';

export interface ChartLayoutPersistenceState<Layout extends ChartLayoutIdentity>
  extends ChartLayoutStorageSnapshot<Layout> {
  status: string;
  ready: boolean;
  canRetry: boolean;
  canImport: boolean;
}

export interface ChartLayoutPersistenceOptions<Layout extends ChartLayoutIdentity> {
  userId: string | null;
  client: SupabaseClient | null;
  isCurrentUser: () => boolean;
  createDefault: () => Layout;
  migrate: (layouts: Layout[]) => Layout[];
  migrateLegacy: (layouts: Layout[]) => Layout[];
  needsMigration: (layout: Layout) => boolean;
  /**
   * `accountRead` marks the restore that follows a read of the account's layouts. The user did
   * not ask for it, and it can land in the middle of their work.
   */
  restore: (layout: Layout, accountRead?: boolean) => void;
  limit: number;
}

export interface ChartLayoutPersistence<Layout extends ChartLayoutIdentity>
  extends ChartLayoutPersistenceState<Layout> {
  controller: {
    replaceLayouts: (update: Layout[] | ((current: Layout[]) => Layout[])) => void;
    setActiveId: (id: string | null) => void;
    removeLayout: (id: string) => Promise<void>;
    retry: () => void;
    importLegacy: () => void;
  };
}
