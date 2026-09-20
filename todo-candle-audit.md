# Candle reconciliation checklist

- [x] Read project guidelines, naming and verification instructions, and the feature index.
- [x] Inspect canonical provider, validation, persistence, and settlement contracts.
- [x] Implement bounded tail and rotating historical audits using canonical ingestion.
- [x] Prove missing candles and revised OHLCV are repaired by reading stored rows again.
- [x] Test unavailable providers, partial coverage, source-priority rejection, calendar gaps, and every supported interval/venue.
- [x] Run focused tests and service type checking; record provider limitations.

## Review

Implemented `auditCandleSeries` with injectable provider and persistence IO. Tail windows include existing timestamps so price changes are refreshed. Historical windows rotate backward across the configured provider's retention, with bounded fetches and no synthetic calendar gaps. The worker uses the existing Yahoo/SIP selection, settlement, source priority, calendar-period locking, validation, and ingestion receipts. Every candidate repair is read back; rejected writes remain unresolved.

Normal forming-bar updates remain healthy after persistence and are counted separately from defects. Missing candles and settled revisions produce repair results. Provider failures expose fixed error categories, never raw exception bodies. Empty tail results remain unavailable. A historical window is verified empty only when an undegraded provider certifies the whole range and storage is also empty; contradictory stored history is unresolved.

The production adapter captures the source revision before provider fetches, then rechecks it in a dedicated serializable database transaction. Canonical writes, moved-period cleanup, and verification reads commit together. Concurrent ingestion either rejects the fetched response before writing or forces a serialization rollback. Transactions hold no locks during provider network requests and use five-second lock and fifteen-second statement limits. The only market-data change widens the canonical reader's database argument to accept a transaction client.

Verification: 18 focused reconciliation tests and six PostgreSQL concurrency subtests passed (25 runner tests including the parent integration test). The market-data DB, candle-validation, and stock-provider suites passed, and the data-quality TypeScript build passed. Real PostgreSQL tests cover concurrent changes during provider fetch, same-row writes, different-row writes in the same series, insertion of an absent series, rollback of period-key deletion, and preserved source priority. The remaining focused tests cover holes, revisions, routine current prices, absent/degraded/partial provider coverage, cancellation, deadlines, negative-price venues, sanitized errors, and every supported venue/interval. Parent task owns browser/DevTools scanner verification.

Provider limits: this contract covers the five persisted lake venues and eleven intervals. Crypto uses separate direct exchange paths. Without SIP access, Yahoo retains roughly 30 days of one-minute history, 60 days below one hour, and 730 days of hourly-derived history; one-minute requests are capped at seven days. SIP history starts in July 2020. Repairs cannot reconstruct provider-unavailable history or override stronger stored provenance. Empty ranges before listing are traversed without inferring an IPO date. This branch has no separate adjustment-epoch contract; it reuses canonical corporate-action normalization and source priority unchanged.
