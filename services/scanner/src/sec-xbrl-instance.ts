import type {
  SecInstanceShareCounts,
  SecStatementsDocument,
} from '../../../packages/scanner-core/src/financials/document.ts';

import type { SecQuarterlyReport } from './sec-edgar.ts';

/**
 * Quarter-end common share counts from a 10-Q's XBRL instance, for filers whose 10-Qs show the
 * count only in the equity statement. There it is a fact on `StatementEquityComponentsAxis` =
 * `CommonStockMember`, and companyfacts keeps no fact with a dimension: NVDA's 24,147M at
 * 2026-07-26 is in its 10-Q's instance and nowhere in companyfacts. TradingView's quarterly
 * `total_shares_outstanding` is that count.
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
const COMMON_STOCK_MEMBER = 'us-gaap:CommonStockMember';
const TREASURY_STOCK_MEMBER = 'us-gaap:TreasuryStockCommonMember';
const EQUITY_COMPONENTS_AXIS = 'us-gaap:StatementEquityComponentsAxis';
const COMMON_SHARE_CONCEPTS: ReadonlySet<string> = new Set([
  'us-gaap:CommonStockSharesOutstanding',
  'us-gaap:SharesOutstanding',
]);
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

interface InstantContext {
  /** The equity statement column's member, or `null` for a context with no dimension. */
  member: string | null;
  end: string;
}

/**
 * Each instant context with no dimension, or whose only dimension is the equity statement's
 * column, mapped to that column's member and the date.
 */
const readInstantContexts = (instance: string): Map<string, InstantContext> => {
  const contexts = new Map<string, InstantContext>();
  for (const [, id, body] of instance.matchAll(CONTEXT_PATTERN)) {
    if (body.includes('typedMember')) continue;
    const members = [...body.matchAll(MEMBER_PATTERN)];
    const instant = body.match(INSTANT_PATTERN);
    if (instant === null) continue;
    if (members.length === 0) contexts.set(id, { member: null, end: instant[1] });
    if (members.length !== 1) continue;
    const [, dimension, member] = members[0];
    if (dimension === EQUITY_COMPONENTS_AXIS) contexts.set(id, { member, end: instant[1] });
  }
  return contexts;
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

/**
 * The common shares outstanding at every instant the instance's equity statement shows: the
 * Common Stock column's count (`CommonStockSharesOutstanding` or `SharesOutstanding`), less the
 * Treasury Stock column's on the same date where the column counts issued shares
 * (`countsIssuedShares`). A context with a second dimension (a share class, a legal entity) is not
 * the company's count and is skipped. Oldest first; a date whose count is not positive is left out.
 */
export const readEquityStatementShareCounts = (
  instance: string,
): SecInstanceShareCounts['counts'] => {
  const contexts = readInstantContexts(instance);
  const common = new Map<string, number>();
  const treasury = new Map<string, number>();
  const covers = new Set<number>();
  for (const [, concept, attributes, text] of instance.matchAll(FACT_PATTERN)) {
    const contextId = attributes.match(CONTEXT_REF_PATTERN)?.[1];
    const context = contextId === undefined ? undefined : contexts.get(contextId);
    const value = text.trim();
    if (context === undefined || !NUMBER_PATTERN.test(value)) continue;
    if (context.member === null) {
      if (concept === COVER_SHARES_CONCEPT) covers.add(Number(value));
    } else if (context.member === COMMON_STOCK_MEMBER && COMMON_SHARE_CONCEPTS.has(concept)) {
      if (!common.has(context.end)) common.set(context.end, Number(value));
    } else if (context.member === TREASURY_STOCK_MEMBER && TREASURY_SHARE_CONCEPTS.has(concept)) {
      if (!treasury.has(context.end)) treasury.set(context.end, Number(value));
    }
  }
  const cover = covers.size === 1 ? [...covers][0] : null;
  const issued = countsIssuedShares(common, treasury, cover);
  return [...common]
    .filter(([end]) => (treasury.get(end) ?? 0) >= 0)
    .map(([end, value]) => ({ end, value: value - (issued ? (treasury.get(end) ?? 0) : 0) }))
    .filter((count) => count.value > 0)
    .sort((left, right) => left.end.localeCompare(right.end));
};

/**
 * The next 10-Q whose instance a build reads, or `null` when there is none: the newest of the
 * document's last `INSTANCE_SHARE_COUNT_QUARTERS` first-to-third quarters that has no common share
 * count, no count in an instance read before, and a 10-Q reporting on it that has not been read.
 * The fourth quarter is the 10-K's year-end count. None for a filer whose cover lists no
 * company-wide count (a multi-class issuer among them): the normalizer would not use the counts.
 */
export const pickNextInstanceRead = (
  document: SecStatementsDocument,
  reports: readonly SecQuarterlyReport[],
  reads: readonly SecInstanceShareCounts[],
): SecQuarterlyReport | null => {
  const shares = document.supplementaryRows?.['common-shares-outstanding'];
  if (shares === undefined || document.sharesOutstanding.length === 0) return null;
  const readAccessions = new Set(reads.map((read) => read.accession));
  const countedEnds = new Set(reads.flatMap((read) => read.counts.map((count) => count.end)));
  const { quarterly } = document.periods;
  const oldest = Math.max(0, quarterly.length - INSTANCE_SHARE_COUNT_QUARTERS);
  for (let index = quarterly.length - 1; index >= oldest; index -= 1) {
    const period = quarterly[index];
    if (period.fiscalPeriod === 'Q4' || shares.quarterly[index] !== null) continue;
    if (countedEnds.has(period.end)) continue;
    const report = reports.find(
      (candidate) =>
        candidate.reportDate === period.end && !readAccessions.has(candidate.accession),
    );
    if (report !== undefined) return report;
  }
  return null;
};
