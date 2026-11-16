/**
 * The identity of the indicator maths in this package.
 *
 * Every `scanner_metrics` row is stamped with this value. Reads accept only explicitly compatible
 * versions, while the worker replaces older rows in place. Additive metrics must not remove the
 * existing scanner universe during a rollout.
 *
 * Bump on any change that can move a computed value: a formula fix, a different default period,
 * a new smoothing, or a change to how a timeframe is derived.
 *
 * **Bump on a purely additive metric too.** A new key is not a new number, so nothing already
 * stored becomes wrong — but `enqueueStaleSeries` matches rows on the *exact* writer version, so a
 * row already stamped with the current one is never re-enqueued and never gains the new key. Left
 * unbumped, an added metric reaches a symbol only when its candles next change, which on a closed
 * market is no symbol at all: the filter reading it is shipped, valid, and silently matches
 * nobody. The bump is what asks the worker to enrich every row, and listing the previous version
 * as compatible is what keeps the universe answering from the old rows while it does.
 *
 * Registered study calculations can instead version their readiness keys. Their per-study sweep
 * rebuilds missing generations before those signals are served, without a global snapshot rebuild.
 */
export const SCANNER_ALGO_VERSION = 'scanner-v14';

/**
 * V4/V5 add or correct price extremes, V6 adds oscillator keys, V7 adds default SNR levels, V8
 * adds the weekly and monthly S/R Vol tiers and their scores, and V9 adds the merged S/R Vol
 * zones that replace them. V10 adds the 44 candlestick pattern flags; V11 corrects their Pine
 * comparison precision. V12 adds the anchored VWAP keys and their standard deviations. V13 moves
 * the performance columns to TradingView's definition (anchor bar's open, 90/180-day 3M/6M, dated
 * by the exchange's calendar); an older row serves the previous definition until rebuilt, which is
 * closer to right than a blank column. V14 reads the lake's listing-inception marker: All-time
 * extremes, and VWAP periods opening before the first stored bar, need a daily history that reaches
 * the listing. Daily rows say whether theirs does (`FROMLISTING`), and a VWAP bar that more lake
 * history would answer carries a `VWAPWAIT` mark. Readers retain older rows during rebuilds, but
 * gate corrected metric families separately so those fields remain unavailable until recomputed.
 */
export const scannerCompatibleAlgoVersions = (algoVersion: string): readonly string[] => {
  if (algoVersion === 'scanner-v14')
    return ['scanner-v14', ...scannerCompatibleAlgoVersions('scanner-v13')];
  if (algoVersion === 'scanner-v13')
    return ['scanner-v13', ...scannerCompatibleAlgoVersions('scanner-v12')];
  if (algoVersion === 'scanner-v12')
    return ['scanner-v12', ...scannerCompatibleAlgoVersions('scanner-v11')];
  if (algoVersion === 'scanner-v11')
    return ['scanner-v11', ...scannerCompatibleAlgoVersions('scanner-v10')];
  if (algoVersion === 'scanner-v10')
    return ['scanner-v10', ...scannerCompatibleAlgoVersions('scanner-v9')];
  if (algoVersion === 'scanner-v9')
    return [
      'scanner-v9',
      'scanner-v8',
      'scanner-v7',
      'scanner-v6',
      'scanner-v5',
      'scanner-v4',
      'scanner-v3',
    ];
  if (algoVersion === 'scanner-v8')
    return ['scanner-v8', 'scanner-v7', 'scanner-v6', 'scanner-v5', 'scanner-v4', 'scanner-v3'];
  if (algoVersion === 'scanner-v7')
    return ['scanner-v7', 'scanner-v6', 'scanner-v5', 'scanner-v4', 'scanner-v3'];
  if (algoVersion === 'scanner-v6') return ['scanner-v6', 'scanner-v5', 'scanner-v4', 'scanner-v3'];
  if (algoVersion === 'scanner-v5') return ['scanner-v5', 'scanner-v4', 'scanner-v3'];
  if (algoVersion === 'scanner-v4') return ['scanner-v4', 'scanner-v3'];
  return [algoVersion];
};

/**
 * Versions whose price extremes are the current calendar-window definition.
 *
 * V5 is where the extremes were corrected, so a V5 row's `High.52W` means today what a V6 row's
 * does. Suppressing extremes for every row that is merely *not the newest* would take the New
 * high / New low filters dark for the whole of an additive rebuild, which is a regression the
 * rebuild does not require -- only rows predating the correction have to be held back. A row
 * before V14 still holds All-time levels from a history that may not reach its listing; the
 * rebuild drops them where the lake has not proven it, and serving them meanwhile is no worse
 * than before.
 */
export const SCANNER_ACCURATE_EXTREME_VERSIONS: readonly string[] = [
  'scanner-v14',
  'scanner-v13',
  'scanner-v12',
  'scanner-v11',
  'scanner-v10',
  'scanner-v9',
  'scanner-v8',
  'scanner-v7',
  'scanner-v6',
  'scanner-v5',
];

/** Earlier pattern flags use raw float comparisons and must be rebuilt before serving. */
export const SCANNER_ACCURATE_CANDLESTICK_VERSIONS: readonly string[] = [
  'scanner-v14',
  'scanner-v13',
  'scanner-v12',
  'scanner-v11',
];
