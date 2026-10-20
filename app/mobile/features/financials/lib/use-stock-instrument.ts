import { useEffect, useState } from 'react';
import { Platform } from 'react-native';

import type { StockInstrument } from '../../../../procharts/features/financials/lib/stock-metrics-entry.ts';
import { fetchStockInstrument } from '../api/asset-details-api';
import { readDirectorySymbol } from './financials-chart-key';
import type { StockInstrumentState } from './financials-entry';

const LOADING_STATE: StockInstrumentState = { status: 'loading' };

/**
 * The listing's TradingView type for the symbol page, read once per key from `/api/asset-details`.
 * A failure settles as `null`, which offers Financials until the answer's `viewKind` says
 * otherwise (`resolveFinancialsEntry`).
 *
 * @param chartKey `STOCK:<SYM>` from `getFinancialsChartKey`; `null` asks nothing.
 */
export function useStockInstrument(chartKey: string | null): StockInstrumentState {
  const [snapshot, setSnapshot] = useState<{
    chartKey: string;
    state: StockInstrumentState;
  } | null>(null);

  useEffect(() => {
    if (chartKey === null) return undefined;
    const controller = new AbortController();
    // A late answer for a key the page has left must not overwrite the current one.
    const settle = (instrument: StockInstrument | null): void => {
      if (!controller.signal.aborted) {
        setSnapshot({ chartKey, state: { status: 'settled', instrument } });
      }
    };
    const symbol = readDirectorySymbol(chartKey);
    if (symbol === null) settle(null);
    else {
      fetchStockInstrument(symbol, controller.signal, Platform.OS === 'web' ? '' : undefined).then(
        settle,
        () => settle(null),
      );
    }
    return (): void => controller.abort();
  }, [chartKey]);

  return snapshot !== null && snapshot.chartKey === chartKey ? snapshot.state : LOADING_STATE;
}
