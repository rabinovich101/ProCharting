'use client';

import { CopyCheck } from 'lucide-react';
import { useState } from 'react';

import type { ScannerFieldFilter } from '@/lib/scanner';
import { SECTOR_OPTIONS } from '../lib/scanner-config';
import styles from '../scanner.module.css';

type SectorOption = (typeof SECTOR_OPTIONS)[number];

/**
 * The rows a saved chip ticks. A chip from the old one-tap list names its one sector in `value`,
 * so both shapes are read, ignoring case like the scan does.
 */
const selectedSectorOptions = (filter?: ScannerFieldFilter): SectorOption[] => {
  const names =
    filter?.values ?? (filter?.operator === 'is' && filter.value ? [filter.value] : []);
  const wanted = new Set(names.map((name) => name.trim().toLocaleLowerCase()));
  return SECTOR_OPTIONS.filter((sector) => wanted.has(sector.toLocaleLowerCase()));
};

/**
 * Whether the checklist can show this chip as it stands: a new one, a list, or the one-tap list's
 * single `is`. An older free-text `is not` / `contains` chip, or a sector name the list does not
 * offer, opens in the manual editor instead -- ticking would replace a condition no box shows.
 */
export const isSectorChecklistFilter = (filter?: ScannerFieldFilter): boolean =>
  filter === undefined ||
  filter.values !== undefined ||
  (filter.operator === 'is' && selectedSectorOptions(filter).length === 1);

/** One sector is named, in the one-tap list's wording; two or more are counted, never "All". */
export function sectorFilterSummary(filter: ScannerFieldFilter): string {
  const sectors = filter.values ?? [];
  return sectors.length === 1 ? `Sector is ${sectors[0]}` : `Sector · ${sectors.length} sectors`;
}

/**
 * The candlestick checklist without its interval row or glyphs (DESIGN.md
 * `scanner-sector-checklist`), so it draws with that list's classes. Every tick applies at once,
 * so the ticks are read from the live chip rather than kept here: a screen loaded while the list
 * is open shows its own sectors, not the ones the list opened with.
 */
export function ScannerSectorEditor({
  filter,
  onChange,
}: {
  filter?: ScannerFieldFilter;
  onChange: (filter: ScannerFieldFilter) => void;
}) {
  const sectors = selectedSectorOptions(filter);
  const [search, setSearch] = useState('');
  const needle = search.trim().toLocaleLowerCase();
  const visibleSectors = SECTOR_OPTIONS.filter((sector) =>
    sector.toLocaleLowerCase().includes(needle),
  );
  const hasAllSectors = sectors.length === SECTOR_OPTIONS.length;

  const changeSelection = (nextSectors: SectorOption[]) =>
    onChange({ field: 'sector', operator: 'is', value: '', values: nextSectors });

  return (
    <>
      <label className={`${styles.candlestickSearch} ${styles.sectorSearch}`}>
        <input
          type="search"
          placeholder="Search"
          aria-label="Search sectors"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          autoFocus
        />
      </label>
      <div className={styles.candlestickList} aria-label="Sectors">
        {visibleSectors.map((sector) => {
          const isSelected = sectors.includes(sector);
          return (
            <label
              key={sector}
              className={`${styles.candlestickRow} ${isSelected ? styles.candlestickSelected : ''}`}
            >
              <input
                type="checkbox"
                checked={isSelected}
                onChange={() =>
                  changeSelection(
                    isSelected
                      ? sectors.filter((entry) => entry !== sector)
                      : SECTOR_OPTIONS.filter(
                          (entry) => entry === sector || sectors.includes(entry),
                        ),
                  )
                }
              />
              <span>{sector}</span>
            </label>
          );
        })}
        {visibleSectors.length === 0 && <p className={styles.candlestickEmpty}>No sectors found</p>}
      </div>
      <div className={styles.candlestickFooter}>
        <button
          type="button"
          onClick={() => changeSelection(hasAllSectors ? [] : [...SECTOR_OPTIONS])}
        >
          <CopyCheck size={16} aria-hidden="true" />
          {hasAllSectors ? 'Clear all' : 'Select all'}
        </button>
      </div>
    </>
  );
}
