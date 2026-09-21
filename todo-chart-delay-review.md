# Chart delay review

- [x] Inspect chart bootstrap and stream repair dependency.
- [x] Check indicator cost against the recorded settings.
- [x] Render canonical stock tails during full-history repair without granting feed authority.
- [x] Reject older bootstrap responses and keep a cold tail inside the viewport.
- [x] Prove the regression before the fix and verify daily/weekly recovery with Playwright and DevTools.
- [x] Inspect screenshots and remove task-created raw evidence.

## Review

Root cause: `handleStreamMessage` buffered every canonical stock bar and returned while a full-history repair was pending. The price remained stale even after current canonical rows arrived. The opening HTTP request also needed invalidation so an older response could not replace that newer tail.

Changes: retain the repair replay buffer but immediately merge its canonical tail into the visible pane; advance the existing series generation to reject an older opening load; keep `candlesConfirmed` false and ignore live status while repair is pending; clear a loading/error overlay when rows arrive. Reset the viewport when a formerly empty pane receives its first tail. Full repair still reconciles historical rows and grants feed authority.

Verification: before the source fix, the new META regression failed after 5 seconds with canvas price 680 instead of streamed 712.81. After the fix, `rtk proxy pnpm --dir app/procharts exec playwright test tests/e2e/weekly-price.spec.ts --trace on` passed all 4 cases in 17.8 seconds (META, APP, AAPL, BTCUSDT). The META case holds full confirmation for both daily and weekly, releases an older weekly bootstrap after the streamed tail, checks current price in both the canvas and OHLC legend, verifies the latest candle is inside the viewport and the loading overlay is hidden, requires no Feed live status until full confirmation, and verifies repaired history retains the current tail. Chromium Runtime and Network evidence showed no runtime exceptions or console errors; confirmation responses had not arrived when the current price was already visible. Screenshot inspection confirmed the weekly candle and price were visible after repair. Focused ESLint passed.

A deterministic benchmark with the recorded Auto Trend Lines settings (pivot 8, lookback 15000, touches 3, lines 3, ATR tolerance 0.4, maximum length 15000) took 2.79 ms for 180 bars, 12.01 ms for 750, 247.62 ms for 3500, and 388.42 ms for 15000 on this machine. This is bounded local evidence, not a live-market performance guarantee.

Mocks: fixture authentication, HTTP candles/quotes/metadata, WebSocket and EventSource; no live provider accuracy claim. CDP inspected the browser request/response lifecycle, including deliberately held confirmation requests. Port 3100 was released and tsconfig matched HEAD. Weekly-price screenshots and trace archives were removed after inspection. Shared `.next-e2e` remains for the parent agent to clean after its final verification.

## Independent scanner and WAL review

- [x] Review no-op snapshot persistence, watermarks/deltas, and data-quality timestamp semantics.
- [x] Review trend-line completion markers, partial sweep retries, source/algo repairs, and held leases.
- [x] Check all updated sweep call sites and PostgreSQL regression assertions.
- [x] Review instance WAL settings and disposable regression durability/persistence claims.

No blocking source defects found. Snapshot no-op writes leave the delta watermark stable only when all stored semantic fields are unchanged; the worker still completes queue claims when zero rows are written. Ingestion does not re-stamp unchanged candles, avoiding repeated data-quality stale findings from unchanged snapshot timestamps. Ready markers cover completed calculations with no line. The sweep excludes completed geometries while retaining missing markers, new source revisions, outdated algorithms, and the existing requeue timestamp behavior under held worker leases. Every sweep call site supplies requested signatures.

The WAL configuration uses reloadable settings and leaves `fsync` and `full_page_writes` enabled. Its regression applies configuration twice, verifies reduced WAL for equivalent writes, checks row contents and effective settings, and checks persistence after restart. It verifies graceful restart persistence, not a simulated crash recovery scenario.

Nonblocking test recommendation sent to the main agent: the snapshot-persistence regression encloses all upserts in one transaction, fixing `now()` across calls. It proves physical no-op behavior using `ctid`, but a separate transaction/autocommit case is needed to directly prove timestamp advancement and delta visibility after semantic changes. No source edits were made during this review.
