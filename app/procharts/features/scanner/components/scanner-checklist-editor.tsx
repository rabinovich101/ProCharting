'use client';

import { CopyCheck } from 'lucide-react';
import { useState } from 'react';

import type { ScannerFieldFilter } from '@/lib/scanner';
import { FILTER_LABELS, type ChecklistFilterSpec } from '../lib/scanner-config';
import styles from '../scanner.module.css';

/**
 * The rows a saved chip ticks. A chip from the one-tap list or the manual editor names its one
 * value in `value`, so both shapes are read, ignoring case like the scan does.
 */
const selectedChecklistOptions = (
  spec: ChecklistFilterSpec,
  filter?: ScannerFieldFilter,
): string[] => {
  const names =
    filter?.values ?? (filter?.operator === 'is' && filter.value ? [filter.value] : []);
  const wanted = new Set(names.map((name) => name.trim().toLocaleLowerCase()));
  return spec.options.filter((option) => wanted.has(option.toLocaleLowerCase()));
};

/**
 * Whether the checklist can show this chip as it stands: a new one, a list, or a single `is` on a
 * listed name. An older free-text `is not` / `contains` chip, or a name the list does not offer,
 * opens in the manual editor instead -- ticking would replace a condition no box shows.
 */
export const isChecklistFilter = (
  spec: ChecklistFilterSpec,
  filter?: ScannerFieldFilter,
): boolean =>
  filter === undefined ||
  filter.values !== undefined ||
  (filter.operator === 'is' && selectedChecklistOptions(spec, filter).length === 1);

/** One value is named, in the one-tap list's wording; two or more are counted, never "All". */
export function checklistFilterSummary(
  spec: ChecklistFilterSpec,
  filter: ScannerFieldFilter,
): string {
  const values = filter.values ?? [];
  const label = FILTER_LABELS[filter.field];
  return values.length === 1
    ? `${label} is ${values[0]}`
    : `${label} · ${values.length} ${spec.plural}`;
}

/**
 * The candlestick checklist without its interval row or glyphs (DESIGN.md
 * `scanner-sector-checklist`), so it draws with that list's classes. Every tick applies at once,
 * so the ticks are read from the live chip rather than kept here: a screen loaded while the list
 * is open shows its own values, not the ones the list opened with.
 */
export function ScannerChecklistEditor({
  field,
  spec,
  filter,
  onChange,
}: {
  field: ScannerFieldFilter['field'];
  spec: ChecklistFilterSpec;
  filter?: ScannerFieldFilter;
  onChange: (filter: ScannerFieldFilter) => void;
}) {
  const selected = selectedChecklistOptions(spec, filter);
  const [search, setSearch] = useState('');
  const needle = search.trim().toLocaleLowerCase();
  const visibleOptions = spec.options.filter((option) =>
    option.toLocaleLowerCase().includes(needle),
  );
  const hasAllOptions = selected.length === spec.options.length;
  const listLabel = `${spec.plural.charAt(0).toLocaleUpperCase()}${spec.plural.slice(1)}`;

  const changeSelection = (nextValues: string[]) =>
    onChange({ field, operator: 'is', value: '', values: nextValues });

  return (
    <>
      <label className={`${styles.candlestickSearch} ${styles.sectorSearch}`}>
        <input
          type="search"
          placeholder="Search"
          aria-label={`Search ${spec.plural}`}
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          autoFocus
        />
      </label>
      <div className={styles.candlestickList} aria-label={listLabel}>
        {visibleOptions.map((option) => {
          const isSelected = selected.includes(option);
          return (
            <label
              key={option}
              className={`${styles.candlestickRow} ${isSelected ? styles.candlestickSelected : ''}`}
            >
              <input
                type="checkbox"
                checked={isSelected}
                onChange={() =>
                  changeSelection(
                    isSelected
                      ? selected.filter((entry) => entry !== option)
                      : spec.options.filter(
                          (entry) => entry === option || selected.includes(entry),
                        ),
                  )
                }
              />
              <span>{option}</span>
            </label>
          );
        })}
        {visibleOptions.length === 0 && (
          <p className={styles.candlestickEmpty}>No {spec.plural} found</p>
        )}
      </div>
      <div className={styles.candlestickFooter}>
        <button
          type="button"
          onClick={() => changeSelection(hasAllOptions ? [] : [...spec.options])}
        >
          <CopyCheck size={16} aria-hidden="true" />
          {hasAllOptions ? 'Clear all' : 'Select all'}
        </button>
      </div>
    </>
  );
}
