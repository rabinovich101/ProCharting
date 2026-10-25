import { useWindowDimensions } from 'react-native';

import type { ColumnGapRule } from '../../../../../procharts/features/financials/lib/stacked-bars.ts';
import { layout } from '../../../../theme/tokens';
import { PHONE_WINDOW_MAX_WIDTH, resolveColumnGap } from '../../lib/financials-view-models';

/**
 * A chart's width: the window less the 16 inset a side (370 at a 402 window). The charts read it
 * from the window rather than a layout pass, so they draw on their first render.
 */
export function useChartContentWidth(): number {
  const { width } = useWindowDimensions();
  return Math.max(width - 2 * layout.inset, 0);
}

/**
 * TradingView's column gap for the window (`resolveColumnGap`): a phone window (767 or less)
 * steps by the window, 16 at 479 or less; a tablet's window is the analysis area.
 */
export function useChartColumnGap(rule: ColumnGapRule): number {
  const { width } = useWindowDimensions();
  return resolveColumnGap({
    rule,
    isPhoneWindow: width <= PHONE_WINDOW_MAX_WIDTH,
    windowWidth: width,
    areaWidth: width,
  });
}
