import type { ChartLayoutIdentity } from '../../../lib/chartLayoutSync.ts';

export interface ChartLayoutStorageSnapshot<Layout extends ChartLayoutIdentity> {
  layouts: Layout[];
  activeId: string | null;
}

export type ChartLayoutStorageReader = Pick<Storage, 'getItem'>;

export type ChartLayoutStorageWriter = Pick<Storage, 'setItem'>;
