/**
 * Bookkeeping shared by the crypto and stock series repairs.
 *
 * The two controllers reconcile very differently — index-shifted versus
 * time-anchored viewports, interval gaps versus calendar gaps, a WebSocket batch
 * buffer versus an SSE `replaceFrom` truncation — and those differences are real,
 * so they stay apart. What they cannot afford to have two copies of is *this*:
 * which repair is currently the live one for a series.
 *
 * That guard is what stops a slow in-flight repair from committing its result
 * over newer state after the series was superseded, restarted or torn down. A
 * divergence between the two copies would not be a style problem; it would be a
 * pane silently rolling backwards. One implementation, with tests it never had
 * while it lived twice inside a 19,000-line component.
 *
 * The generation counter lives here too, so a repair's identity cannot be minted
 * from a counter that the registry does not know about.
 */

export interface SeriesRepair {
  seriesKey: string;
  generation: number;
  controller: AbortController;
}

export interface SeriesRepairRegistryOptions {
  /**
   * Torn-down owners report `true` and every repair stops being current.
   *
   * The stock controller lives inside an effect closure and tracks a `disposed`
   * flag; the crypto controller lives on refs and simply aborts everything. The
   * default keeps the crypto behavior, so both models fit without a branch.
   */
  isDisposed?: () => boolean;
}

export interface SeriesRepairRegistry<T extends SeriesRepair> {
  get(seriesKey: string): T | undefined;
  has(seriesKey: string): boolean;
  /** Mint the next identity. Callers put it on the repair they are constructing. */
  nextGeneration(): number;
  register(repair: T): void;
  /**
   * Whether `repair` is still the registered repair for its series.
   *
   * Object identity settles it: a superseding repair is always a new object, so
   * comparing generations as well would be redundant.
   */
  isRegistered(repair: T): boolean;
  /** `isRegistered` and still runnable — the guard for resuming after an await. */
  isCurrent(repair: T): boolean;
  /** Deregister only if still registered; reports whether it was. */
  retire(repair: T): boolean;
  /** Abort every in-flight repair and empty the registry. */
  abortAll(): void;
  values(): IterableIterator<T>;
  readonly size: number;
}

export const createSeriesRepairRegistry = <T extends SeriesRepair>({
  isDisposed = () => false,
}: SeriesRepairRegistryOptions = {}): SeriesRepairRegistry<T> => {
  const repairs = new Map<string, T>();
  let generation = 0;

  const isRegistered = (repair: T) => !isDisposed() && repairs.get(repair.seriesKey) === repair;

  return {
    get: (seriesKey) => repairs.get(seriesKey),
    has: (seriesKey) => repairs.has(seriesKey),
    nextGeneration: () => (generation += 1),
    register: (repair) => void repairs.set(repair.seriesKey, repair),
    isRegistered,
    isCurrent: (repair) => isRegistered(repair) && !repair.controller.signal.aborted,
    retire: (repair) => {
      if (!isRegistered(repair)) return false;
      repairs.delete(repair.seriesKey);
      return true;
    },
    abortAll: () => {
      for (const repair of repairs.values()) repair.controller.abort();
      repairs.clear();
    },
    values: () => repairs.values(),
    get size() {
      return repairs.size;
    },
  };
};
