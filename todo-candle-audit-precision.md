# Candle audit precision checklist

- [x] Inspect canonical float8 storage and comparison paths.
- [x] Confirm the production discrepancy is rounded PostgreSQL output, not lost stored precision.
- [x] Reproduce the false mismatch and preserve genuine tiny price/volume changes in PostgreSQL tests.
- [x] Apply an audit-local serialization fix without introducing a market tolerance.
- [x] Run focused tests and record the review.

## Review

Production uses `extra_float_digits=0`. The affected float8 row retains bytes `40136c8b40000000`, which represent the provider value `4.855999946594238`; PostgreSQL formats it as `4.85599994659424` at the session's reduced text precision. Exact comparisons therefore reject an unchanged canonical row. The stored data is intact.

The audit's existing serializable transaction now sets `extra_float_digits=3` locally, so both canonical verification reads preserve the stored binary value. Exact comparisons, provenance rules, and storage semantics remain unchanged. The session setting is restored after the transaction.

Three new PostgreSQL regressions failed against the original code and passed after the fix: an unchanged value remains healthy, a one-ULP tiny-price correction is repaired and verified, and a genuine tiny-volume discrepancy blocked by stronger provenance remains unresolved. The precision fixture explicitly starts with `extra_float_digits=0`, checks the production value's stored bytes, and verifies the session still reports `0` after the audit. All 28 focused candle tests passed. The parent task owns full-suite, browser/DevTools, build, and release verification. No browser artifacts were created by this subtask.
