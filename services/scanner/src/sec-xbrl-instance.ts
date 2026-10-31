import type {
  SecInstanceShareCounts,
  SecStatementsDocument,
} from '../../../packages/scanner-core/src/financials/document.ts';

import type { SecQuarterlyReport } from './sec-edgar.ts';

/**
 * Quarter-end common share counts from a 10-Q's XBRL instance, for filers whose 10-Qs show the
 * count only as a fact with a dimension, which companyfacts leaves out:
 * - in the equity statement, on `StatementEquityComponentsAxis` = `CommonStockMember`: NVDA's
 *   24,147M at 2026-07-26 is in its 10-Q's instance and nowhere in companyfacts. TradingView's
 *   quarterly `total_shares_outstanding` is that count;
 * - on the balance sheet, per share class (`StatementClassOfStockAxis`). With one class that is
 *   the company's count to the share; with several, the listed class's is TradingView's row
 *   (META's Class A), while its per-share figures divide by every class.
 *
 * The instance is the one EDGAR extracts from an inline XBRL 10-Q (`<primary document>_htm.xml`),
 * read with a few regular expressions: the scanner has no XML dependency, and EDGAR writes every
 * such file the same way.
 */

/**
 * The quarters a build looks at: three fiscal years, so the 11 quarterly columns TradingView's
 * widest in-chart Statistics table shows get counts. One 10-Q's equity statement covers four of
 * them (its quarter, the quarter before, and both a year earlier).
 */
export const INSTANCE_SHARE_COUNT_QUARTERS = 12;

const COVER_SHARES_CONCEPT = 'dei:EntityCommonStockSharesOutstanding';
/** The Common Stock column, first found wins; META's combines it with paid-in capital. */
const COMMON_STOCK_MEMBERS: readonly string[] = [
  'us-gaap:CommonStockMember',
  'us-gaap:CommonStockIncludingAdditionalPaidInCapitalMember',
];
const TREASURY_STOCK_MEMBER = 'us-gaap:TreasuryStockCommonMember';
const EQUITY_COMPONENTS_AXIS = 'us-gaap:StatementEquityComponentsAxis';
const CLASS_OF_STOCK_AXIS = 'us-gaap:StatementClassOfStockAxis';
const COMMON_SHARE_CONCEPTS: ReadonlySet<string> = new Set([
  'us-gaap:CommonStockSharesOutstanding',
  'us-gaap:SharesOutstanding',
]);
const CLASS_SHARE_CONCEPT = 'us-gaap:CommonStockSharesOutstanding';
const TREASURY_SHARE_CONCEPTS: ReadonlySet<string> = new Set([
  'us-gaap:TreasuryStockCommonShares',
  'us-gaap:TreasuryStockShares',
]);

const CONTEXT_PATTERN =
  /<(?:xbrli:)?context\b[^>]*\bid="([^"]+)"[^>]*>([\s\S]*?)<\/(?:xbrli:)?context>/g;
const MEMBER_PATTERN =
  /<xbrldi:explicitMember\b[^>]*\bdimension="([^"]+)"[^>]*>\s*([^<\s]+)\s*<\/xbrldi:explicitMember>/g;
const INSTANT_PATTERN = /<(?:xbrli:)?instant>\s*(\d{4}-\d{2}-\d{2})\s*<\/(?:xbrli:)?instant>/;
const FACT_PATTERN = /<((?:us-gaap|dei):[A-Za-z]+)\b([^>]*)>([^<]*)<\/\1>/g;
const CONTEXT_REF_PATTERN = /\bcontextRef="([^"]+)"/;
const NUMBER_PATTERN = /^-?\d+(?:\.\d+)?$/;
const SECURITY_TITLE_PATTERN = /<dei:Security12bTitle\b[^>]*>([^<]*)<\/dei:Security12bTitle>/g;
/** "Class A Common Stock", "Class&#160;A Non-voting Common Stock". */
const COMMON_CLASS_TITLE_PATTERN = /\bClass(?:\s|&#160;|&nbsp;)+([A-Z])\b.*\bcommon\b/i;

interface InstantContext {
  /** The context's one dimension: an equity statement column, a share class, or none. */
  axis: 'equity' | 'class' | null;
  member: string | null;
  end: string;
}

type CountsByEnd = Map<string, number>;

/**
 * Each instant context with no dimension, or whose only dimension is the equity statement's
 * column or a share class, mapped to that member and the date.
 */
const readInstantContexts = (instance: string): Map<string, InstantContext> => {
  const contexts = new Map<string, InstantContext>();
  for (const [, id, body] of instance.matchAll(CONTEXT_PATTERN)) {
    if (body.includes('typedMember')) continue;
    const members = [...body.matchAll(MEMBER_PATTERN)];
    const instant = body.match(INSTANT_PATTERN);
    if (instant === null) continue;
    if (members.length === 0) contexts.set(id, { axis: null, member: null, end: instant[1] });
    if (members.length !== 1) continue;
    const [, dimension, member] = members[0];
    if (dimension === EQUITY_COMPONENTS_AXIS) {
      contexts.set(id, { axis: 'equity', member, end: instant[1] });
    } else if (dimension === CLASS_OF_STOCK_AXIS) {
      contexts.set(id, { axis: 'class', member, end: instant[1] });
    }
  }
  return contexts;
};

/** Records a member's count on a date; the first fact for a date wins. */
const recordCount = (
  byMember: Map<string, CountsByEnd>,
  member: string,
  end: string,
  value: number,
): void => {
  const counts = byMember.get(member) ?? new Map<string, number>();
  if (!counts.has(end)) counts.set(end, value);
  byMember.set(member, counts);
};

/**
 * The member of the one common class the cover registers under section 12(b), from its title
 * ("Class A Common Stock" gives `us-gaap:CommonClassAMember`), or `null`.
 */
const findListedClassMember = (instance: string): string | null => {
  const letters = new Set<string>();
  for (const [, title] of instance.matchAll(SECURITY_TITLE_PATTERN)) {
    const letter = title.match(COMMON_CLASS_TITLE_PATTERN)?.[1];
    if (letter !== undefined) letters.add(letter.toUpperCase());
  }
  return letters.size === 1 ? `us-gaap:CommonClass${[...letters][0]}Member` : null;
};

/**
 * Whether the Common Stock column counts issued shares, so the Treasury Stock column comes off
 * it. FCX's does (1,630M less 194M at 2026-06-30, its cover's 1,436M); Cineverse's already counts
 * outstanding shares beside its treasury column (19,428,000 and 830,000 at 2025-12-31, its cover's
 * 19,569,866). Decided on the newest date with both columns: the reading nearer the instance's
 * company-wide cover count, issued when there is no such count.
 */
const countsIssuedShares = (
  common: ReadonlyMap<string, number>,
  treasury: ReadonlyMap<string, number>,
  cover: number | null,
): boolean => {
  const latest = [...common.keys()]
    .filter((end) => treasury.has(end))
    .sort()
    .at(-1);
  if (cover === null || latest === undefined) return true;
  const column = common.get(latest) ?? 0;
  const outstanding = column - (treasury.get(latest) ?? 0);
  return Math.abs(outstanding - cover) < Math.abs(column - cover);
};

const toSortedCounts = (counts: Iterable<[string, number]>): SecInstanceShareCounts['counts'] =>
  [...counts]
    .map(([end, value]) => ({ end, value }))
    .filter((count) => count.value > 0)
    .sort((left, right) => left.end.localeCompare(right.end));

/**
 * The common shares outstanding at every instant the instance shows, oldest first; a date whose
 * count is not positive is left out. A context with a second dimension (a class beside the equity
 * statement's column, a legal entity) is skipped.
 * - `counts`, the company's: a single class's balance-sheet count where there is one (Cineverse's
 *   20,532,531 at 2026-03-31, where its equity statement column holds the 21,363,000 issued),
 *   else the Common Stock column's (`CommonStockSharesOutstanding` or `SharesOutstanding`), less
 *   the Treasury Stock column's on the same date where the column counts issued shares
 *   (`countsIssuedShares`).
 * - `listedClassCounts`, when the cover counts each class and none for the company, and names one
 *   listed common class: that class's balance-sheet counts (META's Class A).
 */
export const readInstanceShareCounts = (
  instance: string,
): Pick<SecInstanceShareCounts, 'counts' | 'listedClassCounts'> => {
  const contexts = readInstantContexts(instance);
  const columns = new Map<string, CountsByEnd>();
  const classes = new Map<string, CountsByEnd>();
  const treasury = new Map<string, number>();
  const covers = new Set<number>();
  for (const [, concept, attributes, text] of instance.matchAll(FACT_PATTERN)) {
    const contextId = attributes.match(CONTEXT_REF_PATTERN)?.[1];
    const context = contextId === undefined ? undefined : contexts.get(contextId);
    const value = text.trim();
    if (context === undefined || !NUMBER_PATTERN.test(value)) continue;
    const { axis, member, end } = context;
    if (axis === null || member === null) {
      if (concept === COVER_SHARES_CONCEPT) covers.add(Number(value));
    } else if (axis === 'class') {
      if (concept === CLASS_SHARE_CONCEPT) recordCount(classes, member, end, Number(value));
    } else if (COMMON_STOCK_MEMBERS.includes(member) && COMMON_SHARE_CONCEPTS.has(concept)) {
      recordCount(columns, member, end, Number(value));
    } else if (member === TREASURY_STOCK_MEMBER && TREASURY_SHARE_CONCEPTS.has(concept)) {
      if (!treasury.has(end)) treasury.set(end, Number(value));
    }
  }
  const common =
    COMMON_STOCK_MEMBERS.map((member) => columns.get(member)).find((counts) => counts) ??
    new Map<string, number>();
  const cover = covers.size === 1 ? [...covers][0] : null;
  const issued = countsIssuedShares(common, treasury, cover);
  const onlyClass = classes.size === 1 ? [...classes.values()][0] : new Map<string, number>();
  const ends = new Set([...common.keys(), ...onlyClass.keys()]);
  const counts = toSortedCounts(
    [...ends].map((end): [string, number] => {
      const own = onlyClass.get(end);
      if (own !== undefined && own > 0) return [end, own];
      const held = treasury.get(end) ?? 0;
      return [end, held < 0 ? 0 : (common.get(end) ?? 0) - (issued ? held : 0)];
    }),
  );
  const listedMember =
    covers.size === 0 && classes.size > 1 ? findListedClassMember(instance) : null;
  const listedClassCounts = toSortedCounts(
    listedMember === null ? [] : (classes.get(listedMember) ?? []),
  );
  return listedClassCounts.length > 0 ? { counts, listedClassCounts } : { counts };
};

/**
 * The next 10-Q whose instance a build reads, or `null` when there is none: the newest of the
 * document's last `INSTANCE_SHARE_COUNT_QUARTERS` first-to-third quarters that has no count, no
 * count in an instance read before, and a 10-Q reporting on it that has not been read. The fourth
 * quarter is the 10-K's year-end count.
 * - None for a multi-class issuer: the normalizer reads TradingView's per-class figures instead.
 * - A filer whose companyfacts hold no cover count reads one instance, and more only when it
 *   names the listed class (`listedClassCounts`, per-class covers): the normalizer uses no other
 *   counts there. Each quarter then needs its own 10-Q, the one balance sheet with its count.
 */
export const pickNextInstanceRead = (
  document: SecStatementsDocument,
  reports: readonly SecQuarterlyReport[],
  reads: readonly SecInstanceShareCounts[],
  multiClassIssuer: boolean,
): SecQuarterlyReport | null => {
  const shares = document.supplementaryRows?.['common-shares-outstanding'];
  if (multiClassIssuer || shares === undefined) return null;
  const listed = reads.some((read) => read.listedClassCounts !== undefined);
  if (document.sharesOutstanding.length === 0 && reads.length > 0 && !listed) return null;
  const readAccessions = new Set(reads.map((read) => read.accession));
  const countedEnds = new Set(
    reads.flatMap((read) =>
      (listed ? (read.listedClassCounts ?? []) : read.counts).map((count) => count.end),
    ),
  );
  const { quarterly } = document.periods;
  const oldest = Math.max(0, quarterly.length - INSTANCE_SHARE_COUNT_QUARTERS);
  for (let index = quarterly.length - 1; index >= oldest; index -= 1) {
    const period = quarterly[index];
    if (period.fiscalPeriod === 'Q4' || (!listed && shares.quarterly[index] !== null)) continue;
    if (countedEnds.has(period.end)) continue;
    const report = reports.find(
      (candidate) =>
        candidate.reportDate === period.end && !readAccessions.has(candidate.accession),
    );
    if (report !== undefined) return report;
  }
  return null;
};

/** The 10-Q instance request that stopped a build's reads early. */
export interface InstanceReadFailure {
  accession: string;
  error: unknown;
}

export interface CollectedInstanceReads {
  /** The stored reads, then this build's, in the order they were made. */
  reads: SecInstanceShareCounts[];
  /** Set when a request failed; its 10-Q is not in `reads`, so a later build asks again. */
  failure: InstanceReadFailure | null;
}

/**
 * The 10-Q instance reads of one build, after the stored ones: each 10-Q `pickNextInstanceRead`
 * picks, fetched through `fetchInstance`. A 404 (`null`) is kept as an empty read, so it is not
 * asked again. The reads stop when no 10-Q is left, at an instance without its own quarter's count
 * (a filer whose equity statement has no such column, DE or BWA, costs one request per new 10-Q),
 * or at a failed request. The counts only fill quarters companyfacts leaves empty, so a failure
 * keeps the reads made before it instead of failing the build.
 * @throws The failed request's error when `signal` is aborted.
 */
export const collectInstanceShareCounts = async (
  document: SecStatementsDocument,
  reports: readonly SecQuarterlyReport[],
  storedReads: readonly SecInstanceShareCounts[],
  options: {
    multiClassIssuer: boolean;
    fetchInstance: (report: SecQuarterlyReport) => Promise<string | null>;
    signal?: AbortSignal;
  },
): Promise<CollectedInstanceReads> => {
  const { multiClassIssuer, fetchInstance, signal } = options;
  const reads = [...storedReads];
  for (
    let report = pickNextInstanceRead(document, reports, reads, multiClassIssuer);
    report !== null;
    report = pickNextInstanceRead(document, reports, reads, multiClassIssuer)
  ) {
    const { accession, filed, reportDate } = report;
    let instance: string | null;
    try {
      instance = await fetchInstance(report);
    } catch (error) {
      if (signal?.aborted) throw error;
      return { reads, failure: { accession, error } };
    }
    const read = instance === null ? { counts: [] } : readInstanceShareCounts(instance);
    reads.push({ accession, filed, ...read });
    if (!read.counts.some((count) => count.end === reportDate)) break;
  }
  return { reads, failure: null };
};
