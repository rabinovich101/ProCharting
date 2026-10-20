import { isAuthRetryableFetchError } from '@supabase/supabase-js';
import { useCallback, useEffect, useState } from 'react';
import { AppState, Platform } from 'react-native';

import type {
  FinancialsDocumentResult,
  FinancialsDocumentState,
} from '../../../../procharts/features/financials/types.ts';
import { getMobileAuthClient } from '../../auth/lib/mobile-auth-client';
import { fetchFinancialsAnswer } from '../api/financials-api';
import { createFinancialsAccessTokenReader } from './financials-access-token';
import { startFinancialsPoller } from './financials-poller';

const LOADING_STATE: FinancialsDocumentState = { status: 'loading' };

const readAccessToken = createFinancialsAccessTokenReader({
  loadSessionSource: async () => (await getMobileAuthClient()).supabase.auth,
  isRetryableError: isAuthRetryableFetchError,
});

/** The last state one chain reached, tagged with the chain it belongs to. */
interface ChainSnapshot {
  chainKey: string;
  state: FinancialsDocumentState;
}

const toChainKey = (chartKey: string, generation: number): string => `${generation}:${chartKey}`;

const isForeground = (): boolean =>
  AppState.currentState === 'active' || AppState.currentState === null;

/**
 * One symbol's `/api/financials` answer, polled while the worker prepares it and paused while the
 * app is in the background. A key change or `retry()` replaces the chain.
 *
 * @param chartKey `STOCK:<SYM>` from `getFinancialsChartKey`; `null` asks nothing.
 */
export function useFinancialsDocument(chartKey: string | null): FinancialsDocumentResult {
  const [generation, setGeneration] = useState(0);
  const [snapshot, setSnapshot] = useState<ChainSnapshot | null>(null);

  useEffect(() => {
    if (chartKey === null) return undefined;
    const chainKey = toChainKey(chartKey, generation);
    // The web preview goes through Metro's same-origin proxy.
    const baseUrl = Platform.OS === 'web' ? '' : undefined;
    const poller = startFinancialsPoller({
      chartKey,
      readAccessToken,
      requestAnswer: (request, signal) => fetchFinancialsAnswer(request, signal, baseUrl),
      onState: (state) => setSnapshot({ chainKey, state }),
      paused: !isForeground(),
    });
    const subscription = AppState.addEventListener('change', (state) => {
      if (state === 'active') poller.resume();
      else poller.pause();
    });
    return (): void => {
      subscription.remove();
      poller.dispose();
    };
  }, [chartKey, generation]);

  const retry = useCallback(() => setGeneration((value) => value + 1), []);

  // Derived, not reset in the effect: a new chain reads as loading until its first answer.
  const chainKey = chartKey === null ? null : toChainKey(chartKey, generation);
  const state =
    snapshot !== null && snapshot.chainKey === chainKey ? snapshot.state : LOADING_STATE;
  return { state, retry };
}
