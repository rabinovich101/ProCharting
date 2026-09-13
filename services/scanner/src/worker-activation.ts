/**
 * What happens once this process wins the worker advisory lock, and in which order.
 *
 * The order is the whole point of the module. Readiness previously came last, after a stale-series
 * sweep that groups the entire candle lake, so `/health` answered `leadership: waiting` for the
 * lock handover plus the sweep. The container healthcheck has a fixed retry budget, the lock
 * handover is bounded by the outgoing container's graceful shutdown, and the sweep grows with the
 * lake -- so the sum crossed the budget and `docker compose up --wait` failed a deploy on a
 * perfectly healthy image, including the rollback it then attempted.
 *
 * Readiness means "this process owns the workers and can answer scans". It does not mean
 * maintenance has finished: the sweep only adds rows to a queue the worker is already draining.
 *
 * The sweep stays awaited rather than detached because `ScannerWorkerLeader` starts its heartbeat
 * only after this callback settles, and both run on the one advisory-lock session. Detaching the
 * sweep would queue a multi-second scan ahead of a heartbeat with a three-second timeout, and a
 * missed heartbeat reads as a lost leadership.
 */
export interface ScannerWorkerActivation {
  /** True once leadership was revoked; nothing further should start. */
  aborted: () => boolean;
  startWorkers: () => void;
  /** Flips the readiness the container healthcheck reads. */
  markReady: () => void;
  /** Enqueues series with no current snapshot row. Resolves with how many were queued. */
  sweepStaleSeries: () => Promise<number>;
  onSwept: (queued: number) => void;
  onSweepFailed: (error: unknown) => void;
}

export const activateScannerWorkers = async (
  activation: ScannerWorkerActivation,
): Promise<void> => {
  if (activation.aborted()) return;
  activation.startWorkers();
  activation.markReady();
  try {
    activation.onSwept(await activation.sweepStaleSeries());
  } catch (error) {
    // The queue may already hold the work. The drain and provider loops still serve and recover,
    // so a failed sweep must not cost this process its leadership.
    activation.onSweepFailed(error);
  }
};
