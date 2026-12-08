import { setTimeout as delay } from 'node:timers/promises';

import type { Db } from '../../market-data/src/db.ts';
import { canSendEmail, type AlertsConfig } from './config.ts';
import { AlertEvaluator, type CycleStats } from './evaluate.ts';
import { errorCategory, logAlertsEvent } from './logger.ts';
import { expireStaleEmails, runSenderCycle, type SenderStats } from './sender.ts';
import type { FetchLike } from './sources.ts';

export interface WorkerState {
  readonly startedAt: number;
  leader: boolean;
  lastCycleAt: number | null;
  lastEvaluation: CycleStats | null;
  lastSend: SenderStats | null;
  sendingConfigured: boolean;
  failures: number;
}

export const createWorkerState = (config: AlertsConfig): WorkerState => ({
  startedAt: Date.now(),
  leader: false,
  lastCycleAt: null,
  lastEvaluation: null,
  lastSend: null,
  sendingConfigured: canSendEmail(config),
  failures: 0,
});

/** Evaluates, then sends, once per poll interval, while this process holds the leader lock. */
export const runAlertsLoop = async (
  signal: AbortSignal,
  options: { db: Db; fetchImpl: FetchLike; config: AlertsConfig; state: WorkerState },
): Promise<void> => {
  const { db, fetchImpl, config, state } = options;
  const evaluator = new AlertEvaluator({
    db,
    fetchImpl,
    appUrl: config.appUrl,
    maxSeriesPerCycle: config.maxSeriesPerCycle,
    fetchTimeoutMs: config.fetchTimeoutMs,
  });
  state.leader = true;
  try {
    while (!signal.aborted) {
      const startedAt = Date.now();
      try {
        state.lastEvaluation = await evaluator.runCycle();
        if (state.lastEvaluation.seriesDropped > 0) {
          logAlertsEvent('warn', 'series_cap_reached', {
            dropped: state.lastEvaluation.seriesDropped,
            cap: config.maxSeriesPerCycle,
          });
        }
        if (state.sendingConfigured) {
          state.lastSend = await runSenderCycle({ db, fetchImpl, config });
        } else {
          const expired = await expireStaleEmails(db, config.maxEmailAgeMs);
          state.lastSend = { expired, sent: 0, retried: 0, failed: 0, capped: 0, skipped: 0 };
        }
        state.lastCycleAt = Date.now();
        const { claimed, refused } = state.lastEvaluation;
        const { sent, failed } = state.lastSend;
        if (claimed + refused + sent + failed > 0) {
          logAlertsEvent('info', 'cycle', { ...state.lastEvaluation, ...state.lastSend });
        }
      } catch (error) {
        state.failures += 1;
        logAlertsEvent('error', 'cycle_failed', { errorCategory: errorCategory(error) });
      }
      const wait = Math.max(0, config.pollMs - (Date.now() - startedAt));
      await delay(wait, undefined, { signal }).catch(() => undefined);
    }
  } finally {
    state.leader = false;
  }
};
