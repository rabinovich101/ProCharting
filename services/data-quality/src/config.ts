import { INTERVALS, isInterval } from '../../market-data/src/intervals.ts';

const integer = (name: string, fallback: number, maximum: number): number => {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  const parsed = Number(raw);
  if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > maximum) {
    throw new Error(`${name} must be an integer between 1 and ${maximum}.`);
  }
  return parsed;
};

/**
 * `market_fetch_windows` retention. Unset or `0` turns the daily prune off. The empty-receipt
 * retention must stay above the 30-day reader in backfill.ts (`EMPTY_HISTORY_CACHE_MS`).
 */
const fetchWindowRetention = (): { days: number; emptyDays: number } => {
  const off = process.env.DATA_QUALITY_FETCH_WINDOW_RETENTION_DAYS?.trim() === '0';
  const days = off ? 0 : integer('DATA_QUALITY_FETCH_WINDOW_RETENTION_DAYS', 0, 365);
  const emptyDays = integer('DATA_QUALITY_FETCH_WINDOW_EMPTY_RETENTION_DAYS', 31, 365);
  if (days > 0 && emptyDays < 31) {
    throw new Error('DATA_QUALITY_FETCH_WINDOW_EMPTY_RETENTION_DAYS must be at least 31.');
  }
  return { days, emptyDays };
};

const intervals = (name: string): string[] => {
  const raw = process.env[name]?.trim();
  const selected = raw ? [...new Set(raw.split(',').map((value) => value.trim()))] : [...INTERVALS];
  if (!selected.every(isInterval)) throw new Error(`${name} contains an unsupported interval.`);
  return selected;
};

export const isQuoteAuditSymbol = (symbol: string): boolean =>
  /^[A-Z]{1,5}(?:[.-][A-Z])?$/.test(symbol);

const quoteSymbols = (): string[] => {
  const raw =
    process.env.DATA_QUALITY_QUOTE_SYMBOLS?.trim() ||
    'ALAB,SPY,QQQ,IWM,APP,VST,STRL,NVDA,CRM,SKHY,MU,AAOI,MRNA,META,SMCI,AMZN,WDC,AAPL,MSFT';
  const symbols = [...new Set(raw.split(',').map((symbol) => symbol.trim().toUpperCase()))];
  if (symbols.length > 50 || !symbols.every(isQuoteAuditSymbol)) {
    throw new Error('DATA_QUALITY_QUOTE_SYMBOLS must contain at most 50 US stock symbols.');
  }
  return symbols;
};

const quoteSnapshotUrl = (): string => {
  const raw =
    process.env.DATA_QUALITY_QUOTE_SNAPSHOT_URL?.trim() ||
    'https://tradingvoo.com/api/stocks/snapshots';
  const url = new URL(raw);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('DATA_QUALITY_QUOTE_SNAPSHOT_URL must be an HTTP(S) URL without credentials.');
  }
  return url.toString();
};

// backfill-us-market.sh refuses full-universe intraday stock ingestion unless
// ALLOW_LARGE_BACKFILL=1 acknowledges its storage scale. Everything below 1d is
// intraday there, so only these three are seeded for uningested symbols.
const CATALOGUE_SEEDED_INTERVALS = ['1d', '1w', '1M'];
const auditIntervals = intervals('DATA_QUALITY_INTERVALS');
const fetchWindowRetentionDays = fetchWindowRetention();

export const config = {
  port: integer('PORT', 8095, 65535),
  databaseUrl: process.env.DATABASE_URL ?? '',
  enabled: process.env.DATA_QUALITY_ENABLED !== '0',
  intervals: auditIntervals,
  /** Seeded for every catalogued symbol; other intervals follow ingested series only. */
  catalogueIntervals:
    process.env.DATA_QUALITY_ALLOW_LARGE_BACKFILL === '1'
      ? auditIntervals
      : auditIntervals.filter((interval) => CATALOGUE_SEEDED_INTERVALS.includes(interval)),
  scannerIntervals: intervals('SCANNER_SNAPSHOT_INTERVALS'),
  concurrency: integer('DATA_QUALITY_CONCURRENCY', 2, 16),
  pollMs: integer('DATA_QUALITY_POLL_MS', 1_000, 60_000),
  recheckMs: integer('DATA_QUALITY_RECHECK_MS', 15 * 60_000, 86_400_000),
  historyRecheckMs: integer('DATA_QUALITY_HISTORY_RECHECK_MS', 86_400_000, 604_800_000),
  fetchTimeoutMs: integer('DATA_QUALITY_FETCH_TIMEOUT_MS', 12_000, 30_000),
  scannerAuditMs: integer('DATA_QUALITY_SCANNER_AUDIT_MS', 60_000, 3_600_000),
  quoteAuditEnabled: process.env.DATA_QUALITY_QUOTE_AUDIT_ENABLED !== '0',
  quoteSnapshotUrl: quoteSnapshotUrl(),
  quoteAuditMs: integer('DATA_QUALITY_QUOTE_AUDIT_MS', 5 * 60_000, 86_400_000),
  quoteSymbols: quoteSymbols(),
  /** Cadence of the provider-free census that pulls locally-suspect series forward. */
  sessionCensusMs: integer('DATA_QUALITY_SESSION_CENSUS_MS', 5 * 60_000, 86_400_000),
  /** How long a censused suspect keeps the priority lane; one ordinary recheck window. */
  sessionPriorityMs: integer('DATA_QUALITY_SESSION_PRIORITY_MS', 15 * 60_000, 86_400_000),
  /** Skip the provider for a series the census found complete, until this long from now. */
  unsuspectedDeferMs: integer('DATA_QUALITY_UNSUSPECTED_DEFER_MS', 6 * 3_600_000, 86_400_000),
  /**
   * Hard ceiling on that deferral: every series is provider-audited at least this often.
   *
   * The census only sees missing bars, so a restated close or an unapplied split is invisible
   * to it. This is what keeps deferral a latency trade rather than a coverage loss. `0` is not
   * accepted; to turn deferral off set `DATA_QUALITY_UNSUSPECTED_DEFER_MS` to its minimum.
   */
  unsuspectedFloorMs: integer('DATA_QUALITY_UNSUSPECTED_FLOOR_MS', 86_400_000, 604_800_000),
  /**
   * Age the oldest tail check may reach before the health page calls the tail sweep overdue.
   * `unsuspectedFloorMs` is a deferral ceiling, not a sweep promise: provider capacity sets the
   * real sweep time. Production on 2026-12-09: oldest tail check 75.9 h on `1d` (the queue's 52 h
   * plus up to the 24 h floor), 52-58 h elsewhere; 96 h is about 25% above that baseline, so the
   * page reports a slowdown, not a claim that every series is verified daily.
   */
  tailSweepSloMs: integer('DATA_QUALITY_TAIL_SWEEP_SLO_MS', 96 * 3_600_000, 30 * 86_400_000),
  /**
   * The same target for history checks; see `tailSweepSloMs`. Oldest history check on
   * 2026-12-09: 121 h on `1w`/`1M`; 7 days is about 40% above it.
   */
  historySweepSloMs: integer('DATA_QUALITY_HISTORY_SWEEP_SLO_MS', 7 * 86_400_000, 30 * 86_400_000),
  /** Cadence of the provider-free cross-interval check of every stock series (lake-consistency.ts). */
  consistencyAuditMs: integer('DATA_QUALITY_CONSISTENCY_AUDIT_MS', 86_400_000, 604_800_000),
  /**
   * The time between two turns of the check of stored intraday bars against their days
   * (intraday-level.ts). A turn takes the stocks whose days have moved, the charted ones, and one more
   * of a pass over all of them: at 5 minutes, 294 stocks (2026-12-23) take about a day.
   */
  intradayLevelMs: integer('DATA_QUALITY_INTRADAY_LEVEL_MS', 5 * 60_000, 604_800_000),
  /**
   * Wait after each window that check has audited again: 2 to 12 requests to Alpaca, whose 200 a minute
   * live charts share.
   */
  intradayLevelSpacingMs: integer('DATA_QUALITY_INTRADAY_LEVEL_SPACING_MS', 3_000, 60_000),
  /** `0` turns the stored-basis probe off (stored-basis.ts). */
  basisProbeEnabled: process.env.DATA_QUALITY_BASIS_PROBE_ENABLED !== '0',
  /**
   * How soon a stock that stays charted is probed again. A charted stock is probed before the pass
   * over every stock goes on (`probeNextStock` in worker.ts), and so at most once per this long.
   */
  basisProbeMs: integer('DATA_QUALITY_BASIS_PROBE_MS', 86_400_000, 30 * 86_400_000),
  /**
   * The least time between two probes, and so the pace of the pass: at 6 s, 26,421 stocks
   * (2026-12-22) take about two days. A probe is two one-session audits, each a calendar and a bars
   * request to Alpaca and a chart request to Yahoo, and as many again when the two disagree: 20 to
   * 40 of the 200 bars requests a minute the key allows, which live charts share.
   */
  basisProbeSpacingMs: integer('DATA_QUALITY_BASIS_PROBE_SPACING_MS', 6_000, 3_600_000),
  /** A restarted walk that never finishes its cycle is reported as unrepaired after this long. */
  basisRebaseGraceMs: integer(
    'DATA_QUALITY_BASIS_REBASE_GRACE_MS',
    7 * 86_400_000,
    30 * 86_400_000,
  ),
  /** A series flagged again sooner than this after a restart is reported, not restarted. */
  basisRebaseRepeatMs: integer(
    'DATA_QUALITY_BASIS_REBASE_REPEAT_MS',
    7 * 86_400_000,
    90 * 86_400_000,
  ),
  /** Cadence of the whole-inventory pass; only it can recover an issue the partial pass cannot see. */
  scannerFullAuditMs: integer('DATA_QUALITY_SCANNER_FULL_AUDIT_MS', 3_600_000, 86_400_000),
  /**
   * Cadence of the discovery pass over every instrument, the check on the probe the other passes
   * run. `1` makes every pass a full pass: the kill switch for the probe.
   */
  discoveryFullPassMs: integer('DATA_QUALITY_DISCOVERY_FULL_PASS_MS', 86_400_000, 604_800_000),
  alertWebhookUrl: process.env.DATA_QUALITY_ALERT_WEBHOOK_URL?.trim() ?? '',
  alertRepeatMs: integer('DATA_QUALITY_ALERT_REPEAT_MS', 3_600_000, 604_800_000),
  githubRepository:
    process.env.DATA_QUALITY_GITHUB_REPOSITORY?.trim() ?? 'rabinovich101/ProCharting',
  githubToken: process.env.DATA_QUALITY_GITHUB_TOKEN?.trim() ?? '',
  retentionDays: integer('DATA_QUALITY_RETENTION_DAYS', 30, 365),
  /** Days a `market_fetch_windows` receipt with bars is kept; `0` (default) turns the prune off. */
  fetchWindowRetentionDays: fetchWindowRetentionDays.days,
  /** Days an empty receipt is kept; at least 31 while the prune is on. */
  fetchWindowEmptyRetentionDays: fetchWindowRetentionDays.emptyDays,
};

export type QualityConfig = typeof config;
