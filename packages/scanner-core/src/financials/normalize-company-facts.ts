/**
 * SEC companyfacts → `SecStatementsDocument`. Input is the parsed body of
 * `https://data.sec.gov/api/xbrl/companyfacts/CIK##########.json`; the output is deterministic for
 * a given body (fixed row, period and concept order, no clock), so the worker can compare hashes.
 *
 * - Only 10-K and 10-Q facts count (with amendments and transition reports); a proxy statement or
 *   an S-1 may repeat a figure, but it is not the filer's statement.
 * - A period is the (start, end) of a fact, never the filing's `fy`/`fp`. When several filings
 *   carry the same concept and period, the latest filed wins: amendments and restated
 *   comparatives replace what they correct. A flow fact counts only up to the next fiscal year's
 *   10-K (`keepUntilNextYearReport`).
 * - Rows come from `concept-map.ts`; quarters and the fiscal calendar from `period-derivation.ts`.
 * - A successor filer's body is read with its predecessor's (`predecessorCompanyFacts`), and the
 *   quarter-end share counts of 10-Q equity statements come in beside the body
 *   (`instanceShareCounts`).
 */
import {
  FINANCIALS_SCHEMA_VERSION,
  SEC_STATEMENTS_CONTENT_REVISION,
  type FinancialPeriod,
  type FiscalPeriodKind,
  type PeriodDerivation,
  type SecInstanceShareCounts,
  type SecStatementsDocument,
  type StatementKind,
  type StatementRow,
  type StatementRowUnit,
} from './document.ts';
import {
  BANK_ROW_DEFINITIONS,
  BANK_TEMPLATE_ANCHOR_ROW_IDS,
  EQUITY_STATEMENT_SHARES_SOURCE,
  isConceptSource,
  LISTED_CLASS_SHARES_SOURCE,
  parseFormulaTerm,
  SHARES_OUTSTANDING_CONCEPT,
  STATEMENT_ROW_DEFINITIONS,
  SUPPLEMENTARY_ROW_DEFINITIONS,
  type RowFormula,
  type RowSource,
  type StatementRowDefinition,
} from './concept-map.ts';
import {
  buildFiscalCalendar,
  classifyDuration,
  deriveQuarterAmounts,
  findFiscalYearNumber,
  findFiscalYearStart,
  findQuarterOrdinal,
  findRestatementCutoff,
  isIsoDate,
  locateFiscalQuarter,
  toDayNumber,
  toIsoDate,
  type FiscalCalendar,
  type FiscalQuarter,
  type FiscalYearSlots,
  type QuarterAmount,
  type SameBasisCheck,
} from './period-derivation.ts';

const ANNUAL_FORMS = new Set(['10-K', '10-K/A', '10-KT', '10-KT/A']);
const QUARTERLY_FORMS = new Set(['10-Q', '10-Q/A', '10-QT', '10-QT/A']);
const CURRENCY_UNIT = /^[A-Z]{3}$/;
const DEFAULT_CURRENCY = 'USD';

interface CompanyFact {
  /** `us-gaap:Revenues`. */
  concept: string;
  start: string | null;
  startDay: number | null;
  end: string;
  endDay: number;
  value: number;
  accession: string;
  form: string;
  filed: string;
}

type Measure = 'flow' | 'instant';

interface ConceptUse {
  unit: StatementRowUnit;
  measure: Measure;
}

interface Cell {
  value: number;
  derivation: PeriodDerivation;
  concepts: ReadonlySet<string>;
  facts: readonly CompanyFact[];
}

/** One row or concept: annual cells by fiscal year end day, quarterly cells by quarter key. */
interface Series {
  annual: Map<number, Cell>;
  quarterly: Map<string, Cell>;
}

interface QuarterRecord extends FiscalQuarter {
  key: string;
  endVotes: Map<number, number>;
  startVotes: Map<number, number>;
}

interface Ledger {
  calendar: FiscalCalendar;
  quarters: Map<string, QuarterRecord>;
  quarterKeysByEnd: Map<number, string>;
  yearStartVotes: Map<number, Map<number, number>>;
}

interface NormalizeOptions {
  cik: string;
  entityName?: string;
  /**
   * More than one listed share class reports under the CIK. Per-share figures and share counts
   * then belong to one class (BRK's are Class A's, 1,500 times Class B's), so the document leaves
   * them empty and the classes take theirs from TradingView.
   */
  multiClassIssuer?: boolean;
  /**
   * The companyfacts body of the filer this one succeeded (`findSecPredecessorCik`): its history,
   * read as this filer's (`spliceFactsRoots`).
   */
  predecessorCompanyFacts?: unknown;
  /**
   * The 10-Q XBRL instances read so far. `common-shares-outstanding` takes a count from them only
   * for a period no companyfacts source fills, and only when the cover gives one count for the
   * company or the instance names the listed class (`readInstanceShareFacts`), whose counts are
   * `listed-class-shares-outstanding`. The document keeps them for the next build.
   */
  instanceShareCounts?: readonly SecInstanceShareCounts[];
}

const DERIVATION_RANK: Record<PeriodDerivation, number> = {
  reported: 0,
  'ytd-difference': 1,
  'fy-minus-nine-months': 2,
};

const ROW_BY_ID = new Map(STATEMENT_ROW_DEFINITIONS.map((row) => [row.id, row]));
const BANK_ROW_BY_ID = new Map(BANK_ROW_DEFINITIONS.map((row) => [row.id, row]));

const listSourceConcepts = (source: RowSource): string[] => {
  if (typeof source === 'string') return [source];
  if ('largest' in source) return source.largest.filter((entry) => isConceptSource(entry));
  return source.formula
    .map((term) => parseFormulaTerm(term).source)
    .filter((term) => isConceptSource(term));
};

/** Every concept the rows read, with the unit and measure of the row that reads it. */
const listConceptUses = (
  rows: readonly StatementRowDefinition[],
): ReadonlyMap<string, ConceptUse> =>
  new Map(
    rows.flatMap((row) =>
      row.sources.flatMap((source) =>
        listSourceConcepts(source).map((concept): [string, ConceptUse] => [
          concept,
          {
            unit: row.unit,
            measure: row.measure ?? (row.statement === 'balance' ? 'instant' : 'flow'),
          },
        ]),
      ),
    ),
  );

const CONCEPT_USES = listConceptUses(STATEMENT_ROW_DEFINITIONS);
/** The banking rows' own concepts, read apart from `CONCEPT_USES` (`createBankConceptReader`). */
const BANK_CONCEPT_USES = listConceptUses(BANK_ROW_DEFINITIONS);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const isPeriodicForm = (form: string): boolean =>
  ANNUAL_FORMS.has(form) || QUARTERLY_FORMS.has(form);

const voteFor = (votes: Map<number, number>, day: number): void => {
  votes.set(day, (votes.get(day) ?? 0) + 1);
};

/** The most frequent day; a tie goes to the later day. */
const pickWinningVote = (votes: ReadonlyMap<number, number>): number | null => {
  let winner: number | null = null;
  let best = 0;
  for (const [day, count] of votes) {
    if (count > best || (count === best && winner !== null && day > winner)) {
      winner = day;
      best = count;
    }
  }
  return winner;
};

const compareFiling = (left: CompanyFact, right: CompanyFact): number =>
  left.filed.localeCompare(right.filed) ||
  left.accession.localeCompare(right.accession) ||
  left.value - right.value;

const pickLatestFiled = (left: CompanyFact | undefined, right: CompanyFact): CompanyFact =>
  left && compareFiling(left, right) >= 0 ? left : right;

const readFact = (concept: string, raw: unknown): CompanyFact | null => {
  if (!isRecord(raw)) return null;
  const { start, end, val, accn, form, filed } = raw;
  if (!isIsoDate(end) || typeof val !== 'number' || !Number.isFinite(val)) return null;
  if (typeof accn !== 'string' || typeof form !== 'string' || !isIsoDate(filed)) return null;
  if (!isPeriodicForm(form)) return null;
  const hasStart = isIsoDate(start);
  return {
    concept,
    start: hasStart ? start : null,
    startDay: hasStart ? toDayNumber(start) : null,
    end,
    endDay: toDayNumber(end),
    value: val === 0 ? 0 : val,
    accession: accn,
    form,
    filed,
  };
};

const readUnitFacts = (
  facts: Record<string, unknown>,
  concept: string,
  unit: string,
): unknown[] => {
  const [namespace, name] = concept.split(':');
  const conceptNode = isRecord(facts[namespace]) ? facts[namespace][name] : undefined;
  const units = isRecord(conceptNode) ? conceptNode.units : undefined;
  const list = isRecord(units) ? units[unit] : undefined;
  return Array.isArray(list) ? list : [];
};

/** Every periodic-form fact of one concept in one unit, across all filings. */
const readConceptFacts = (
  facts: Record<string, unknown>,
  concept: string,
  unit: string,
): CompanyFact[] =>
  readUnitFacts(facts, concept, unit)
    .map((raw) => readFact(concept, raw))
    .filter((fact): fact is CompanyFact => fact !== null);

/**
 * A 10-K's quarterly-data note repeats each quarter as a three-month fact, and as the latest
 * filing it would replace the 10-Q quarters. When a filing tags all four quarters of a year, they
 * must add up to the same filing's year: GE's 10-K filed 2017-02-24 tagged segment-sized
 * `Revenues` for every quarter of 2015 (10,801M against a year of 117,386M). Such a note is
 * dropped for that year; a restated note that adds up is kept. Only for amounts that add up.
 */
const QUARTER_NOTE_TOLERANCE = 0.01;

interface FilingDurations {
  years: { fact: CompanyFact; startDay: number }[];
  quarters: { fact: CompanyFact; startDay: number }[];
}

const dropInconsistentQuarterNotes = (facts: readonly CompanyFact[]): CompanyFact[] => {
  const byFiling = new Map<string, FilingDurations>();
  for (const fact of facts) {
    if (fact.startDay === null || !ANNUAL_FORMS.has(fact.form)) continue;
    const kind = classifyDuration(fact.startDay, fact.endDay);
    if (kind !== 'year' && kind !== 'quarter') continue;
    const filing = byFiling.get(fact.accession) ?? { years: [], quarters: [] };
    (kind === 'year' ? filing.years : filing.quarters).push({ fact, startDay: fact.startDay });
    byFiling.set(fact.accession, filing);
  }
  const dropped = new Set<CompanyFact>();
  for (const { years, quarters } of byFiling.values()) {
    for (const year of years) {
      const inside = quarters
        .filter(
          (quarter) => quarter.startDay >= year.startDay && quarter.fact.endDay <= year.fact.endDay,
        )
        .map((quarter) => quarter.fact);
      if (inside.length !== 4) continue;
      const total = inside.reduce((sum, quarter) => sum + quarter.value, 0);
      const scale = inside.reduce((sum, quarter) => sum + Math.abs(quarter.value), 0);
      if (Math.abs(total - year.fact.value) > QUARTER_NOTE_TOLERANCE * scale) {
        inside.forEach((quarter) => dropped.add(quarter));
      }
    }
  }
  return facts.filter((fact) => !dropped.has(fact));
};

const toPeriodKey = (fact: CompanyFact): string => `${fact.start ?? ''}/${fact.end}`;

/**
 * A flow fact of fiscal year Y counts only from filings that report through the end of Y+1: the
 * 10-K for Y, the 10-Qs and the 10-K for Y+1, and their amendments. TradingView keeps a year as
 * the next 10-K states it. GE's total revenue for 2021-2025 is 74.17, 58.12, 35.35, 38.70 and
 * 45.85 B there, each within 0.04% of the next 10-K's figure; the 10-K for 2023 restated 2021 to
 * 56.47 B for its spin-offs. Quarters take the same cutoff, so they add up to their year. A period
 * of a concept no such filing tags keeps its later filings, and so does a period in `uncapped`
 * (`findRebasedPeriods`).
 */
const keepUntilNextYearReport = (
  facts: readonly CompanyFact[],
  filings: readonly FilingSummary[],
  calendar: FiscalCalendar,
  uncapped: ReadonlySet<string> = new Set(),
): CompanyFact[] => {
  const reportEnds = new Map(filings.map((filing) => [filing.accession, filing.reportEnd]));
  const isBeforeCutoff = (fact: CompanyFact): boolean => {
    const cutoff = findRestatementCutoff(calendar, fact.endDay);
    const reportEnd = reportEnds.get(fact.accession);
    return cutoff === null || reportEnd === undefined || reportEnd <= cutoff;
  };
  const capped = new Set(facts.filter(isBeforeCutoff).map(toPeriodKey));
  return facts.filter(
    (fact) =>
      isBeforeCutoff(fact) || !capped.has(toPeriodKey(fact)) || uncapped.has(toPeriodKey(fact)),
  );
};

/** Each period's latest filed fact, by `start/end`. */
const findLatestByPeriod = (facts: readonly CompanyFact[]): Map<string, CompanyFact> => {
  const latest = new Map<string, CompanyFact>();
  for (const fact of facts) {
    const key = toPeriodKey(fact);
    latest.set(key, pickLatestFiled(latest.get(key), fact));
  }
  return latest;
};

/** One fact per (start, end): the latest filed. */
const keepLatestFiled = (facts: readonly CompanyFact[]): CompanyFact[] => [
  ...findLatestByPeriod(facts).values(),
];

/** The ISO currency most of the map's monetary facts are in (`USD` for every filer seen so far). */
const detectCurrency = (facts: Record<string, unknown>): string => {
  const counts = new Map<string, number>();
  for (const [concept, use] of CONCEPT_USES) {
    if (use.unit !== 'currency') continue;
    const [namespace, name] = concept.split(':');
    const conceptNode = isRecord(facts[namespace]) ? facts[namespace][name] : undefined;
    const units = isRecord(conceptNode) && isRecord(conceptNode.units) ? conceptNode.units : {};
    for (const [unit, list] of Object.entries(units)) {
      if (CURRENCY_UNIT.test(unit) && Array.isArray(list)) {
        counts.set(unit, (counts.get(unit) ?? 0) + list.length);
      }
    }
  }
  const ranked = [...counts].sort(
    (left, right) => right[1] - left[1] || left[0].localeCompare(right[0]),
  );
  return ranked[0]?.[0] ?? DEFAULT_CURRENCY;
};

const resolveUnitKey = (unit: StatementRowUnit, currency: string): string => {
  if (unit === 'per-share') return `${currency}/shares`;
  if (unit === 'shares') return 'shares';
  return currency;
};

// ---------------------------------------------------------------------------------------------
// Stock splits
// ---------------------------------------------------------------------------------------------

/**
 * Filers restate per-share figures and share counts after a split, but only for the periods their
 * new filings repeat (two or three years). Older periods keep their pre-split figures in
 * companyfacts: WMT's FY2021 diluted EPS is still 4.75 from before its 3-for-1 split of 2024,
 * against 1.62 for FY2022. Splits are found where a later filing restates a weighted share count
 * by a clean ratio, dated at the first filing on the new basis (`dateStockSplits`), and every
 * earlier per-share and share figure is put on today's basis.
 */
interface StockSplit {
  /** New shares per old share: 3 for a 3-for-1 split, 0.125 for GE's 1-for-8 reverse split. */
  factor: number;
  /** The first filing that reports split-adjusted figures. */
  effectiveFiled: string;
  /**
   * The last filing to state, on the old basis, a period that the first restating filing restates.
   * The split takes effect after it.
   */
  lastPreSplitFiled: string;
}

interface SplitEvidence {
  factor: number;
  /** The restated period, `start/end`. */
  period: string;
  /**
   * The first filing with the pre-split figure, the last filing seen with it and the first with the
   * adjusted one. A filing after the split can repeat the pre-split figure (an amendment of an
   * earlier filing, or a comparative left unrestated), so only the first is known to predate it.
   */
  since: string;
  after: string;
  until: string;
}

/** Restated counts are exact multiples up to the filer's rounding (WMT: 2,847M → 8,541M). */
const SPLIT_TOLERANCE = 0.001;
const SPLIT_FACTORS = [1.25, 1.5, ...Array.from({ length: 99 }, (_, index) => index + 2)];

/** The split factor a restatement ratio stands for, or `null` when it is not a clean one. */
const toSplitFactor = (ratio: number): number | null => {
  if (!(ratio > 0) || Math.abs(Math.log(ratio)) < Math.log(1.2)) return null;
  const forward = ratio >= 1 ? ratio : 1 / ratio;
  const clean = SPLIT_FACTORS.find(
    (factor) => Math.abs(forward - factor) / factor < SPLIT_TOLERANCE,
  );
  if (clean === undefined) return null;
  return ratio >= 1 ? clean : 1 / clean;
};

const collectSplitEvidence = (facts: readonly CompanyFact[]): SplitEvidence[] => {
  const byPeriod = new Map<string, CompanyFact[]>();
  for (const fact of facts) {
    const key = `${fact.start ?? ''}/${fact.end}`;
    byPeriod.set(key, [...(byPeriod.get(key) ?? []), fact]);
  }
  const evidence: SplitEvidence[] = [];
  for (const [period, list] of byPeriod) {
    const ordered = [...list].sort(compareFiling);
    const firstFiled = new Map<number, string>();
    for (const [index, later] of ordered.entries()) {
      const earlier = ordered[index - 1];
      // A figure an earlier filing already stated is a repeat, not a restatement.
      const repeated = firstFiled.has(later.value);
      if (!repeated) firstFiled.set(later.value, later.filed);
      if (!earlier || repeated || earlier.filed === later.filed || earlier.value <= 0) continue;
      const factor = toSplitFactor(later.value / earlier.value);
      if (factor !== null) {
        const since = firstFiled.get(earlier.value) ?? earlier.filed;
        evidence.push({ factor, period, since, after: earlier.filed, until: later.filed });
      }
    }
  }
  return evidence;
};

/**
 * Groups evidence of one split: the same factor, and filing windows that overlap (the split lies
 * between the first filing with the pre-split figure and the first adjusted one). One restated
 * period alone could be a correction (its basic and diluted counts are two pieces of evidence), so
 * a split needs the same restatement in at least two periods. A window starts at the first filing
 * with the pre-split figure because a later one can repeat it after the split: CNVS's 10-Q/A of
 * 2016-11-04 repeats, on the old basis, a 10-Q from before its 1-for-10 reverse split of 2016, and
 * the next 10-Q restates two of its periods. Dated from the 10-Q/A, they were a second 1-for-10
 * split. A group can take in evidence of the next split of the same factor: HEI's quarter to
 * 2018-01-31, restated by the second 5-for-4 split of 2018, joins the first one's group. So a
 * split's last pre-split filing comes from the evidence that dates it.
 */
const findStockSplits = (evidence: readonly SplitEvidence[]): StockSplit[] => {
  const clusters: (Omit<SplitEvidence, 'period' | 'after'> & {
    periods: Set<string>;
    lastPreSplitFiled: string;
  })[] = [];
  const ordered = [...evidence].sort(
    (left, right) => left.until.localeCompare(right.until) || left.after.localeCompare(right.after),
  );
  for (const item of ordered) {
    const cluster = clusters.find(
      (known) =>
        Math.abs(Math.log(known.factor / item.factor)) < SPLIT_TOLERANCE &&
        item.since < known.until &&
        known.since < item.until,
    );
    if (cluster) {
      if (item.until === cluster.until && item.after > cluster.lastPreSplitFiled) {
        cluster.lastPreSplitFiled = item.after;
      }
      cluster.since = cluster.since > item.since ? cluster.since : item.since;
      cluster.until = cluster.until < item.until ? cluster.until : item.until;
      cluster.periods.add(item.period);
    } else {
      const { factor, period, since, after, until } = item;
      clusters.push({ factor, since, until, periods: new Set([period]), lastPreSplitFiled: after });
    }
  }
  return clusters
    .filter((cluster) => cluster.periods.size >= 2)
    .map(({ factor, until, lastPreSplitFiled }) => ({
      factor,
      effectiveFiled: until,
      lastPreSplitFiled,
    }));
};

const toFilingPeriodKey = (fact: CompanyFact): string => `${fact.accession}|${toPeriodKey(fact)}`;

/**
 * An amendment repeats the figures of the filing it amends, on that filing's basis, even when it
 * is filed after a split: GNLN's 10-K/A of 2024-01-05 repeats its FY2022 10-K's counts from before
 * the 1-for-10 reverse split of 2023. Keyed by accession and period, for each amendment period
 * whose share counts all repeat earlier filings' figures: the day those figures were first filed
 * (the latest of those days). The counts stand for the period's per-share figures too, because a
 * per-share figure can equal one on another basis after rounding: AGIG's -0.01 for the third
 * quarter of 2024 is on 10.9M shares in its 10-Q, and on 31.8M in a later 10-Q and its amendment.
 */
const findAmendmentRepeats = (counts: readonly CompanyFact[]): Map<string, string> => {
  const firstFiled = new Map<string, string>();
  const basisByFiling = new Map<string, string | null>();
  for (const fact of [...counts].sort(compareFiling)) {
    const valueKey = `${fact.concept}|${toPeriodKey(fact)}|${fact.value}`;
    const first = firstFiled.get(valueKey) ?? fact.filed;
    firstFiled.set(valueKey, first);
    if (!fact.form.endsWith('/A')) continue;
    const key = toFilingPeriodKey(fact);
    const known = basisByFiling.get(key);
    if (first === fact.filed || known === null) {
      basisByFiling.set(key, null);
    } else if (known === undefined || first > known) {
      basisByFiling.set(key, first);
    }
  }
  return new Map(
    [...basisByFiling].filter((entry): entry is [string, string] => entry[1] !== null),
  );
};

/** One period of one concept as two consecutive filings state it: new-basis units per old one. */
interface Restatement {
  earlier: string;
  later: string;
  ratio: number;
}

/** An amendment's repeat of an earlier filing tells nothing of the basis on its own filing day. */
const listRestatements = (
  facts: readonly CompanyFact[],
  unit: StatementRowUnit,
  amendmentRepeats: ReadonlyMap<string, string>,
): Restatement[] => {
  const byPeriod = new Map<string, CompanyFact[]>();
  for (const fact of facts) {
    if (amendmentRepeats.has(toFilingPeriodKey(fact))) continue;
    byPeriod.set(toPeriodKey(fact), [...(byPeriod.get(toPeriodKey(fact)) ?? []), fact]);
  }
  const restatements: Restatement[] = [];
  for (const list of byPeriod.values()) {
    const ordered = [...list].sort(compareFiling);
    for (let index = 1; index < ordered.length; index += 1) {
      const earlier = ordered[index - 1];
      const later = ordered[index];
      if (earlier.filed === later.filed || earlier.value === 0 || later.value === 0) continue;
      const ratio =
        unit === 'per-share' ? earlier.value / later.value : later.value / earlier.value;
      if (ratio > 0) restatements.push({ earlier: earlier.filed, later: later.filed, ratio });
    }
  }
  return restatements;
};

const isExplainedBySplits = (restatement: Restatement, splits: readonly StockSplit[]): boolean => {
  const expected = splits
    .filter(
      (split) =>
        split.effectiveFiled > restatement.earlier && split.effectiveFiled <= restatement.later,
    )
    .reduce((product, split) => product * split.factor, 1);
  return Math.abs(Math.log(restatement.ratio / expected)) < SPLIT_TOLERANCE;
};

/**
 * `findStockSplits` dates a split by the first filing seen restating a period by its factor alone.
 * A filing before that can already be on the new basis when it restated its periods by two splits
 * at once: HEI's 5-for-4 splits of 2018 first showed together (×1.5625), so the second was dated
 * 2019-05-30, after the 10-Q of 2018-08-31 and the FY2018 10-K, and their figures were adjusted
 * once too often. Each split, the latest first, moves to the filing which the most restatements of
 * a per-share or share figure agree with, a period's ratio between two consecutive filings being
 * the product of the splits between them; a tie keeps the later filing. The filing is no earlier
 * than the split before it and inside the split's own evidence: after the last filing that states
 * a restated period on the old basis, and no later than the first that restates it. Without the
 * lower bound, later filings that repeat pre-split figures unrestated could outvote the
 * restatements and move the split before every filing, which erases it.
 */
const dateStockSplits = (
  splits: readonly StockSplit[],
  restatements: readonly Restatement[],
): StockSplit[] => {
  const dated = [...splits].sort((left, right) =>
    left.effectiveFiled.localeCompare(right.effectiveFiled),
  );
  const filingDays = [...new Set(restatements.flatMap(({ earlier, later }) => [earlier, later]))]
    .sort()
    .reverse();
  for (let index = dated.length - 1; index >= 0; index -= 1) {
    const lower = dated[index - 1]?.effectiveFiled ?? '';
    const { effectiveFiled: upper, lastPreSplitFiled } = dated[index];
    let best = { day: upper, agreed: -1 };
    const candidates = filingDays.filter(
      (filed) => filed >= lower && filed > lastPreSplitFiled && filed <= upper,
    );
    for (const day of candidates) {
      const trial = dated.map((split, at) =>
        at === index ? { ...split, effectiveFiled: day } : split,
      );
      const agreed = restatements.filter((item) => isExplainedBySplits(item, trial)).length;
      if (agreed > best.agreed) best = { day, agreed };
    }
    dated[index] = { ...dated[index], effectiveFiled: best.day };
  }
  return dated;
};

/** Four decimals for per-share amounts (TradingView's precision), whole shares for counts. */
const PER_SHARE_SCALE = 10_000;

/** A per-share or share-count fact on the basis of the latest filings. */
const adjustForSplits = (
  fact: CompanyFact,
  unit: StatementRowUnit,
  splits: readonly StockSplit[],
  amendmentRepeats: ReadonlyMap<string, string>,
): CompanyFact => {
  const basisFiled = amendmentRepeats.get(toFilingPeriodKey(fact)) ?? fact.filed;
  const factor = splits
    .filter((split) => basisFiled < split.effectiveFiled)
    .reduce((product, split) => product * split.factor, 1);
  if (factor === 1 || unit === 'currency') return fact;
  const value =
    unit === 'per-share'
      ? Math.round((fact.value / factor) * PER_SHARE_SCALE) / PER_SHARE_SCALE
      : Math.round(fact.value * factor);
  return { ...fact, value: value === 0 ? 0 : value };
};

// ---------------------------------------------------------------------------------------------
// Per-share and share figures under the restatement cutoff
// ---------------------------------------------------------------------------------------------

/** A count tagged in thousands of shares, or EPS in thousandths, is this many times off. */
const SCALE_SLIP = 1000;
/** How far, in powers of ten, a figure's own filing may put it from a slip of exactly 1000. */
const SCALE_SLIP_LOG_TOLERANCE = 0.5;
/** How close, in powers of ten, the other filing's figure must be to 1000 times the slip. */
const SCALE_COMPARATIVE_LOG_TOLERANCE = 0.05;
/** The factor recorded for a per-share figure tagged with the wrong sign. */
const SIGN_SLIP = -1;
/** Below half a cent a per-share sign is rounding. */
const PER_SHARE_ROUNDING = 0.005;

const toSlipKey = (fact: CompanyFact): string =>
  `${fact.concept}|${fact.accession}|${toPeriodKey(fact)}`;

const hasSignOf = (value: number, reference: number): boolean =>
  Math.sign(value) === Math.sign(reference) && Math.abs(value) >= PER_SHARE_ROUNDING;

/**
 * Per-share and share facts tagged 1000 times off, with the factor: a count times EPS is net
 * income in the same filing, so a figure in the wrong unit is 1000 times off its own filing's other
 * two. BALL's FY2010 10-K tagged 2009's diluted count in thousands (189,978 beside 387.9M of net
 * income and 2.04 of EPS); ACFN's FY2011 10-K tagged 2010's diluted EPS as -1,680 (beside
 * -25,088,000 and 14,910,000 shares). A per-share fact whose sign its own filing's net income
 * contradicts, and which another filing on that net income corrects, gets `SIGN_SLIP`. Read from
 * the facts as filed, before any split.
 */
const findScaleSlips = (
  rawFacts: ReadonlyMap<string, readonly CompanyFact[]>,
): Map<string, number> => {
  const figures = new Map<string, { income?: number; perShare?: number; shares?: number }>();
  const record = (concepts: readonly string[], field: 'income' | 'perShare' | 'shares'): void => {
    for (const concept of concepts) {
      for (const fact of rawFacts.get(concept) ?? []) {
        if (fact.value === 0) continue;
        const key = toFilingPeriodKey(fact);
        const entry = figures.get(key) ?? {};
        entry[field] ??= fact.value;
        figures.set(key, entry);
      }
    }
  };
  record(listRowConcepts('net-income'), 'income');
  record(
    [
      ...listRowConcepts('earnings-per-share-diluted'),
      ...listRowConcepts('earnings-per-share-basic'),
    ],
    'perShare',
  );
  record(listRowConcepts('diluted-shares-outstanding'), 'shares');
  // A sign slip is corrected by another filing on the same net income: PSA's FY2009 10-K tagged
  // 2008's diluted EPS as -0.04 beside 935.2M of net income, its FY2010 10-K as 4.18. A filing
  // with another net income restated the period, and a diluted figure may differ in sign from net
  // income by its own adjustments (DLPN's 2022 Q2: -0.01 on 178,687), so neither is a correction.
  const isSignCorrected = (
    fact: CompanyFact,
    income: number,
    list: readonly CompanyFact[],
  ): boolean =>
    list.some(
      (other) =>
        other.accession !== fact.accession &&
        toPeriodKey(other) === toPeriodKey(fact) &&
        figures.get(toFilingPeriodKey(other))?.income === income &&
        hasSignOf(other.value, income),
    );
  const slips = new Map<string, number>();
  for (const [concept, use] of CONCEPT_USES) {
    if (use.unit === 'currency' || use.measure !== 'flow') continue;
    const list = rawFacts.get(concept) ?? [];
    for (const fact of list) {
      const { income, perShare, shares } = figures.get(toFilingPeriodKey(fact)) ?? {};
      const partner = use.unit === 'per-share' ? shares : perShare;
      if (income === undefined || partner === undefined || fact.value === 0) continue;
      if (
        use.unit === 'per-share' &&
        !hasSignOf(fact.value, income) &&
        Math.abs(fact.value) >= PER_SHARE_ROUNDING &&
        Math.abs(income / partner) >= PER_SHARE_ROUNDING &&
        isSignCorrected(fact, income, list)
      ) {
        slips.set(toSlipKey(fact), SIGN_SLIP);
        continue;
      }
      const scale = Math.abs((fact.value * partner) / income);
      const slip = [SCALE_SLIP, 1 / SCALE_SLIP].find(
        (factor) => Math.abs(Math.log10(scale / factor)) < SCALE_SLIP_LOG_TOLERANCE,
      );
      if (slip !== undefined) slips.set(toSlipKey(fact), slip);
    }
  }
  return slips;
};

/**
 * A slip never wins over another filing's figure for the period on the scale the slip's own
 * filing implies, whichever is filed later: WRB's FY2024 10-K has 2023's diluted count as 409,948
 * and its FY2025 10-K as 409,948,000. A slip with no such figure beside it stays. A sign slip is
 * always dropped: its correction was found with it.
 */
const dropScaleSlips = (
  facts: readonly CompanyFact[],
  slips: ReadonlyMap<string, number>,
): CompanyFact[] => {
  const byPeriod = new Map<string, CompanyFact[]>();
  for (const fact of facts) {
    byPeriod.set(toPeriodKey(fact), [...(byPeriod.get(toPeriodKey(fact)) ?? []), fact]);
  }
  return facts.filter((fact) => {
    const slip = slips.get(toSlipKey(fact));
    if (slip === undefined) return true;
    if (slip === SIGN_SLIP) return false;
    return !(byPeriod.get(toPeriodKey(fact)) ?? []).some(
      (other) =>
        !slips.has(toSlipKey(other)) &&
        Math.abs(Math.log10(Math.abs(fact.value / other.value) / slip)) <
          SCALE_COMPARATIVE_LOG_TOLERANCE,
    );
  });
};

/**
 * The periods whose per-share figure a filing after the restatement cutoff restates by a split
 * ratio. The split ledger puts a figure on today's basis only for the splits it finds, in weighted
 * counts restated by an exact ratio in two periods. It misses a split a filer shows in one period
 * (FCX's 2-for-1 of 2011: 2008's count went from 382M to 763M, rounded to millions) or never
 * shows in a company-wide count (GOOGL's 20-for-1 of 2022). A figure the cutoff holds back then
 * stays on the old basis: GOOGL's FY2020 diluted EPS would be the FY2021 10-K's 58.61, not the
 * FY2022 10-K's 2.93 that TradingView prints. In such a period every per-share and share row reads
 * its latest filing, so EPS and the counts keep one basis.
 */
const findRebasedPeriods = (
  perShareFacts: Iterable<readonly CompanyFact[]>,
  keepInCutoff: (facts: readonly CompanyFact[]) => CompanyFact[],
): Set<string> => {
  const rebased = new Set<string>();
  for (const facts of perShareFacts) {
    const held = findLatestByPeriod(keepInCutoff(facts));
    for (const [period, latest] of findLatestByPeriod(facts)) {
      const kept = held.get(period);
      if (kept && kept !== latest && toSplitFactor(latest.value / kept.value) !== null) {
        rebased.add(period);
      }
    }
  }
  return rebased;
};

// ---------------------------------------------------------------------------------------------
// Fiscal calendar and the quarter ledger
// ---------------------------------------------------------------------------------------------

const buildCalendarFromFacts = (
  flowFacts: ReadonlyMap<string, readonly CompanyFact[]>,
): FiscalCalendar | null => {
  const annualEnds: number[] = [];
  const boundaries: number[] = [];
  let firstDay = Infinity;
  let lastDay = -Infinity;
  for (const facts of flowFacts.values()) {
    for (const fact of facts) {
      firstDay = Math.min(firstDay, fact.endDay);
      lastDay = Math.max(lastDay, fact.endDay);
      if (fact.startDay === null) continue;
      const kind = classifyDuration(fact.startDay, fact.endDay);
      if (kind === 'year' && ANNUAL_FORMS.has(fact.form)) annualEnds.push(fact.endDay);
      if ((kind === 'half-year' || kind === 'nine-months') && QUARTERLY_FORMS.has(fact.form)) {
        boundaries.push(fact.startDay - 1);
      }
    }
  }
  return buildFiscalCalendar(annualEnds, boundaries, firstDay, lastDay);
};

const toQuarterKey = (period: FiscalQuarter): string => `${period.yearEnd}:${period.quarter}`;

const recordQuarterEnd = (ledger: Ledger, period: FiscalQuarter, endDay: number): QuarterRecord => {
  const key = toQuarterKey(period);
  const record = ledger.quarters.get(key) ?? {
    ...period,
    key,
    endVotes: new Map<number, number>(),
    startVotes: new Map<number, number>(),
  };
  ledger.quarters.set(key, record);
  voteFor(record.endVotes, endDay);
  return record;
};

/** A year-to-date fact must start on the fiscal year's first day (a week's slack for 52/53). */
const startsFiscalYear = (ledger: Ledger, fact: CompanyFact, yearEnd: number): boolean => {
  const yearStart = findFiscalYearStart(ledger.calendar, yearEnd);
  return yearStart !== null && fact.startDay !== null && Math.abs(fact.startDay - yearStart) <= 7;
};

/** Files one flow fact into its fiscal year's slots; a fact that fits no slot is dropped. */
const slotFlowFact = (
  ledger: Ledger,
  slotsByYear: Map<number, FiscalYearSlots<CompanyFact>>,
  fact: CompanyFact,
): void => {
  if (fact.startDay === null) return;
  const kind = classifyDuration(fact.startDay, fact.endDay);
  if (kind === null) return;
  if (kind === 'year') {
    if (!ledger.calendar.annualReportYearEnds.has(fact.endDay)) return;
    const slots = slotsByYear.get(fact.endDay) ?? { quarters: [] };
    slots.year = pickLatestFiled(slots.year, fact);
    slotsByYear.set(fact.endDay, slots);
    recordQuarterEnd(ledger, { yearEnd: fact.endDay, quarter: 4 }, fact.endDay);
    const votes = ledger.yearStartVotes.get(fact.endDay) ?? new Map<number, number>();
    voteFor(votes, fact.startDay);
    ledger.yearStartVotes.set(fact.endDay, votes);
    return;
  }
  const period = locateFiscalQuarter(ledger.calendar, fact.endDay);
  if (period === null) return;
  const slots = slotsByYear.get(period.yearEnd) ?? { quarters: [] };
  if (kind === 'quarter') {
    const index = period.quarter - 1;
    slots.quarters[index] = pickLatestFiled(slots.quarters[index], fact);
    voteFor(recordQuarterEnd(ledger, period, fact.endDay).startVotes, fact.startDay);
  } else if (!startsFiscalYear(ledger, fact, period.yearEnd)) {
    return;
  } else if (kind === 'half-year' && period.quarter === 2) {
    slots.halfYear = pickLatestFiled(slots.halfYear, fact);
    recordQuarterEnd(ledger, period, fact.endDay);
  } else if (kind === 'nine-months' && period.quarter === 3) {
    slots.nineMonths = pickLatestFiled(slots.nineMonths, fact);
    recordQuarterEnd(ledger, period, fact.endDay);
  } else {
    return;
  }
  slotsByYear.set(period.yearEnd, slots);
};

// ---------------------------------------------------------------------------------------------
// Concept and row series
// ---------------------------------------------------------------------------------------------

const createSeries = (): Series => ({ annual: new Map(), quarterly: new Map() });

const reportCell = (fact: CompanyFact): Cell => ({
  value: fact.value,
  derivation: 'reported',
  concepts: new Set([fact.concept]),
  facts: [fact],
});

/** Two filings of one amount differ by rounding only (AAOI re-filed 1,068,000 as 1,069,000). */
const ROUNDING_TOLERANCE = 0.001;

const isRoundingDifference = (left: number, right: number): boolean =>
  Math.abs(left - right) <= ROUNDING_TOLERANCE * Math.max(Math.abs(left), Math.abs(right));

const toHistoryKey = (fact: CompanyFact): string =>
  `${fact.concept}|${fact.start ?? ''}/${fact.end}`;

/** Every filed value of each flow concept and period, not only the latest. */
interface FactHistory {
  isSameBasis: SameBasisCheck<CompanyFact>;
  /** The fact's period as known on `cutoff`: the latest filing up to that day. */
  findAsOf: (fact: CompanyFact, cutoff: string) => CompanyFact | undefined;
  /** The days the fact's period was filed, newest first. */
  listFilingDays: (fact: CompanyFact) => string[];
}

/**
 * Subtracting year-to-date amounts is valid only when they describe the company on one basis.
 * Each input is the latest filed value of its period. When one of them was restated after the
 * earliest input was filed, that earliest input predates the restatement: GE restated its 2019
 * capital expenditures in the 10-K filed 2022-02-11 (5,813M to 2,216M), while nine months were
 * last filed on 2020-10-28 (4,175M), and their difference would be a positive fourth quarter.
 * - An input first reported after the earliest one is no sign of a restatement: a 10-K reports
 *   its year after the 10-Q reported nine months.
 * - Inputs that were all restated are taken as one restatement: after the GE Capital exit each
 *   2016 10-Q restated its 2015 comparative in turn (first quarter capex 3,011M to 1,496M, six
 *   months 3,289M to 3,223M), and the restated quarters belong together.
 */
const createFactHistory = (facts: Iterable<CompanyFact>): FactHistory => {
  const filings = new Map<string, CompanyFact[]>();
  for (const fact of facts) {
    const key = toHistoryKey(fact);
    const known = filings.get(key);
    if (known) known.push(fact);
    else filings.set(key, [fact]);
  }
  const readFilings = (fact: CompanyFact): readonly CompanyFact[] =>
    filings.get(toHistoryKey(fact)) ?? [fact];
  const findAsOf = (fact: CompanyFact, cutoff: string): CompanyFact | undefined => {
    let latest: CompanyFact | undefined;
    for (const filed of readFilings(fact)) {
      if (filed.filed <= cutoff) latest = pickLatestFiled(latest, filed);
    }
    return latest;
  };
  const isRestated = (fact: CompanyFact): boolean => {
    const first = readFilings(fact).reduce((earliest, filed) =>
      compareFiling(filed, earliest) < 0 ? filed : earliest,
    );
    return !isRoundingDifference(first.value, fact.value);
  };
  const isSameBasis: SameBasisCheck<CompanyFact> = (sources) => {
    if (sources.every((source) => isRestated(source))) return true;
    const earliest = sources.reduce(
      (day, source) => (source.filed < day ? source.filed : day),
      sources[0]?.filed ?? '',
    );
    return sources.every((source) => {
      const known = findAsOf(source, earliest);
      return known === undefined || isRoundingDifference(known.value, source.value);
    });
  };
  const listFilingDays = (fact: CompanyFact): string[] =>
    [...new Set(readFilings(fact).map((filed) => filed.filed))].sort().reverse();
  return { isSameBasis, findAsOf, listFilingDays };
};

/** The year-to-date total each quarter is recovered from: none for Q1, then 6M, 9M and the year. */
const readQuarterTotal = (
  slots: FiscalYearSlots<CompanyFact>,
  index: number,
): CompanyFact | undefined => [undefined, slots.halfYear, slots.nineMonths, slots.year][index];

const restoreSlotsAsOf = (
  slots: FiscalYearSlots<CompanyFact>,
  cutoff: string,
  history: FactHistory,
): FiscalYearSlots<CompanyFact> => {
  const restore = (fact: CompanyFact | undefined): CompanyFact | undefined =>
    fact && history.findAsOf(fact, cutoff);
  return {
    year: restore(slots.year),
    halfYear: restore(slots.halfYear),
    nineMonths: restore(slots.nineMonths),
    quarters: [
      restore(slots.quarters[0]),
      restore(slots.quarters[1]),
      restore(slots.quarters[2]),
      restore(slots.quarters[3]),
    ],
  };
};

/**
 * A quarter whose latest inputs are on different bases, recovered instead from the inputs as they
 * stood on an earlier day the quarter's total was filed, newest first: GE's 2019 fourth quarter
 * from the year as filed on 2021-02-12, before its restatement. `null` when no such day has its
 * inputs on one basis.
 */
const deriveFromEarlierFiling = (
  slots: FiscalYearSlots<CompanyFact>,
  index: number,
  statement: StatementKind,
  history: FactHistory,
): QuarterAmount<CompanyFact> | null => {
  const total = readQuarterTotal(slots, index);
  if (total === undefined) return null;
  for (const cutoff of history.listFilingDays(total)) {
    const restored = restoreSlotsAsOf(slots, cutoff, history);
    const amount = deriveQuarterAmounts(restored, statement, true, history.isSameBasis)[index];
    if (amount) return amount;
  }
  return null;
};

/**
 * A flow concept's series as read by a row of `statement`: NetIncomeLoss is a fourth quarter
 * of `fy-minus-nine-months` on the income statement and of `ytd-difference` on the cash flow.
 */
const buildFlowSeries = (
  slotsByYear: ReadonlyMap<number, FiscalYearSlots<CompanyFact>>,
  use: ConceptUse,
  statement: StatementKind,
  history: FactHistory,
): Series => {
  const series = createSeries();
  const derivable = use.unit === 'currency';
  for (const [yearEnd, slots] of slotsByYear) {
    if (slots.year) series.annual.set(yearEnd, reportCell(slots.year));
    const amounts = deriveQuarterAmounts(slots, statement, derivable, history.isSameBasis);
    amounts.forEach((latest, index) => {
      const amount =
        latest ?? (derivable ? deriveFromEarlierFiling(slots, index, statement, history) : null);
      if (amount === null) return;
      const key = toQuarterKey({ yearEnd, quarter: (index + 1) as FiscalQuarter['quarter'] });
      series.quarterly.set(key, {
        value: amount.value,
        derivation: amount.derivation,
        concepts: new Set(amount.sources.map((fact) => fact.concept)),
        facts: amount.sources,
      });
    });
  }
  return series;
};

/**
 * One fiscal year's slots across a fallback chain: each slot from the first concept that has it.
 * This recovers a quarter when a filer switches concepts inside a year (AAOI's 2026 capex: Q1 as
 * `PaymentsToAcquirePropertyPlantAndEquipment`, the half year as `…OtherPropertyPlantAndEquipment`).
 */
const mergeChainSlots = (
  chain: readonly ReadonlyMap<number, FiscalYearSlots<CompanyFact>>[],
): Map<number, FiscalYearSlots<CompanyFact>> => {
  const merged = new Map<number, FiscalYearSlots<CompanyFact>>();
  for (const slotsByYear of chain) {
    for (const [yearEnd, slots] of slotsByYear) {
      const target = merged.get(yearEnd) ?? { quarters: [] };
      target.year ??= slots.year;
      target.halfYear ??= slots.halfYear;
      target.nineMonths ??= slots.nineMonths;
      for (let index = 0; index < 4; index += 1) {
        target.quarters[index] ??= slots.quarters[index];
      }
      merged.set(yearEnd, target);
    }
  }
  return merged;
};

const buildInstantSeries = (facts: readonly CompanyFact[], ledger: Ledger): Series => {
  const series = createSeries();
  for (const fact of facts) {
    if (fact.startDay !== null) continue;
    if (ledger.calendar.annualReportYearEnds.has(fact.endDay)) {
      series.annual.set(fact.endDay, reportCell(fact));
    }
    const quarterKey = ledger.quarterKeysByEnd.get(fact.endDay);
    if (quarterKey !== undefined) series.quarterly.set(quarterKey, reportCell(fact));
  }
  return series;
};

const scaleCell = (cell: Cell, factor: 1 | -1): Cell =>
  factor === 1 ? cell : { ...cell, value: cell.value === 0 ? 0 : -cell.value };

const scaleSeries = (series: Series, factor: 1 | -1): Series => ({
  annual: new Map([...series.annual].map(([key, cell]) => [key, scaleCell(cell, factor)])),
  quarterly: new Map([...series.quarterly].map(([key, cell]) => [key, scaleCell(cell, factor)])),
});

/** One formula term, already multiplied by its sign. */
interface FormulaInput {
  series: Series;
  required: boolean;
}

const combineCells = <Key>(
  inputs: readonly FormulaInput[],
  pick: (series: Series) => Map<Key, Cell>,
  key: Key,
  sameFiling: boolean,
): Cell | null => {
  // `RowFormula.sameFiling`: the accessions behind the required terms' figures.
  const requiredAccessions = new Set<string>();
  if (sameFiling) {
    for (const input of inputs) {
      if (!input.required) continue;
      pick(input.series)
        .get(key)
        ?.facts.forEach((fact) => requiredAccessions.add(fact.accession));
    }
  }
  let value = 0;
  let derivation: PeriodDerivation = 'reported';
  let found = false;
  const concepts = new Set<string>();
  const facts: CompanyFact[] = [];
  for (const input of inputs) {
    const cell = pick(input.series).get(key);
    if (!cell) {
      if (input.required) return null;
      continue;
    }
    if (
      sameFiling &&
      !input.required &&
      !cell.facts.every((fact) => requiredAccessions.has(fact.accession))
    ) {
      continue;
    }
    found = true;
    value += cell.value;
    if (DERIVATION_RANK[cell.derivation] > DERIVATION_RANK[derivation])
      derivation = cell.derivation;
    cell.concepts.forEach((concept) => concepts.add(concept));
    facts.push(...cell.facts);
  }
  return found ? { value: value === 0 ? 0 : value, derivation, concepts, facts } : null;
};

const combineSeries = (inputs: readonly FormulaInput[], sameFiling: boolean): Series => {
  const series = createSeries();
  const annualKeys = new Set(inputs.flatMap((input) => [...input.series.annual.keys()]));
  const quarterlyKeys = new Set(inputs.flatMap((input) => [...input.series.quarterly.keys()]));
  for (const key of annualKeys) {
    const cell = combineCells(inputs, (input) => input.annual, key, sameFiling);
    if (cell) series.annual.set(key, cell);
  }
  for (const key of quarterlyKeys) {
    const cell = combineCells(inputs, (input) => input.quarterly, key, sameFiling);
    if (cell) series.quarterly.set(key, cell);
  }
  return series;
};

/** Each period's largest value across the series. */
const pickLargest = (candidates: readonly Series[]): Series => {
  const largest = createSeries();
  for (const candidate of candidates) {
    candidate.annual.forEach((cell, key) => {
      if ((largest.annual.get(key)?.value ?? -Infinity) < cell.value) largest.annual.set(key, cell);
    });
    candidate.quarterly.forEach((cell, key) => {
      const known = largest.quarterly.get(key);
      if ((known?.value ?? -Infinity) < cell.value) largest.quarterly.set(key, cell);
    });
  }
  return largest;
};

/** Fills each period from the first series that has it. */
const mergeFirstAvailable = (candidates: readonly Series[]): Series => {
  const merged = createSeries();
  for (const candidate of candidates) {
    candidate.annual.forEach((cell, key) => {
      if (!merged.annual.has(key)) merged.annual.set(key, cell);
    });
    candidate.quarterly.forEach((cell, key) => {
      if (!merged.quarterly.has(key)) merged.quarterly.set(key, cell);
    });
  }
  return merged;
};

const hasAnyPeriod = (series: Series): boolean =>
  series.annual.size > 0 || series.quarterly.size > 0;

const keepRequiredPeriods = (series: Series, required: readonly Series[]): Series => ({
  annual: new Map(
    [...series.annual].filter(([key]) => required.every((other) => other.annual.has(key))),
  ),
  quarterly: new Map(
    [...series.quarterly].filter(([key]) => required.every((other) => other.quarterly.has(key))),
  ),
});

const dropExcludedPeriods = (series: Series, excluded: readonly Series[]): Series => ({
  annual: new Map(
    [...series.annual].filter(([key]) => excluded.every((other) => !other.annual.has(key))),
  ),
  quarterly: new Map(
    [...series.quarterly].filter(([key]) => excluded.every((other) => !other.quarterly.has(key))),
  ),
});

const dropEqualPeriods = (series: Series, others: readonly Series[]): Series => ({
  annual: new Map(
    [...series.annual].filter(([key, cell]) =>
      others.every((other) => other.annual.get(key)?.value !== cell.value),
    ),
  ),
  quarterly: new Map(
    [...series.quarterly].filter(([key, cell]) =>
      others.every((other) => other.quarterly.get(key)?.value !== cell.value),
    ),
  ),
});

const dropPeriodsWithFigure = (series: Series, other: Series): Series => ({
  annual: new Map([...series.annual].filter(([key]) => !other.annual.get(key)?.value)),
  quarterly: new Map([...series.quarterly].filter(([key]) => !other.quarterly.get(key)?.value)),
});

const dropZeroPeriods = (series: Series): Series => ({
  annual: new Map([...series.annual].filter(([, cell]) => cell.value !== 0)),
  quarterly: new Map([...series.quarterly].filter(([, cell]) => cell.value !== 0)),
});

interface ConceptReader {
  /** One concept's values, each quarter recovered from that concept's own facts. */
  readConcept: (concept: string, statement: StatementKind) => Series;
  /** A chain of flow concepts whose quarters may be recovered across concepts. */
  readChain: (concepts: readonly string[], statement: StatementKind) => Series;
}

interface SeriesResolver {
  resolveRow: (rowId: string) => Series;
}

/**
 * Resolves `rowById`'s rows from `reader`'s concepts. A row id it does not hold goes to
 * `fallback`: the banking rows read the industrial rows they name from the industrial resolver.
 */
const createSeriesResolver = (
  reader: ConceptReader,
  rowById: ReadonlyMap<string, StatementRowDefinition> = ROW_BY_ID,
  fallback?: SeriesResolver,
): SeriesResolver => {
  const rows = new Map<string, Series>();
  const resolving = new Set<string>();

  const resolveFormula = (formula: RowFormula, statement: StatementKind): Series => {
    if (formula.whenRowEmpty !== undefined && hasAnyPeriod(resolveRow(formula.whenRowEmpty))) {
      return createSeries();
    }
    if (formula.whenRowFilled !== undefined && !hasAnyPeriod(resolveRow(formula.whenRowFilled))) {
      return createSeries();
    }
    const combined = combineSeries(
      formula.formula.map((term): FormulaInput => {
        const { source, factor, required } = parseFormulaTerm(term);
        const series = isConceptSource(source)
          ? reader.readConcept(source, statement)
          : resolveRow(source);
        return { series: scaleSeries(series, factor), required };
      }),
      formula.sameFiling === true,
    );
    return formula.whereRowZeroOrEmpty === undefined
      ? combined
      : dropPeriodsWithFigure(combined, resolveRow(formula.whereRowZeroOrEmpty));
  };

  /**
   * The row's candidates in source order. A run of concepts is followed by the same run read as
   * one chain, which only adds quarters no single concept could recover.
   */
  const listCandidates = (row: StatementRowDefinition): Series[] => {
    const candidates: Series[] = [];
    let run: string[] = [];
    const closeRun = (): void => {
      if (run.length > 1) {
        candidates.push(scaleSeries(reader.readChain(run, row.statement), row.sign));
      }
      run = [];
    };
    for (const source of row.sources) {
      if (typeof source === 'string') {
        candidates.push(scaleSeries(reader.readConcept(source, row.statement), row.sign));
        run.push(source);
      } else if ('largest' in source) {
        closeRun();
        // A row entry is already signed: unsign it so every entry compares as an XBRL value.
        const series = source.largest.map((entry) =>
          isConceptSource(entry)
            ? reader.readConcept(entry, row.statement)
            : scaleSeries(resolveRow(entry), row.sign),
        );
        candidates.push(scaleSeries(pickLargest(series), row.sign));
      } else {
        closeRun();
        candidates.push(resolveFormula(source, row.statement));
      }
    }
    closeRun();
    return candidates;
  };

  const resolveRow = (rowId: string): Series => {
    const cached = rows.get(rowId);
    if (cached) return cached;
    const row = rowById.get(rowId);
    if (!row && fallback) return fallback.resolveRow(rowId);
    // A cycle or an unknown id is a map error (a test guards against both); answer empty.
    if (!row || resolving.has(rowId)) return createSeries();
    resolving.add(rowId);
    const candidates = listCandidates(row);
    const merged = mergeFirstAvailable(
      row.zeroIsEmpty ? candidates.map((candidate) => dropZeroPeriods(candidate)) : candidates,
    );
    const series = dropEqualPeriods(
      dropExcludedPeriods(
        keepRequiredPeriods(
          merged,
          (row.requires ?? []).map((id) => resolveRow(id)),
        ),
        (row.excludes ?? []).map((id) => resolveRow(id)),
      ),
      (row.distinctFrom ?? []).map((id) => resolveRow(id)),
    );
    resolving.delete(rowId);
    rows.set(rowId, series);
    return series;
  };

  return { resolveRow };
};

// ---------------------------------------------------------------------------------------------
// Periods and filings
// ---------------------------------------------------------------------------------------------

interface FilingSummary {
  accession: string;
  form: string;
  filed: string;
  /** The end of the period the filing reports on: its latest year (10-K) or quarter end (10-Q). */
  reportEnd: number;
}

const summarizeFilings = (
  flowFacts: ReadonlyMap<string, readonly CompanyFact[]>,
): FilingSummary[] => {
  const filings = new Map<string, FilingSummary>();
  for (const facts of flowFacts.values()) {
    for (const fact of facts) {
      if (fact.startDay === null) continue;
      const kind = classifyDuration(fact.startDay, fact.endDay);
      const counts = ANNUAL_FORMS.has(fact.form)
        ? kind === 'year' || fact.form.startsWith('10-KT')
        : kind !== null && kind !== 'year';
      if (!counts) continue;
      const known = filings.get(fact.accession);
      if (!known || known.reportEnd < fact.endDay) {
        filings.set(fact.accession, {
          accession: fact.accession,
          form: fact.form,
          filed: fact.filed,
          reportEnd: fact.endDay,
        });
      }
    }
  }
  return [...filings.values()];
};

/**
 * The filing that reports this period as its own (an amendment over the original), not a later
 * filing that repeats it as a comparative. Falls back to the latest filing whose facts it uses.
 */
const findPeriodFiling = (
  filings: readonly FilingSummary[],
  endDay: number,
  annual: boolean,
  usedFacts: readonly CompanyFact[],
): Pick<FinancialPeriod, 'form' | 'accession' | 'filed'> => {
  const forms = annual ? ANNUAL_FORMS : QUARTERLY_FORMS;
  const own = filings
    .filter((filing) => filing.reportEnd === endDay && forms.has(filing.form))
    .sort(
      (left, right) =>
        right.filed.localeCompare(left.filed) || right.accession.localeCompare(left.accession),
    )[0];
  if (own) return { form: own.form, accession: own.accession, filed: own.filed };
  const latest = usedFacts.reduce<CompanyFact | undefined>(
    (best, fact) => pickLatestFiled(best, fact),
    undefined,
  );
  return {
    form: latest?.form ?? '',
    accession: latest?.accession ?? '',
    filed: latest?.filed ?? '',
  };
};

interface AnnualSlot {
  yearEnd: number;
  period: FinancialPeriod;
}

interface QuarterSlot {
  key: string;
  quarter: FiscalQuarter;
  period: FinancialPeriod;
}

const collectCellFacts = <Key>(
  rows: readonly Series[],
  pick: (series: Series) => Map<Key, Cell>,
  key: Key,
): CompanyFact[] => rows.flatMap((series) => pick(series).get(key)?.facts ?? []);

const buildAnnualPeriods = (
  ledger: Ledger,
  visibleRows: readonly Series[],
  filings: readonly FilingSummary[],
): AnnualSlot[] => {
  const yearEnds = new Set(visibleRows.flatMap((series) => [...series.annual.keys()]));
  return [...yearEnds]
    .sort((left, right) => left - right)
    .map((yearEnd) => {
      const fiscalYear = findFiscalYearNumber(yearEnd);
      const start =
        pickWinningVote(ledger.yearStartVotes.get(yearEnd) ?? new Map()) ??
        findFiscalYearStart(ledger.calendar, yearEnd) ??
        yearEnd - 364;
      const facts = collectCellFacts(visibleRows, (series) => series.annual, yearEnd);
      return {
        yearEnd,
        period: {
          id: `FY${fiscalYear}`,
          fiscalYear,
          fiscalPeriod: 'FY',
          start: toIsoDate(start),
          end: toIsoDate(yearEnd),
          ...findPeriodFiling(filings, yearEnd, true, facts),
        },
      };
    });
};

const resolveQuarterStart = (ledger: Ledger, record: QuarterRecord, endDay: number): number => {
  const reported = pickWinningVote(record.startVotes);
  if (reported !== null) return reported;
  if (record.quarter === 1)
    return findFiscalYearStart(ledger.calendar, record.yearEnd) ?? endDay - 90;
  const previous = ledger.quarters.get(
    toQuarterKey({
      yearEnd: record.yearEnd,
      quarter: (record.quarter - 1) as FiscalQuarter['quarter'],
    }),
  );
  const previousEnd = previous ? pickWinningVote(previous.endVotes) : null;
  return previousEnd !== null ? previousEnd + 1 : endDay - 90;
};

const buildQuarterlyPeriods = (
  ledger: Ledger,
  visibleFlowRows: readonly Series[],
  visibleRows: readonly Series[],
  filings: readonly FilingSummary[],
): QuarterSlot[] => {
  const keys = new Set(visibleFlowRows.flatMap((series) => [...series.quarterly.keys()]));
  return [...keys]
    .map((key) => ledger.quarters.get(key))
    .filter((record): record is QuarterRecord => record !== undefined)
    .map((record) => {
      const endDay = pickWinningVote(record.endVotes) ?? record.yearEnd;
      const fiscalYear = findFiscalYearNumber(record.yearEnd);
      const facts = collectCellFacts(visibleRows, (series) => series.quarterly, record.key);
      const fiscalPeriod = `Q${record.quarter}` as FiscalPeriodKind;
      return {
        key: record.key,
        quarter: { yearEnd: record.yearEnd, quarter: record.quarter },
        period: {
          id: `${fiscalYear}-${fiscalPeriod}`,
          fiscalYear,
          fiscalPeriod,
          start: toIsoDate(resolveQuarterStart(ledger, record, endDay)),
          end: toIsoDate(endDay),
          ...findPeriodFiling(filings, endDay, record.quarter === 4, facts),
        },
      };
    })
    .sort((left, right) => left.period.end.localeCompare(right.period.end));
};

// ---------------------------------------------------------------------------------------------
// Rows
// ---------------------------------------------------------------------------------------------

/** Concepts a row can read, in the order its sources name them (formulas expanded). */
const listRowConcepts = (rowId: string, visited = new Set<string>()): string[] => {
  const row = BANK_ROW_BY_ID.get(rowId) ?? ROW_BY_ID.get(rowId);
  if (!row || visited.has(rowId)) return [];
  visited.add(rowId);
  return row.sources.flatMap((source) => {
    if (typeof source === 'string') return [source];
    if ('largest' in source) {
      return source.largest.flatMap((entry) =>
        isConceptSource(entry) ? [entry] : listRowConcepts(entry, visited),
      );
    }
    return source.formula.flatMap((term) => {
      const reference = parseFormulaTerm(term).source;
      return isConceptSource(reference) ? [reference] : listRowConcepts(reference, visited);
    });
  });
};

/** Flow rows sum the last four quarters when they are consecutive; balance rows take the latest. */
const computeTrailing = (
  row: StatementRowDefinition,
  quarterly: readonly (number | null)[],
  annual: readonly (number | null)[],
  quarterlySlots: readonly QuarterSlot[],
  calendar: FiscalCalendar,
): number | null => {
  if (row.unit !== 'currency') return null;
  if (row.statement === 'balance') {
    return quarterly.length > 0 ? (quarterly.at(-1) ?? null) : (annual.at(-1) ?? null);
  }
  if (quarterlySlots.length < 4) return null;
  const lastFour = quarterlySlots.slice(-4);
  const ordinals = lastFour.map((slot) => findQuarterOrdinal(calendar, slot.quarter));
  if (ordinals.some((ordinal, index) => index > 0 && ordinal !== ordinals[index - 1] + 1)) {
    return null;
  }
  const values = quarterly.slice(-4);
  if (values.some((value) => value === null)) return null;
  const total = (values as number[]).reduce((sum, value) => sum + value, 0);
  return total === 0 ? 0 : total;
};

const buildStatementRow = (
  row: StatementRowDefinition,
  series: Series,
  annualSlots: readonly AnnualSlot[],
  quarterlySlots: readonly QuarterSlot[],
  calendar: FiscalCalendar,
): StatementRow => {
  const annual = annualSlots.map((slot) => series.annual.get(slot.yearEnd)?.value ?? null);
  const quarterlyCells = quarterlySlots.map((slot) =>
    row.annualOnly ? null : (series.quarterly.get(slot.key) ?? null),
  );
  const quarterly = quarterlyCells.map((cell) => cell?.value ?? null);
  const used = new Set<string>();
  const quarterlyUsed = row.annualOnly ? [] : series.quarterly.values();
  for (const cell of [...series.annual.values(), ...quarterlyUsed]) {
    cell.concepts.forEach((concept) => used.add(concept));
  }
  return {
    id: row.id,
    label: row.label,
    parentId: row.parentId,
    unit: row.unit,
    annual,
    quarterly,
    quarterlyDerivation: quarterlyCells.map((cell) => cell?.derivation ?? null),
    trailing:
      row.annualOnly || row.noTrailing
        ? null
        : computeTrailing(row, quarterly, annual, quarterlySlots, calendar),
    concepts: [...new Set(listRowConcepts(row.id))].filter((concept) => used.has(concept)),
  };
};

/** `dei:EntityCommonStockSharesOutstanding`: per cover date, the latest filing's classes summed. */
const readSharesOutstanding = (
  facts: Record<string, unknown>,
  splits: readonly StockSplit[],
): SecStatementsDocument['sharesOutstanding'] => {
  const byFiling = new Map<
    string,
    { end: string; filed: string; accession: string; value: number }
  >();
  const covers = readConceptFacts(facts, SHARES_OUTSTANDING_CONCEPT, 'shares');
  const amendmentRepeats = findAmendmentRepeats(covers);
  for (const fact of covers.map((cover) =>
    adjustForSplits(cover, 'shares', splits, amendmentRepeats),
  )) {
    const key = `${fact.accession}/${fact.end}`;
    const entry = byFiling.get(key) ?? { ...fact, value: 0 };
    entry.value += fact.value;
    byFiling.set(key, entry);
  }
  const byDate = new Map<
    string,
    { end: string; filed: string; accession: string; value: number }
  >();
  for (const entry of byFiling.values()) {
    const known = byDate.get(entry.end);
    const newer =
      !known ||
      entry.filed.localeCompare(known.filed) > 0 ||
      (entry.filed === known.filed && entry.accession.localeCompare(known.accession) > 0);
    if (newer) byDate.set(entry.end, entry);
  }
  return [...byDate.values()]
    .sort((left, right) => left.end.localeCompare(right.end))
    .map(({ end, value }) => ({ end, value }));
};

/**
 * `supplementaryRows`, read after the statements and on their own: their facts never vote on the
 * currency, the calendar, the quarter ends or the splits, so the statements are the same without
 * them. Per-share and share facts take the splits the statement rows found. A dividend is never
 * derived (as for EPS), so a quarter is reported or null, and Q4 is null unless a 10-K tags its
 * three months. A balance-sheet count lands on the agreed quarter ends, and the FY instant is Q4.
 */
const buildSupplementaryRows = (
  facts: Record<string, unknown>,
  instanceFacts: Record<string, readonly CompanyFact[]>,
  currency: string,
  splits: readonly StockSplit[],
  amendmentRepeats: ReadonlyMap<string, string>,
  ledger: Ledger,
  annualSlots: readonly AnnualSlot[],
  quarterlySlots: readonly QuarterSlot[],
  multiClassIssuer: boolean,
): NonNullable<SecStatementsDocument['supplementaryRows']> => {
  const readConcept = (concept: string, row: StatementRowDefinition): Series => {
    // One class's count or dividend is not the company's (see `isClassSpecific`).
    if (multiClassIssuer) return createSeries();
    const read =
      instanceFacts[concept] ??
      readConceptFacts(facts, concept, resolveUnitKey(row.unit, currency));
    // A count row's instants have their own repeats; a per-share row reads the weighted counts'.
    const repeats = row.unit === 'shares' ? findAmendmentRepeats(read) : amendmentRepeats;
    const list = keepLatestFiled(
      read.map((fact) => adjustForSplits(fact, row.unit, splits, repeats)),
    );
    if (row.statement === 'balance') return buildInstantSeries(list, ledger);
    // A scratch ledger on the same calendar takes the quarter-end votes these facts would cast.
    const scratch: Ledger = {
      calendar: ledger.calendar,
      quarters: new Map(),
      quarterKeysByEnd: new Map(),
      yearStartVotes: new Map(),
    };
    const slotsByYear = new Map<number, FiscalYearSlots<CompanyFact>>();
    list.forEach((fact) => slotFlowFact(scratch, slotsByYear, fact));
    const use: ConceptUse = { unit: row.unit, measure: 'flow' };
    return buildFlowSeries(slotsByYear, use, row.statement, createFactHistory(list));
  };
  // The supplementary formulas read concepts only (a test guards this).
  const readSource = (source: RowSource, row: StatementRowDefinition): Series => {
    if (typeof source === 'string') return scaleSeries(readConcept(source, row), row.sign);
    if ('largest' in source) {
      const series = source.largest.map((concept) => readConcept(concept, row));
      return scaleSeries(pickLargest(series), row.sign);
    }
    return combineSeries(
      source.formula.map((term): FormulaInput => {
        const { source: concept, factor, required } = parseFormulaTerm(term);
        return { series: scaleSeries(readConcept(concept, row), factor), required };
      }),
      source.sameFiling === true,
    );
  };

  const rows: NonNullable<SecStatementsDocument['supplementaryRows']> = {};
  for (const row of SUPPLEMENTARY_ROW_DEFINITIONS) {
    const series = mergeFirstAvailable(row.sources.map((source) => readSource(source, row)));
    const used = new Set<string>();
    for (const cell of [...series.annual.values(), ...series.quarterly.values()]) {
      cell.concepts.forEach((concept) => used.add(concept));
    }
    // Most filers have no listed-class count: the row is written only where an instance gave one.
    if (row.id === 'listed-class-shares-outstanding' && !used.has(LISTED_CLASS_SHARES_SOURCE)) {
      continue;
    }
    rows[row.id] = {
      ...buildStatementRow(row, series, annualSlots, quarterlySlots, ledger.calendar),
      // `buildStatementRow` lists concepts through the statement map, which has no such row.
      concepts: [...new Set(row.sources.flatMap(listSourceConcepts))].filter((concept) =>
        used.has(concept),
      ),
    };
  }
  return rows;
};

// ---------------------------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------------------------

/**
 * Files every flow fact into the ledger (instants need its quarter ends, so this runs first) and
 * answers concept reads, memoized per reading statement.
 */
const createConceptReader = (
  allFacts: ReadonlyMap<string, readonly CompanyFact[]>,
  ledger: Ledger,
): ConceptReader => {
  const flowSlots = new Map<string, Map<number, FiscalYearSlots<CompanyFact>>>();
  const filedFlowFacts: CompanyFact[] = [];
  for (const [concept, list] of allFacts) {
    if (CONCEPT_USES.get(concept)?.measure !== 'flow') continue;
    const slotsByYear = new Map<number, FiscalYearSlots<CompanyFact>>();
    keepLatestFiled(list).forEach((fact) => slotFlowFact(ledger, slotsByYear, fact));
    flowSlots.set(concept, slotsByYear);
    filedFlowFacts.push(...list);
  }
  const history = createFactHistory(filedFlowFacts);
  // Balance-sheet instants belong to a quarter only on its agreed end day.
  for (const record of ledger.quarters.values()) {
    const endDay = pickWinningVote(record.endVotes);
    if (endDay !== null) ledger.quarterKeysByEnd.set(endDay, record.key);
  }
  const cache = new Map<string, Series>();
  const readCached = (key: string, build: () => Series): Series => {
    const known = cache.get(key);
    if (known) return known;
    const series = build();
    cache.set(key, series);
    return series;
  };
  return {
    readConcept: (concept, statement) =>
      readCached(`${statement}|${concept}`, () => {
        const use = CONCEPT_USES.get(concept);
        const slots = flowSlots.get(concept);
        if (!use) return createSeries();
        if (slots) return buildFlowSeries(slots, use, statement, history);
        return buildInstantSeries(keepLatestFiled(allFacts.get(concept) ?? []), ledger);
      }),
    readChain: (concepts, statement) =>
      readCached(`${statement}|${concepts.join(',')}`, () => {
        const use = CONCEPT_USES.get(concepts[0]);
        const chain = concepts.flatMap((concept) => flowSlots.get(concept) ?? []);
        if (!use || chain.length !== concepts.length) return createSeries();
        return buildFlowSeries(mergeChainSlots(chain), use, statement, history);
      }),
  };
};

/**
 * The banking rows' own concepts (`BANK_CONCEPT_USES`), read on the statements' calendar without
 * voting in it, as the supplementary rows are: flow facts take the restatement cutoff and slot
 * into a scratch ledger, instants land on the quarter ends the statement rows agreed.
 */
const createBankConceptReader = (
  facts: Record<string, unknown>,
  currency: string,
  ledger: Ledger,
  keepInCutoff: (facts: readonly CompanyFact[]) => CompanyFact[],
): ConceptReader => {
  const scratch: Ledger = {
    calendar: ledger.calendar,
    quarters: new Map(),
    quarterKeysByEnd: new Map(),
    yearStartVotes: new Map(),
  };
  const flowSlots = new Map<string, Map<number, FiscalYearSlots<CompanyFact>>>();
  const instants = new Map<string, CompanyFact[]>();
  const filedFlowFacts: CompanyFact[] = [];
  for (const [concept, use] of BANK_CONCEPT_USES) {
    const read = readConceptFacts(facts, concept, resolveUnitKey(use.unit, currency));
    if (use.measure === 'instant') {
      instants.set(concept, keepLatestFiled(read));
      continue;
    }
    const list = keepInCutoff(dropInconsistentQuarterNotes(read));
    const slotsByYear = new Map<number, FiscalYearSlots<CompanyFact>>();
    keepLatestFiled(list).forEach((fact) => slotFlowFact(scratch, slotsByYear, fact));
    flowSlots.set(concept, slotsByYear);
    filedFlowFacts.push(...list);
  }
  const history = createFactHistory(filedFlowFacts);
  const cache = new Map<string, Series>();
  const readCached = (key: string, build: () => Series): Series => {
    const known = cache.get(key);
    if (known) return known;
    const series = build();
    cache.set(key, series);
    return series;
  };
  return {
    readConcept: (concept, statement) =>
      readCached(`${statement}|${concept}`, () => {
        const use = BANK_CONCEPT_USES.get(concept);
        const slots = flowSlots.get(concept);
        if (!use) return createSeries();
        if (slots) return buildFlowSeries(slots, use, statement, history);
        return buildInstantSeries(instants.get(concept) ?? [], ledger);
      }),
    readChain: (concepts, statement) =>
      readCached(`${statement}|${concepts.join(',')}`, () => {
        const use = BANK_CONCEPT_USES.get(concepts[0]);
        const chain = concepts.flatMap((concept) => flowSlots.get(concept) ?? []);
        if (!use || chain.length !== concepts.length) return createSeries();
        return buildFlowSeries(mergeChainSlots(chain), use, statement, history);
      }),
  };
};

const readFactsRoot = (companyFacts: unknown): Record<string, unknown> | null => {
  if (!isRecord(companyFacts) || !isRecord(companyFacts.facts)) return null;
  return isRecord(companyFacts.facts['us-gaap']) ? companyFacts.facts : null;
};

/** Every raw fact list of a facts root, per namespace, concept and unit. */
const listUnitFacts = (facts: Record<string, unknown>): [string, string, string, unknown[]][] =>
  Object.entries(facts).flatMap(([namespace, concepts]) =>
    isRecord(concepts)
      ? Object.entries(concepts).flatMap(([name, node]) => {
          const units = isRecord(node) ? node.units : undefined;
          return isRecord(units)
            ? Object.entries(units).flatMap(
                ([unit, list]): [string, string, string, unknown[]][] =>
                  Array.isArray(list) ? [[namespace, name, unit, list]] : [],
              )
            : [];
        })
      : [],
  );

/** When a filer first filed a 10-K or 10-Q, or `null` if it never has. */
const findFirstPeriodicFiling = (facts: Record<string, unknown>): string | null => {
  let first: string | null = null;
  for (const [, , , list] of listUnitFacts(facts)) {
    for (const raw of list) {
      if (!isRecord(raw) || typeof raw.form !== 'string' || !isPeriodicForm(raw.form)) continue;
      if (isIsoDate(raw.filed) && (first === null || raw.filed < first)) first = raw.filed;
    }
  }
  return first;
};

/**
 * A successor filer's facts with its predecessor's, read as one filer's: every successor fact, and
 * the predecessor's facts filed before the successor's first 10-K or 10-Q. Where both carry a
 * period, the latest filed wins as for any filer, so the successor's comparatives replace the
 * predecessor's figures. XOM: Exxon Mobil Corp's years and its 10-Q for 2026-03-31, then
 * ExxonMobil Holdings' 10-Q for 2026-06-30, whose half-year cash flows less the first quarter's
 * give the second quarter.
 */
const spliceFactsRoots = (
  successor: Record<string, unknown>,
  predecessor: Record<string, unknown>,
): Record<string, unknown> => {
  const successorSince = findFirstPeriodicFiling(successor);
  const spliced: Record<string, Record<string, { units: Record<string, unknown[]> }>> = {};
  const add = (facts: Record<string, unknown>, keep: (raw: unknown) => boolean): void => {
    for (const [namespace, name, unit, list] of listUnitFacts(facts)) {
      const concepts = (spliced[namespace] ??= {});
      const units = (concepts[name] ??= { units: {} }).units;
      units[unit] = (units[unit] ?? []).concat(list.filter(keep));
    }
  };
  add(successor, () => true);
  add(
    predecessor,
    (raw) =>
      successorSince === null ||
      (isRecord(raw) && isIsoDate(raw.filed) && raw.filed < successorSince),
  );
  return spliced;
};

/** One instance's counts as 10-Q facts of `concept`, filed with their 10-Q. */
const toInstanceFacts = (
  read: SecInstanceShareCounts,
  counts: SecInstanceShareCounts['counts'],
  concept: string,
): CompanyFact[] =>
  isIsoDate(read.filed)
    ? counts
        .filter((count) => isIsoDate(count.end) && Number.isFinite(count.value))
        .map(
          (count): CompanyFact => ({
            concept,
            start: null,
            startDay: null,
            end: count.end,
            endDay: toDayNumber(count.end),
            value: count.value,
            accession: read.accession,
            form: '10-Q',
            filed: read.filed,
          }),
        )
    : [];

/**
 * The instance counts as facts of their sources: the company's (`EQUITY_STATEMENT_SHARES_SOURCE`)
 * and the listed class's (`LISTED_CLASS_SHARES_SOURCE`). The company's only where the cover gives
 * a company-wide count or the instance names the listed class. A cover that counts each class
 * without naming the listed one gives none: TradingView counts the listed class alone there.
 */
const readInstanceShareFacts = (
  reads: readonly SecInstanceShareCounts[],
  coverShares: SecStatementsDocument['sharesOutstanding'],
): Record<string, CompanyFact[]> => ({
  [EQUITY_STATEMENT_SHARES_SOURCE]: reads.flatMap((read) =>
    coverShares.length > 0 || read.listedClassCounts !== undefined
      ? toInstanceFacts(read, read.counts, EQUITY_STATEMENT_SHARES_SOURCE)
      : [],
  ),
  [LISTED_CLASS_SHARES_SOURCE]: reads.flatMap((read) =>
    toInstanceFacts(read, read.listedClassCounts ?? [], LISTED_CLASS_SHARES_SOURCE),
  ),
});

/** The reads in a fixed order, so the document hash does not depend on the order they came in. */
const sortInstanceShareCounts = (
  reads: readonly SecInstanceShareCounts[],
): SecInstanceShareCounts[] =>
  [...reads]
    .sort((left, right) => left.accession.localeCompare(right.accession))
    .map((read) => ({
      accession: read.accession,
      filed: read.filed,
      counts: [...read.counts].sort((left, right) => left.end.localeCompare(right.end)),
      ...(read.listedClassCounts === undefined
        ? {}
        : {
            listedClassCounts: [...read.listedClassCounts].sort((left, right) =>
              left.end.localeCompare(right.end),
            ),
          }),
    }));

const formatCik = (cik: string): string => cik.replace(/\D/g, '').padStart(10, '0');

/**
 * The statements document for one filer, or `null` when it has no 10-K/10-Q us-gaap statement
 * facts: 20-F filers report in `ifrs-full`, funds file no 10-K, and neither yields a period.
 */
export const normalizeCompanyFacts = (
  companyFacts: unknown,
  options: NormalizeOptions,
): SecStatementsDocument | null => {
  const ownFacts = readFactsRoot(companyFacts);
  const predecessorFacts = readFactsRoot(options.predecessorCompanyFacts);
  const facts =
    ownFacts !== null && predecessorFacts !== null
      ? spliceFactsRoots(ownFacts, predecessorFacts)
      : (ownFacts ?? predecessorFacts);
  if (facts === null) return null;
  const instanceShareCounts = options.instanceShareCounts ?? [];
  const currency = detectCurrency(facts);
  const rawFacts = new Map<string, CompanyFact[]>();
  for (const [concept, use] of CONCEPT_USES) {
    rawFacts.set(concept, readConceptFacts(facts, concept, resolveUnitKey(use.unit, currency)));
  }
  const shareCounts = [...rawFacts].filter(
    ([concept]) => CONCEPT_USES.get(concept)?.unit === 'shares',
  );
  const amendmentRepeats = findAmendmentRepeats(shareCounts.flatMap(([, list]) => list));
  const splits = dateStockSplits(
    findStockSplits(shareCounts.flatMap(([, list]) => collectSplitEvidence(list))),
    [...rawFacts].flatMap(([concept, list]) => {
      const use = CONCEPT_USES.get(concept);
      return use && use.unit !== 'currency' && use.measure === 'flow'
        ? listRestatements(list, use.unit, amendmentRepeats)
        : [];
    }),
  );
  const allFacts = new Map(
    [...rawFacts].map(([concept, list]) => {
      const use = CONCEPT_USES.get(concept);
      if (use?.unit === 'currency' && use.measure === 'flow') {
        return [concept, dropInconsistentQuarterNotes(list)];
      }
      return [
        concept,
        list.map((fact) =>
          adjustForSplits(fact, use?.unit ?? 'currency', splits, amendmentRepeats),
        ),
      ];
    }),
  );
  const flowFacts = new Map(
    [...allFacts].filter(([concept]) => CONCEPT_USES.get(concept)?.measure === 'flow'),
  );
  const calendar = buildCalendarFromFacts(flowFacts);
  if (calendar === null) return null;
  const filings = summarizeFilings(flowFacts);
  const keepInCutoff = (facts: readonly CompanyFact[]): CompanyFact[] =>
    keepUntilNextYearReport(facts, filings, calendar);
  // Per-share and share rows read no scale slip, and the latest filing where it is a split away.
  const slips = findScaleSlips(rawFacts);
  const shareBasisFacts = new Map(
    [...flowFacts]
      .filter(([concept]) => CONCEPT_USES.get(concept)?.unit !== 'currency')
      .map(([concept, list]) => [concept, dropScaleSlips(list, slips)]),
  );
  const rebased = findRebasedPeriods(
    [...shareBasisFacts]
      .filter(([concept]) => CONCEPT_USES.get(concept)?.unit === 'per-share')
      .map(([, list]) => list),
    keepInCutoff,
  );
  // The calendar, the splits and each period's filing read every filing; the rows read capped facts.
  const readFacts = new Map(
    [...allFacts].map(([concept, list]) => {
      const shareBasis = shareBasisFacts.get(concept);
      if (shareBasis) {
        return [concept, keepUntilNextYearReport(shareBasis, filings, calendar, rebased)];
      }
      return [concept, flowFacts.has(concept) ? keepInCutoff(list) : list];
    }),
  );

  const ledger: Ledger = {
    calendar,
    quarters: new Map(),
    quarterKeysByEnd: new Map(),
    yearStartVotes: new Map(),
  };
  const resolver = createSeriesResolver(createConceptReader(readFacts, ledger));
  const isClassSpecific = (row: StatementRowDefinition): boolean =>
    options.multiClassIssuer === true && row.unit !== 'currency';
  const visible = STATEMENT_ROW_DEFINITIONS.filter((row) => !row.hidden).map((row) => ({
    row,
    series: isClassSpecific(row) ? createSeries() : resolver.resolveRow(row.id),
  }));
  const visibleSeries = visible.map(({ series }) => series);
  const flowSeries = visible
    .filter(({ row }) => row.statement !== 'balance')
    .map(({ series }) => series);

  const annualSlots = buildAnnualPeriods(ledger, visibleSeries, filings);
  const quarterlySlots = buildQuarterlyPeriods(ledger, flowSeries, visibleSeries, filings);
  if (annualSlots.length === 0 && quarterlySlots.length === 0) return null;

  const statements: SecStatementsDocument['statements'] = {
    income: [],
    balance: [],
    'cash-flow': [],
  };
  for (const { row, series } of visible) {
    statements[row.statement].push(
      buildStatementRow(row, series, annualSlots, quarterlySlots, calendar),
    );
  }
  // TradingView's banking template, on the same periods. Its per-share and share rows read the
  // industrial ones, so a multi-class issuer's stay empty too.
  const bankResolver = createSeriesResolver(
    createBankConceptReader(facts, currency, ledger, keepInCutoff),
    BANK_ROW_BY_ID,
    resolver,
  );
  const bankRows = BANK_ROW_DEFINITIONS.map((row) => ({
    row,
    built: buildStatementRow(
      row,
      isClassSpecific(row) ? createSeries() : bankResolver.resolveRow(row.id),
      annualSlots,
      quarterlySlots,
      calendar,
    ),
  }));
  const isBank = BANK_TEMPLATE_ANCHOR_ROW_IDS.every((id) =>
    bankRows.some(
      ({ built }) =>
        built.id === id && [...built.annual, ...built.quarterly].some((value) => value !== null),
    ),
  );
  const bankStatements: SecStatementsDocument['statements'] = {
    income: [],
    balance: [],
    'cash-flow': [],
  };
  for (const { row, built } of bankRows) bankStatements[row.statement].push(built);
  // The cover lists each class's own count; their sum means nothing when a share of one class
  // is worth 1,500 of another.
  const coverShares = options.multiClassIssuer ? [] : readSharesOutstanding(facts, splits);
  const entityName =
    options.entityName ??
    (isRecord(companyFacts) && typeof companyFacts.entityName === 'string'
      ? companyFacts.entityName
      : '');

  return {
    schemaVersion: FINANCIALS_SCHEMA_VERSION,
    contentRevision: SEC_STATEMENTS_CONTENT_REVISION,
    source: 'sec-statements',
    cik: formatCik(options.cik),
    entityName,
    currency,
    periods: {
      annual: annualSlots.map((slot) => slot.period),
      quarterly: quarterlySlots.map((slot) => slot.period),
    },
    statements,
    sharesOutstanding: coverShares,
    supplementaryRows: buildSupplementaryRows(
      facts,
      readInstanceShareFacts(instanceShareCounts, coverShares),
      currency,
      splits,
      amendmentRepeats,
      ledger,
      annualSlots,
      quarterlySlots,
      options.multiClassIssuer === true,
    ),
    ...(instanceShareCounts.length > 0
      ? { instanceShareCounts: sortInstanceShareCounts(instanceShareCounts) }
      : {}),
    ...(isBank ? { bankStatements } : {}),
  };
};
