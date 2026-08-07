const intFromEnv = (value: string | undefined, fallback: number): number => {
  if (value === undefined || value.trim() === '') return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallback;
};

export const config = {
  port: intFromEnv(process.env.PORT, 8080),
  databaseUrl: process.env.DATABASE_URL ?? '',
  dbPoolMax: intFromEnv(process.env.DB_POOL_MAX, 4),
  fetchTimeoutMs: intFromEnv(process.env.FETCH_TIMEOUT_MS, 12_000),
  // A cached tail bar older than min(interval, this cap) counts as stale and is
  // refetched upstream, so the forming candle self-repairs.
  tailStaleCapMs: intFromEnv(process.env.TAIL_STALE_CAP_MS, 4 * 60 * 60 * 1000),
  // The exact same upstream window is never refetched inside this cooldown.
  // Protects closed sessions and known-empty ranges from request loops.
  fetchWindowCooldownMs: intFromEnv(process.env.FETCH_WINDOW_COOLDOWN_MS, 60 * 60 * 1000),
  // Hard ceiling on `limit`, mirroring the app's stock route clamp.
  maxLimit: intFromEnv(process.env.MAX_LIMIT, 5000),
};
