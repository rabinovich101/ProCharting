/**
 * The identity of the indicator maths in this package.
 *
 * Every `scanner_metrics` row is stamped with this value. Reads accept only explicitly compatible
 * versions, while the worker replaces older rows in place. Additive metrics must not remove the
 * existing scanner universe during a rollout.
 *
 * Bump on any change that can move a computed value: a formula fix, a different default period,
 * a new smoothing, or a change to how a timeframe is derived.
 */
export const SCANNER_ALGO_VERSION = 'scanner-v5';

/** V4/V5 only add or correct price extremes; readers omit old extremes during their rebuild. */
export const scannerCompatibleAlgoVersions = (algoVersion: string): readonly string[] => {
  if (algoVersion === 'scanner-v5') return ['scanner-v5', 'scanner-v4', 'scanner-v3'];
  if (algoVersion === 'scanner-v4') return ['scanner-v4', 'scanner-v3'];
  return [algoVersion];
};
