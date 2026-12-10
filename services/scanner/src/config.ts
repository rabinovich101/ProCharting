const intFromEnv = (value: string | undefined, fallback: number): number => {
  if (value === undefined || value.trim() === '') return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallback;
};

/** Like `intFromEnv`, but 0 is kept: for a count where 0 turns the feature off. */
const countFromEnv = (value: string | undefined, fallback: number): number => {
  if (value === undefined || value.trim() === '') return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? Math.floor(parsed) : fallback;
};

const listFromEnv = (value: string | undefined, fallback: readonly string[]): string[] => {
  const parsed = (value ?? '')
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean);
  return parsed.length > 0 ? parsed : [...fallback];
};

/**
 * Maintain snapshots for every canonical interval that has candles. Queue batches bound the work;
 * this does not initiate a history backfill. Operators can narrow the list explicitly.
 */
const DEFAULT_SNAPSHOT_INTERVALS = [
  '1m',
  '5m',
  '15m',
  '30m',
  '1h',
  '4h',
  '8h',
  '12h',
  '1d',
  '1w',
  '1M',
] as const;

export const config = {
  port: intFromEnv(process.env.PORT, 8090),
  databaseUrl: process.env.DATABASE_URL ?? '',
  // One `/health` connection, two API connections, four background (one of them leadership).
  dbPoolMax: intFromEnv(process.env.DB_POOL_MAX, 7),
  leaderHeartbeatIntervalMs: intFromEnv(process.env.SCANNER_LEADER_HEARTBEAT_INTERVAL_MS, 5_000),
  leaderHeartbeatTimeoutMs: intFromEnv(process.env.SCANNER_LEADER_HEARTBEAT_TIMEOUT_MS, 3_000),

  snapshotIntervals: listFromEnv(process.env.SCANNER_SNAPSHOT_INTERVALS, DEFAULT_SNAPSHOT_INTERVALS),
  // How many bars each recomputation reads. The deepest metric is a 300-period moving average, and
  // a moving average wants materially more history than its own window before it stops carrying
  // seed error, so this is a deliberate multiple rather than a tight fit.
  snapshotBars: intFromEnv(process.env.SCANNER_SNAPSHOT_BARS, 1_000),

  snapshotWorkerEnabled: process.env.SCANNER_SNAPSHOT_WORKER_ENABLED?.trim() !== '0',
  snapshotBatchSize: intFromEnv(process.env.SCANNER_SNAPSHOT_BATCH_SIZE, 200),
  snapshotConcurrency: intFromEnv(process.env.SCANNER_SNAPSHOT_CONCURRENCY, 4),
  // Worker threads that run the per-symbol snapshot calculation, so a 50-symbol batch never blocks
  // the event loop that serves scans, /health and the leadership heartbeat. Clamped to
  // 1..`snapshotConcurrency`. The default of 1 keeps the calculation on one core, as the inline
  // drain had it; the main thread is left with reads, clones, writes and requests. Raise it only on
  // a host with spare cores. The Kubernetes worker pod is limited to one CPU and pins it to 1.
  snapshotCpuWorkers: intFromEnv(process.env.SCANNER_SNAPSHOT_CPU_WORKERS, 1),
  snapshotIdlePollMs: intFromEnv(process.env.SCANNER_SNAPSHOT_IDLE_POLL_MS, 5_000),
  snapshotLeaseMs: intFromEnv(process.env.SCANNER_SNAPSHOT_LEASE_MS, 120_000),

  fundamentalsWorkerEnabled: process.env.SCANNER_FUNDAMENTALS_WORKER_ENABLED?.trim() !== '0',
  // The app previously cached the same upstream payload for 60 seconds per process, so refreshing
  // on that cadence keeps freshness identical while taking the call off the request path.
  fundamentalsRefreshMs: intFromEnv(process.env.SCANNER_FUNDAMENTALS_REFRESH_MS, 60_000),
  fundamentalsTimeoutMs: intFromEnv(process.env.SCANNER_FUNDAMENTALS_TIMEOUT_MS, 15_000),
  // A snapshot older than this is reported to callers as a warning rather than served silently.
  fundamentalsStaleMs: intFromEnv(process.env.SCANNER_FUNDAMENTALS_STALE_MS, 15 * 60_000),
  // A refresh that returns fewer rows than this does not prune, even when the provider reports it
  // complete. About 11.4k US stocks are returned per refresh, so this only trips on a provider-side
  // collapse. Rows written is no measure: only changed rows are written.
  fundamentalsMinPruneRows: intFromEnv(process.env.SCANNER_FUNDAMENTALS_MIN_PRUNE_ROWS, 5_000),

  // Today's forming daily bar for listings nobody charts (`session-bar-worker.ts`): one TradingView
  // request per cycle, 15 minutes delayed.
  sessionBarsWorkerEnabled: process.env.SCANNER_SESSION_BARS_WORKER_ENABLED?.trim() !== '0',
  sessionBarsRefreshMs: intFromEnv(process.env.SCANNER_SESSION_BARS_REFRESH_MS, 60_000),
  sessionBarsTimeoutMs: intFromEnv(process.env.SCANNER_SESSION_BARS_TIMEOUT_MS, 15_000),
  // Daily rows recomputed per cycle for a moved bar. 100 a minute takes about 130 minutes over
  // ~13k rows and is well under the 240-360 rows a minute the worker sustained in the v8/v9
  // rebuilds, which saturated it; raise it only after measuring the worker's read time on VM 102.
  // 0 stores bars without queueing (docs/reviews/2026-10-18-scanner-intraday-forming-bar.md).
  sessionBarsRefreshPerCycle: countFromEnv(process.env.SCANNER_SESSION_BARS_REFRESH_PER_CYCLE, 100),
  // Scans read the folding bars and lay them over the daily rows' quote columns, so price, change
  // and volume are the bar's on every scan rather than after the paced rebuild (`scan.ts`).
  sessionBarOverlayEnabled: process.env.SCANNER_SESSION_BAR_OVERLAY_ENABLED?.trim() !== '0',

  symbolDirectoryWorkerEnabled: process.env.SCANNER_SYMBOL_DIRECTORY_WORKER_ENABLED?.trim() !== '0',
  // A listing directory changes by the hour at most -- new tickers, renames, delistings. Refreshing
  // on the fundamentals' one-minute cadence would be 360x the provider traffic for no new answers.
  symbolDirectoryRefreshMs: intFromEnv(process.env.SCANNER_SYMBOL_DIRECTORY_REFRESH_MS, 6 * 3_600_000),
  symbolDirectoryTimeoutMs: intFromEnv(process.env.SCANNER_SYMBOL_DIRECTORY_TIMEOUT_MS, 15_000),
  // A refresh smaller than this is treated as truncated and does not prune, so a short provider
  // response cannot delete most of the searchable universe.
  symbolDirectoryMinPruneRows: intFromEnv(process.env.SCANNER_SYMBOL_DIRECTORY_MIN_PRUNE_ROWS, 5_000),
  // Search is a keystroke path: the browser renders a bounded list, so the service never needs to
  // build a bigger one.
  symbolDirectoryMaxLimit: intFromEnv(process.env.SCANNER_SYMBOL_DIRECTORY_MAX_LIMIT, 50),

  symbolClassificationWorkerEnabled:
    process.env.SCANNER_SYMBOL_CLASSIFICATION_WORKER_ENABLED?.trim() !== '0',
  // A company's sector does not change. This rides its own two-day cadence instead of the
  // directory's six hours because re-asking for an unchanging field six times a day is provider
  // traffic that buys nothing -- and because keeping the two apart means a slow classification scan
  // can never delay a listing correction reaching search.
  symbolClassificationRefreshMs: intFromEnv(
    process.env.SCANNER_SYMBOL_CLASSIFICATION_REFRESH_MS,
    48 * 3_600_000,
  ),
  symbolClassificationTimeoutMs: intFromEnv(
    process.env.SCANNER_SYMBOL_CLASSIFICATION_TIMEOUT_MS,
    30_000,
  ),
  // The details pane asks about the symbols on screen, never the universe.
  symbolClassificationMaxSymbols: intFromEnv(
    process.env.SCANNER_SYMBOL_CLASSIFICATION_MAX_SYMBOLS,
    50,
  ),

  // Off unless set to exactly 1, unlike every other worker flag: the worker calls SEC and
  // TradingView on its own schedule (prewarm included), so an API pod or a local run must opt in.
  financialsWorkerEnabled: process.env.SCANNER_FINANCIALS_WORKER_ENABLED?.trim() === '1',
  // SEC asks automated clients for a contact (an email address or URL) in the User-Agent. Without
  // one the SEC client stays disabled and only TradingView financials are fetched.
  secEdgarUserAgent: process.env.SEC_EDGAR_USER_AGENT,
  // 2.5 requests a second, a quarter of SEC's 10/s fair-access limit.
  financialsSecSpacingMs: intFromEnv(process.env.SCANNER_FINANCIALS_SEC_SPACING_MS, 400),
  financialsSecTimeoutMs: intFromEnv(process.env.SCANNER_FINANCIALS_SEC_TIMEOUT_MS, 20_000),
  financialsTradingViewTimeoutMs: intFromEnv(
    process.env.SCANNER_FINANCIALS_TRADINGVIEW_TIMEOUT_MS,
    20_000,
  ),
  // Symbols per claim. One TradingView request covers the whole batch (50 at most).
  financialsBatchSize: intFromEnv(process.env.SCANNER_FINANCIALS_BATCH_SIZE, 10),
  financialsIdlePollMs: intFromEnv(process.env.SCANNER_FINANCIALS_IDLE_POLL_MS, 15_000),
  // The largest directory stocks fetched before anyone opens them; 0 turns prewarming off.
  financialsPrewarmCount: countFromEnv(process.env.SCANNER_FINANCIALS_PREWARM_COUNT, 500),
  // `GET /financials` reads lake closes for the ratio tabs unless set to 0: the switch that takes
  // the read out of every request without an app deploy. Read once at start, so a new value takes
  // effect when the scanner container is recreated (on the VM, the next deploy or a compose up);
  // a plain restart keeps the old environment.
  financialsPricesEnabled: process.env.SCANNER_FINANCIALS_PRICES_ENABLED?.trim() !== '0',
  // The worker asks TradingView's quote websocket for annual estimates, report dates, forward
  // ratios and payout history unless set to 0. Off, the stored quote documents are still served
  // and the source's status row reads `disabled`. Read once at start, as the prices switch is.
  financialsQuoteEnabled: process.env.SCANNER_FINANCIALS_QUOTE_ENABLED?.trim() !== '0',
  // The worker asks Yahoo for a payer's dividend events when the quote has none, unless set to 0.
  financialsYahooEnabled: process.env.SCANNER_FINANCIALS_YAHOO_ENABLED?.trim() !== '0',
  // The worker asks TradingView's websockets for a fund's profile, holdings and AUM and flow
  // history (its own clients and status rows) unless set to 0. Off, stored fund documents are still
  // served. Read once at start.
  financialsFundEnabled: process.env.SCANNER_FINANCIALS_FUND_ENABLED?.trim() !== '0',

  // `/coverage` counts each registered set's ready markers from a tally this process keeps, and
  // re-reads only the rows written since the stamp it holds (`ready-marker-tally.ts`). Set to 0 to
  // run the full count statements on every call instead. Read once at start, so a new value takes
  // effect when the scanner container is recreated; a plain restart keeps the old environment.
  readyMarkerTallyEnabled: process.env.SCANNER_READY_MARKER_TALLY_ENABLED?.trim() !== '0',
  // Every Nth tally call for one registry and interval also runs the full count statement, logs
  // `[scanner] ready-marker tally mismatch` when the answers differ, and returns the statement's
  // answer. 0 turns the comparison off.
  readyMarkerTallyShadowEvery: countFromEnv(process.env.SCANNER_READY_MARKER_TALLY_SHADOW_EVERY, 40),

  // The scan's cache identity reads the fundamentals and directory revisions that migration 061's
  // triggers keep, two primary-key reads, instead of `count(*)` and `max(fetched_at)` over both
  // tables. Set to 0 to read the tables again. Read once at start, so a new value takes effect when
  // the scanner container is recreated; a plain restart keeps the old environment.
  sourceRevisionsEnabled: process.env.SCANNER_SOURCE_REVISIONS_ENABLED?.trim() !== '0',
  // Every Nth identity read also runs the table statement in the same snapshot and logs
  // `[scanner] source revision missed a change` when the tables moved and the revisions did not.
  // 0 turns the comparison off.
  sourceRevisionShadowEvery: countFromEnv(process.env.SCANNER_SOURCE_REVISION_SHADOW_EVERY, 50),

  // The scan's base rows are held per source (snapshot, fundamentals, directory) and joined in
  // process, so a fundamentals or directory refresh re-reads only that table. Set to 0 for the single
  // joined read of every snapshot row. Read once at start, so a new value takes effect when the
  // scanner container is recreated.
  baseRowsBySource: process.env.SCANNER_BASE_ROWS_BY_SOURCE?.trim() !== '0',
  // Every Nth by-source refresh that re-read fundamentals also runs the joined read in the
  // background and logs `[scanner] base-row source shadow: <n> of <m> rows differ`. 0 turns it off.
  baseRowsShadowEvery: countFromEnv(process.env.SCANNER_BASE_ROWS_SHADOW_EVERY, 100),

  scanMaxLimit: intFromEnv(process.env.SCANNER_SCAN_MAX_LIMIT, 500),
  scanMaxInFlight: intFromEnv(process.env.SCANNER_SCAN_MAX_IN_FLIGHT, 16),
  // Ceiling on an unpaginated response. Comfortably above the US universe, so it bounds a runaway
  // request without standing between a caller and a legitimate whole-market scan.
  scanMaxRows: intFromEnv(process.env.SCANNER_SCAN_MAX_ROWS, 25_000),
  scanMaxBodyBytes: intFromEnv(process.env.SCANNER_SCAN_MAX_BODY_BYTES, 128 * 1024),
  // Second-stage conditions read candle history for the candidates SQL could not settle. The cap
  // bounds that work before any of it starts.
  refineMaxCandidates: intFromEnv(process.env.SCANNER_REFINE_MAX_CANDIDATES, 2_000),
  refineConcurrency: intFromEnv(process.env.SCANNER_REFINE_CONCURRENCY, 4),

  // Auto trend lines are precomputed per registered settings set, so each active set adds its own
  // per-series cost to every refresh: about 4.7ms at the shipped 750-bar lookback and 10.4ms at
  // 1500, against ~2.9ms for all the base metrics together. Four sets per venue/interval is what
  // one person editing a filter actually cycles through, and it bounds that multiplier.
  trendlineMaxSets: intFromEnv(process.env.SCANNER_TRENDLINE_MAX_SETS, 4),
  // A set nobody has scanned with for a week stops being refreshed. Long enough that a saved scan
  // run weekly still finds its values waiting.
  trendlineSettingsTtlMs: intFromEnv(
    process.env.SCANNER_TRENDLINE_SETTINGS_TTL_MS,
    7 * 24 * 3_600_000,
  ),
  // How long a claimed sweep suppresses the next claim for the same settings set. It has to exceed
  // a real full-interval sweep -- a scan run while one is draining sees pending rows and must not
  // read that as a lost sweep -- and it is the longest a set can stay dark once one truly is lost.
  // Measured against the US universe a sweep is one to two minutes, so this is a small multiple.
  trendlineSweepRetryMs: intFromEnv(process.env.SCANNER_TRENDLINE_SWEEP_RETRY_MS, 5 * 60_000),
  // A published study costs ~0.33ms per symbol at the median (0.66ms with the warm-up probe pass),
  // roughly a seventh of one Auto Trend Line set, so a venue/interval can afford more of them than
  // it can afford geometries. Eight is what a full library of studies looks like in practice
  // without letting one person's browsing pin the worker to studies nobody else scans with.
  proscriptMaxSets: intFromEnv(process.env.SCANNER_PROSCRIPT_MAX_SETS, 8),
  proscriptSettingsTtlMs: intFromEnv(
    process.env.SCANNER_PROSCRIPT_SETTINGS_TTL_MS,
    7 * 24 * 60 * 60_000,
  ),
  // Same reasoning as the trend-line retry: it has to outlast a real full-interval sweep, or a
  // scan run while one is draining sees pending rows and claims a redundant second one.
  proscriptSweepRetryMs: intFromEnv(process.env.SCANNER_PROSCRIPT_SWEEP_RETRY_MS, 5 * 60_000),
  // Cover the scanner editor's 15,000-bar maximum plus the shared ATR warmup. These geometries
  // run in the bounded snapshot queue; a first scan reports progress until the sweep completes.
  // Larger API-only requests retain the explicit, capped per-request fallback.
  trendlineSnapshotMaxBars: intFromEnv(process.env.SCANNER_TRENDLINE_SNAPSHOT_MAX_BARS, 15_100),

  // S/R Vol zones are precomputed per registered geometry for the same reason trend lines are,
  // but the reason is correctness rather than coverage: a zone's monthly tier needs ~300 monthly
  // bars -- about 26 years of dailies -- before it sees the window the chart sees, and `refine.ts`
  // cannot ask for "the whole history". Only the snapshot reads it, so only the snapshot can
  // answer a dialled geometry with the numbers the chart draws.
  //
  // One more geometry costs ~1.0ms per symbol on a local 1,425-bar fixture and ~2.3ms at a
  // to-inception depth, against ~6.7ms for one trend-line set -- so four is generous here. It is
  // four anyway, to match what one person editing a filter cycles through.
  volumeZoneMaxSets: intFromEnv(process.env.SCANNER_VOLUME_ZONE_MAX_SETS, 4),
  // A geometry nobody has scanned with for a week stops being refreshed.
  volumeZoneSettingsTtlMs: intFromEnv(
    process.env.SCANNER_VOLUME_ZONE_SETTINGS_TTL_MS,
    7 * 24 * 3_600_000,
  ),
  // How long a claimed sweep suppresses the next claim for the same geometry. It has to exceed a
  // real sweep, and a sweep is the whole 1d universe recomputed with every registered cost by one
  // leader-elected process -- `snapshotConcurrency` overlaps awaits, and the per-symbol work runs
  // on `snapshotCpuWorkers` threads (one by default, the same single core the inline drain used).
  // Measured with the calculation inline: 1.1 minutes with nothing registered, 2.5 with one
  // trend-line set, 7.8 at the registry cap, on a fixture whose median symbol holds 1,425 daily
  // bars; a to-inception depth and a VM core put the worst case at 15-25 minutes. Re-firing early
  // is not free -- once `completeRefresh` has deleted finished rows, a second sweep re-inserts them
  // and the finished fraction is recomputed on the same bottleneck -- while too long only delays
  // the repair of a genuinely lost sweep, which `selectVolumeZoneSweepCoverage` reports as a number
  // meanwhile.
  volumeZoneSweepRetryMs: intFromEnv(process.env.SCANNER_VOLUME_ZONE_SWEEP_RETRY_MS, 30 * 60_000),
};
