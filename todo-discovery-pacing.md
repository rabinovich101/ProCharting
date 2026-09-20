# Discovery write pacing

- [x] Inspect discovery batches, maintenance leases, and cancellation.
- [x] Add an optional pause after committed productive batches.
- [x] Pace production discovery for at least five seconds and four times database elapsed time.
- [x] Keep already-seeded pages fast and make shutdown interrupt waits.
- [x] Verify batch ordering, conflict-only behavior, and worker cancellation.

## Review

Discovery now accepts an optional callback after productive batches. The worker supplies an
abortable wait of `max(5000, ceil(4 * databaseElapsedMs))` milliseconds after each committed batch.
Direct discovery callers remain fast unless they opt into the callback. Pages containing only
already-seeded jobs do not wait. Shutdown interrupts a pending pause and does not record the
unfinished discovery pass as recovered.

Four focused pacing tests and the existing worker-recovery regression passed. They verify the
first INSERT completes before the next page is allowed to run, conflict-only pages never pause,
the production minimum and ratio, and worker cancellation during the actual five-second pause.
The data-quality TypeScript build passed. No browser artifacts were created by this subtask.

Pacing is per process. The existing five-minute lease remains unchanged; expired-lease
overlap remains idempotent through `ON CONFLICT DO NOTHING`. Production currently has one quality
replica. This change does not claim global rate limiting or renew a lease without ownership proof.
