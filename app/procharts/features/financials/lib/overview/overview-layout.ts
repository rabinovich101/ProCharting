/**
 * How the Overview tab lays out its model, shared by the web view and the native app: what each
 * section draws, a card's Annual | Quarterly modes, the key-fact slots and the section links.
 * Pure.
 */
import type {
  DividendsSectionModel,
  FinancialsPeriodMode,
  FinancialsTabId,
  KeyFact,
  OverviewCard,
  OverviewModel,
  PeriodModels,
} from '../../types.ts';
import type { FinancialsReady } from '../../../../types/financials.ts';
import { buildSectionUnavailableMessage, type OverviewSectionId } from './overview-copy.ts';

/** How a section renders: its loading shape, one line in place of its cards, or its cards. */
export type OverviewSectionView =
  | { kind: 'loading' }
  | { kind: 'line'; message: string }
  | { kind: 'cards' };

/**
 * A section is loading while any of its cards is, and one line when every card says the same
 * thing (DESIGN § States).
 */
export const resolveSectionView = (
  section: OverviewSectionId,
  cards: readonly OverviewCard<unknown>[],
): OverviewSectionView => {
  if (cards.some((card) => card.status === 'loading')) return { kind: 'loading' };
  const message = buildSectionUnavailableMessage(section, cards);
  return message === null ? { kind: 'cards' } : { kind: 'line', message };
};

/**
 * The Dividends section's cards: a payer's summary and history, or the one card (loading,
 * unavailable, or the non-payer's quiet card), for the section's loading and one-line rules.
 */
export const listDividendCards = (
  card: OverviewCard<DividendsSectionModel>,
): OverviewCard<unknown>[] =>
  card.status === 'ready' && card.model.kind === 'payer'
    ? [card.model.summary, card.model.history]
    : [card];

/** The line an unavailable card shows under its head, or `null` while it renders. */
export const readCardMessage = (card: OverviewCard<unknown>): string | null =>
  card.status === 'unavailable' ? card.message : null;

/** The card toggle's modes, Annual first. */
export const CARD_PERIOD_OPTIONS: ReadonlyArray<{ value: FinancialsPeriodMode; label: string }> = [
  { value: 'annual', label: 'Annual' },
  { value: 'quarterly', label: 'Quarterly' },
];

/** The modes a card has a model for, Annual first. */
export const listCardPeriods = (models: PeriodModels<unknown> | null): FinancialsPeriodMode[] =>
  models === null
    ? []
    : CARD_PERIOD_OPTIONS.flatMap(({ value }) => (models[value] !== null ? [value] : []));

/** The selected mode while the card has it, else its first mode (a quarterly-only card). */
export const resolveCardPeriod = (
  selected: FinancialsPeriodMode,
  availablePeriods: readonly FinancialsPeriodMode[],
): FinancialsPeriodMode =>
  availablePeriods.includes(selected) ? selected : (availablePeriods[0] ?? selected);

export type ProfileFactId = 'founded' | 'ceo' | 'website';

/** One slot of the facts grid: a TradingView scan fact, or a profile fact of the quote document. */
export type KeyFactSlot =
  | { kind: 'fact'; fact: KeyFact }
  | { kind: 'profile'; id: ProfileFactId; label: string };

/** The profile facts at their places in TradingView's grid: slots 5, 7 and 8. */
const PROFILE_FACTS: ReadonlyArray<{ id: ProfileFactId; label: string; index: number }> = [
  { id: 'founded', label: 'Founded', index: 4 },
  { id: 'ceo', label: 'CEO', index: 6 },
  { id: 'website', label: 'Website', index: 7 },
];

/**
 * TradingView's order: Market capitalization, Dividend yield (indicated), Price to earnings Ratio
 * (TTM), Basic EPS (TTM), Founded, Employees (FY), CEO, Website.
 */
export const listKeyFactSlots = (facts: readonly KeyFact[]): KeyFactSlot[] => {
  const slots: KeyFactSlot[] = facts.map((fact) => ({ kind: 'fact', fact }));
  for (const { id, label, index } of PROFILE_FACTS) {
    slots.splice(Math.min(index, slots.length), 0, { kind: 'profile', id, label });
  }
  return slots;
};

/** The built tab each section title opens, `null` for a plain title. */
export interface OverviewSectionLinks {
  statistics: FinancialsTabId | null;
  statements: FinancialsTabId | null;
  segments: FinancialsTabId | null;
  earnings: FinancialsTabId | null;
  dividends: FinancialsTabId | null;
}

/** A chevron opens a built tab, and goes when that tab is empty too. */
export const listOverviewSectionLinks = (
  response: FinancialsReady,
  model: OverviewModel,
): OverviewSectionLinks => {
  const hasStatistics = !(
    model.valuationRatios.status === 'unavailable' &&
    model.valuationRatios.reason === 'no-statements'
  );
  return {
    statistics: hasStatistics ? 'statistics' : null,
    statements: response.statementSource === null ? null : 'statements',
    segments:
      model.segmentsBySource.status === 'ready' || model.segmentsByCountry.status === 'ready'
        ? 'segments'
        : null,
    // The Earnings and Dividends tabs need TradingView's document, as these two sections do.
    earnings: model.earningsRevenue.status === 'ready' ? 'earnings' : null,
    dividends: model.dividends.status === 'ready' ? 'dividends' : null,
  };
};
