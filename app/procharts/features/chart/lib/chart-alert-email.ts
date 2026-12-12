// What services/alerts can evaluate. The alert dialog uses it to offer Send email, and the alerts
// runtime to tell which alerts the service is watching. Relative imports only: the unit tests load
// this file with `node --experimental-strip-types`.

import { isMarketBreadthChartSymbol } from '../../../lib/market-breadth.ts';
import { isSymbolExpression } from '../../../lib/symbolExpressions.ts';
import {
  canEmailChartAlertConditions,
  type ChartAlert,
  type ChartAlertDraft,
} from './chart-alerts.ts';

/**
 * Why services/alerts cannot email this alert, or null when it can. The service requests the
 * symbol's own candles, so ratio and breadth series (derived in the app) are out, and it reads
 * a bar's price and volume only.
 */
export const getChartAlertEmailUnavailableReason = (
  draft: Pick<ChartAlertDraft, 'symbol' | 'conditions'>,
): string | null => {
  if (isSymbolExpression(draft.symbol) || isMarketBreadthChartSymbol(draft.symbol)) {
    return 'Email is not available for ratio and market breadth charts.';
  }
  return canEmailChartAlertConditions(draft.conditions)
    ? null
    : 'Email works for price, volume and drawn-line conditions. This alert reads an indicator.';
};

/**
 * Whether services/alerts evaluates this copy of an alert, whether or not a chart shows its
 * symbol: every unpaused alert it can read, email on or off (the rule that offers Send email).
 * Pass the account's copy: that is the one the service reads.
 */
export const isEvaluatedByAlertsService = (alert: ChartAlert): boolean =>
  !alert.paused && getChartAlertEmailUnavailableReason(alert) === null;
