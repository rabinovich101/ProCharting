/**
 * The identity of the indicator maths in this package.
 *
 * Every `scanner_metrics` row is stamped with this value, and the scan boundary refuses a row
 * whose stamp does not match the running code. Bumping it therefore invalidates the snapshot
 * rather than silently changing what a stored signal means during a rollout — the same
 * fail-closed contract `packages/proscript` uses for its detector version.
 *
 * Bump on any change that can move a computed value: a formula fix, a different default period,
 * a new smoothing, or a change to how a timeframe is derived.
 */
export const SCANNER_ALGO_VERSION = 'scanner-v2';
