import { getChartLayoutStorageKey } from '../../../features/chart/lib/chart-layout-storage';
import { buildTestSession } from './session';

export const TEST_ACCOUNT_LAYOUT_STORAGE_KEY = getChartLayoutStorageKey(buildTestSession().user.id);
export const GUEST_LAYOUT_STORAGE_KEY = getChartLayoutStorageKey(null);
