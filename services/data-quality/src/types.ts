import type { Interval } from '../../market-data/src/intervals.ts';
import type { Venue } from '../../market-data/src/types.ts';

export type AuditMode = 'tail' | 'history';

export interface AuditJob {
  venue: Venue;
  symbol: string;
  interval: Interval;
  mode: AuditMode;
  cursor: number | null;
  attempts: number;
  token: string;
  /** From the job's last result: the candle the window above vouched for as a first bar. */
  markableFirstTime?: number | null;
}

export interface QualityIssue {
  key: string;
  kind: string;
  venue?: string;
  symbol?: string;
  interval?: string;
  details: Record<string, unknown>;
}

export interface AuditOutcome {
  status: 'healthy' | 'repaired' | 'unavailable' | 'unresolved';
  checked: number;
  missing: number;
  changed: number;
  remaining: number;
  nextCursor: number | null;
  details: Record<string, unknown>;
}

export interface WorkerState {
  startedAt: number;
  lastProgressAt: number;
  lastScannerAuditAt: number | null;
  lastQuoteAuditAt?: number | null;
  /** Latest completed batch only; this is not whole-universe coverage or freshness. */
  quoteAudit?: {
    symbols: string[];
    checked: number;
    healthy: number;
    mismatched: number;
    unavailable: number;
  };
  /** Completion time of the latest sentinel batch (`DATA_QUALITY_QUOTE_SYMBOLS`). */
  lastSentinelQuoteAuditAt?: number | null;
  /** Latest sentinel batch; per-job one-symbol audits after a daily tail job never write it. */
  sentinelQuoteAudit?: WorkerState['quoteAudit'] | null;
  /**
   * The stored-basis probe since this process started (stored-basis.ts). `lastCompletedAt` is what
   * tells a probe that stopped from one that finds nothing.
   */
  storedBasisProbe?: {
    completed: number;
    mismatched: number;
    failed: number;
    lastCompletedAt: number | null;
    /** The stock the pass over every stock reached last; null before its first and past its last. */
    passSymbol: string | null;
  };
  completed: number;
  failed: number;
  stopping: boolean;
}
