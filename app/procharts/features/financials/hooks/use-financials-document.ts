'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

import { FINANCIALS_ENDPOINT } from '@/features/chart/lib/symbol-venue';
import {
  STILL_PREPARING_AFTER_MS,
  classifyFinancialsAnswer,
  countReadyAnswer,
  getFinancialsPollDelayMs,
  settleFailedPoll,
} from '@/features/financials/lib/financials-poll';
import type {
  FinancialsDocumentResult,
  FinancialsDocumentState,
  UseFinancialsDocumentOptions,
} from '@/features/financials/types';

const LOADING_STATE: FinancialsDocumentState = { status: 'loading' };

/** The last state one request chain reached, tagged with the chain it belongs to. */
interface ChainSnapshot {
  chainKey: string;
  state: FinancialsDocumentState;
}

const toChainKey = (chartSymbol: string, generation: number) => `${generation}:${chartSymbol}`;

/** The 60 s clock only changes the preparing and ready shapes. */
const markStillPreparing = (state: FinancialsDocumentState): FinancialsDocumentState => {
  if ((state.status === 'preparing' || state.status === 'ready') && !state.stillPreparing) {
    return { ...state, stillPreparing: true };
  }
  return state;
};

/**
 * One symbol's financials from `GET /api/financials`, polled while the worker prepares it.
 * Each chain (a symbol, or a Retry) owns one AbortController, one poll timer and its own 60 s
 * still-preparing clock; a symbol change or `retry()` aborts it and starts the next. A failure
 * stops the chain: nothing polls forever.
 */
export function useFinancialsDocument({
  chartSymbol,
  getAccessToken,
}: UseFinancialsDocumentOptions): FinancialsDocumentResult {
  const [generation, setGeneration] = useState(0);
  const [snapshot, setSnapshot] = useState<ChainSnapshot | null>(null);
  // The workspace may pass a fresh closure every render; the chain reads the latest one.
  const getAccessTokenRef = useRef(getAccessToken);

  useEffect(() => {
    getAccessTokenRef.current = getAccessToken;
  }, [getAccessToken]);

  useEffect(() => {
    if (chartSymbol === null) return undefined;

    const chainKey = toChainKey(chartSymbol, generation);
    const controller = new AbortController();
    const { signal } = controller;
    const url = `${FINANCIALS_ENDPOINT}?symbol=${encodeURIComponent(chartSymbol)}`;
    let attempt = 0;
    // Ready answers that polled for TradingView, prices or a refresh: that poll stops after
    // READY_POLL_LIMIT of them, however many 202s or Statements-wait answers came first.
    let readyAnswers = 0;
    let stillPreparing = false;
    let sessionReread = false;
    let pollTimer: ReturnType<typeof setTimeout> | undefined;

    const updateState = (next: (current: FinancialsDocumentState) => FinancialsDocumentState) => {
      setSnapshot((previous) => {
        const owned = previous !== null && previous.chainKey === chainKey;
        const current = owned ? previous.state : LOADING_STATE;
        const state = next(current);
        return owned && state === current ? previous : { chainKey, state };
      });
    };
    const settleState = (state: FinancialsDocumentState) => updateState(() => state);

    const scheduleNextPoll = (retryAfterMs: number | null) => {
      const delayMs = getFinancialsPollDelayMs(attempt, retryAfterMs);
      attempt += 1;
      pollTimer = setTimeout(() => void requestDocument(), delayMs);
    };

    const requestDocument = async (forceRefresh = false): Promise<void> => {
      let response: Response;
      let body: unknown;
      try {
        const token = await getAccessTokenRef.current({ forceRefresh });
        if (signal.aborted) return;
        if (token === null) {
          settleState({ status: 'signed-out' });
          return;
        }
        response = await fetch(url, {
          headers: { Authorization: `Bearer ${token}` },
          cache: 'no-store',
          signal,
        });
        body =
          response.status === 200 || response.status === 202
            ? await response.json().catch(() => undefined)
            : undefined;
      } catch {
        // An abort is the chain being replaced, not a failure.
        if (!signal.aborted) updateState(settleFailedPoll);
        return;
      }
      if (signal.aborted) return;

      const stale = response.headers.get('x-financials-stale') === '1';
      const step = classifyFinancialsAnswer(
        {
          status: response.status,
          body,
          retryAfter: response.headers.get('retry-after'),
          stale,
        },
        { readyAnswers },
      );
      readyAnswers = countReadyAnswer(step, readyAnswers);
      // One session re-read per 401: a long poll can outlive one access token.
      if (step.kind !== 'unauthorized') sessionReread = false;

      switch (step.kind) {
        case 'ready':
          settleState({
            status: 'ready',
            response: step.response,
            pending: step.pending,
            stillPreparing,
            isStale: stale,
            isPolling: step.poll,
          });
          if (step.poll) scheduleNextPoll(null);
          return;
        case 'pending':
          // A stored answer stays on screen if a later poll reports the symbol pending again.
          updateState((current) =>
            current.status === 'ready'
              ? { ...current, pending: true, stillPreparing, isPolling: true }
              : { status: 'preparing', stillPreparing },
          );
          scheduleNextPoll(step.retryAfterMs);
          return;
        case 'unavailable':
          settleState({ status: 'unavailable', reason: step.reason });
          return;
        case 'unauthorized':
          if (sessionReread) {
            settleState({ status: 'signed-out' });
            return;
          }
          sessionReread = true;
          // A refreshed token, not the cached one the server just refused.
          await requestDocument(true);
          return;
        case 'rate-limited':
          // Keep a document that is on screen; a first request that is turned away shows the
          // preparing line instead of a bare skeleton, and asks again when the server allows.
          updateState((current) =>
            current.status === 'loading' ? { status: 'preparing', stillPreparing } : current,
          );
          scheduleNextPoll(step.retryAfterMs);
          return;
        case 'failed':
          // A document on screen stays; only a chain with nothing to show fails.
          updateState(settleFailedPoll);
          return;
      }
    };

    const stillPreparingTimer = setTimeout(() => {
      stillPreparing = true;
      updateState(markStillPreparing);
    }, STILL_PREPARING_AFTER_MS);
    void requestDocument();

    return () => {
      controller.abort();
      clearTimeout(pollTimer);
      clearTimeout(stillPreparingTimer);
    };
  }, [chartSymbol, generation]);

  const retry = useCallback(() => setGeneration((value) => value + 1), []);

  // Derived, not reset in the effect: a new chain reads as loading until its first answer, so a
  // retarget never shows one frame of the previous symbol's document.
  const chainKey = chartSymbol === null ? null : toChainKey(chartSymbol, generation);
  const state =
    snapshot !== null && snapshot.chainKey === chainKey ? snapshot.state : LOADING_STATE;

  return { state, retry };
}
