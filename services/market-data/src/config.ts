const intFromEnv = (value: string | undefined, fallback: number): number => {
  if (value === undefined || value.trim() === '') return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallback;
};

/** UTC hours run from 0 to 23, so 0 is a value here, not a missing one. */
const hourFromEnv = (value: string | undefined, fallback: number): number => {
  if (value === undefined || value.trim() === '') return fallback;
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed >= 0 && parsed <= 23 ? parsed : fallback;
};

const backtestWorkerEnabled = process.env.BACKTEST_WORKER_ENABLED?.trim() !== '0';

export const config = {
  port: intFromEnv(process.env.PORT, 8080),
  databaseUrl: process.env.DATABASE_URL ?? '',
  dbPoolMax: intFromEnv(process.env.DB_POOL_MAX, 4),
  fetchTimeoutMs: intFromEnv(process.env.FETCH_TIMEOUT_MS, 12_000),
  // Live refresh must settle before the ten-second stream cadence. Historical
  // imports retain the broader FETCH_TIMEOUT_MS budget above.
  liveTailFetchTimeoutMs: Math.min(
    intFromEnv(process.env.LIVE_TAIL_FETCH_TIMEOUT_MS, 8_000),
    8_000,
  ),
  // A cached tail bar older than min(interval, this cap) counts as stale and is
  // refetched upstream, so the forming candle self-repairs.
  tailStaleCapMs: intFromEnv(process.env.TAIL_STALE_CAP_MS, 4 * 60 * 60 * 1000),
  // Explicit live-tail reads share one atomic database lease per wall-clock
  // bucket. A longer lease prevents a slow prior bucket from overlapping.
  tailRefreshBucketMs: Math.min(intFromEnv(process.env.TAIL_REFRESH_BUCKET_MS, 10_000), 10_000),
  tailRefreshLeaseMs: intFromEnv(process.env.TAIL_REFRESH_LEASE_MS, 20_000),
  // The exact same upstream window is never refetched inside this cooldown.
  // Protects closed sessions and known-empty ranges from request loops.
  fetchWindowCooldownMs: intFromEnv(process.env.FETCH_WINDOW_COOLDOWN_MS, 60 * 60 * 1000),
  // Hard ceiling on `limit`, mirroring the app's stock route clamp.
  maxLimit: intFromEnv(process.env.MAX_LIMIT, 5000),
  backtestPollMs: intFromEnv(process.env.BACKTEST_POLL_MS, 1_000),
  backtestLeaseMs: intFromEnv(process.env.BACKTEST_LEASE_MS, 60_000),
  backtestMaxActiveSelectedRuns: intFromEnv(process.env.BACKTEST_MAX_ACTIVE_SELECTED_RUNS, 8),
  backtestRetentionDays: intFromEnv(process.env.BACKTEST_RETENTION_DAYS, 30),
  backtestCleanupIntervalMs: intFromEnv(process.env.BACKTEST_CLEANUP_INTERVAL_MS, 60 * 60 * 1_000),
  backtestWorkerEnabled,
  // Unless set on its own, the breadth worker runs where the backtest worker does: off on the
  // k8s API replicas, on in the market-data-worker Deployment and the VM container.
  breadthWorkerEnabled: process.env.BREADTH_WORKER_ENABLED?.trim()
    ? process.env.BREADTH_WORKER_ENABLED.trim() !== '0'
    : backtestWorkerEnabled,
  breadthPollMs: intFromEnv(process.env.BREADTH_POLL_MS, 30_000),
  breadthTailIntervalMs: intFromEnv(process.env.BREADTH_TAIL_INTERVAL_MS, 5 * 60_000),
  breadthTailHorizonDays: intFromEnv(process.env.BREADTH_TAIL_HORIZON_DAYS, 45),
  breadthLeaseMs: intFromEnv(process.env.BREADTH_LEASE_MS, 3 * 60_000),
  breadthBuildChunkMembers: intFromEnv(process.env.BREADTH_BUILD_CHUNK_MEMBERS, 25),
  breadthTailChunkMembers: intFromEnv(process.env.BREADTH_TAIL_CHUNK_MEMBERS, 250),
  // Longer than the app's 10-minute constituent cache, so pods still holding the previous list
  // cannot make the worker rebuild twice.
  breadthMembershipSettleMs: intFromEnv(process.env.BREADTH_MEMBERSHIP_SETTLE_MS, 15 * 60_000),
  breadthNightStartHourUtc: hourFromEnv(process.env.BREADTH_NIGHT_START_HOUR_UTC, 2),
  breadthNightEndHourUtc: hourFromEnv(process.env.BREADTH_NIGHT_END_HOUR_UTC, 12),
  breadthMaxBuildAgeDays: intFromEnv(process.env.BREADTH_MAX_BUILD_AGE_DAYS, 7),
  pythonRunnerSocketPath: process.env.PYTHON_RUNNER_SOCKET_PATH?.trim() ?? '',
  pythonRunnerUrl: process.env.PYTHON_RUNNER_URL?.trim() ?? '',
  pythonRunnerTimeoutMs: intFromEnv(process.env.PYTHON_RUNNER_TIMEOUT_MS, 2_000),
};
