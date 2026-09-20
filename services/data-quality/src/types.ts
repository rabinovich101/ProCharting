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
  completed: number;
  failed: number;
  stopping: boolean;
}
