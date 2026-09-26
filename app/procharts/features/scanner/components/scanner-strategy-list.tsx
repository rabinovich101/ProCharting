import { Check } from 'lucide-react';

import styles from '../scanner.module.css';
import { STRATEGY_GROUP_TITLE } from '../lib/scanner-config';
import { scannerStrategyMatchesSearch } from '../lib/scanner-strategies';

interface ScannerStrategyListProps {
  /** Null while the Community library is loading. */
  strategies: ReadonlyArray<{ id: string; title: string }> | null;
  libraryFailed: boolean;
  search: string;
  /** Strategies that already have an applied chip, which carry the check. */
  appliedIds: readonly string[];
  /**
   * True when this list is the whole panel (the Strategies control). Inside the Add filter catalog
   * a search that matches no strategy hides the group like any other; alone, the panel says so.
   */
  standalone: boolean;
  onSelect: (strategyId: string) => void;
}

/** The `Strategies · Stocks` group: one row per Community script that draws a buy or sell marker. */
export function ScannerStrategyList({
  strategies,
  libraryFailed,
  search,
  appliedIds,
  standalone,
  onSelect,
}: ScannerStrategyListProps) {
  const rows =
    strategies?.filter((strategy) => scannerStrategyMatchesSearch(strategy.title, search)) ?? [];
  if (!standalone && search.trim() && rows.length === 0) return null;

  const status = libraryFailed
    ? 'Community strategies are unavailable. Reload the page to try again.'
    : strategies === null
      ? 'Loading Community strategies…'
      : strategies.length === 0
        ? 'No Community script draws a buy or sell marker yet.'
        : rows.length === 0
          ? 'No strategies match your search.'
          : null;

  return (
    <section>
      <h2>
        {STRATEGY_GROUP_TITLE}
        {strategies !== null && <span>{rows.length}</span>}
      </h2>
      {status ? (
        <p className={styles.strategyStatus} role="status">
          {status}
        </p>
      ) : (
        rows.map((strategy) => (
          <button type="button" key={strategy.id} onClick={() => onSelect(strategy.id)}>
            <span>{strategy.title}</span>
            {appliedIds.includes(strategy.id) && <Check size={15} />}
          </button>
        ))
      )}
    </section>
  );
}
