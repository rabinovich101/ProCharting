'use client';

import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import {
  screenBacktesterUniverse,
  searchBacktesterUniverse,
  type UniverseSecurity,
} from './api';
import {
  formatMarketCap,
  MARKET_CAP_BANDS,
  UNIVERSE_INDEX_FILTERS,
  type MarketCapBandId,
  type UniverseIndexId,
} from '@/lib/universeFilters';
import styles from './backtester.module.css';

interface UniverseSelectorDialogProps {
  open: boolean;
  selected: readonly UniverseSecurity[];
  universeTotal: number;
  onApply: (symbols: UniverseSecurity[]) => void;
  onCancel: () => void;
}

const SEARCH_LIMIT = 50;
const MAX_SELECTED_SYMBOLS = 500;
const RESULT_PAGE_SIZE = 100;

const getErrorMessage = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

const indexLabel = (id: UniverseIndexId) =>
  UNIVERSE_INDEX_FILTERS.find((entry) => entry.id === id)?.label ?? id;

const capLabel = (id: MarketCapBandId) =>
  MARKET_CAP_BANDS.find((entry) => entry.id === id)?.label ?? id;

export function UniverseSelectorDialog({
  open,
  selected,
  universeTotal,
  onApply,
  onCancel,
}: UniverseSelectorDialogProps) {
  const titleId = useId();
  const descriptionId = useId();
  const searchId = useId();
  const resultsId = useId();
  const statusId = useId();
  const indexGroupId = useId();
  const capGroupId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const onCancelRef = useRef(onCancel);
  const [query, setQuery] = useState('');
  const [indexFilter, setIndexFilter] = useState<UniverseIndexId | null>(null);
  const [capFilter, setCapFilter] = useState<MarketCapBandId | null>(null);
  const [draft, setDraft] = useState<UniverseSecurity[]>([]);
  const [results, setResults] = useState<UniverseSecurity[]>([]);
  const [visibleCount, setVisibleCount] = useState(RESULT_PAGE_SIZE);
  const [bulkNotice, setBulkNotice] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [showSelected, setShowSelected] = useState(false);

  const screening = indexFilter !== null || capFilter !== null;

  useEffect(() => {
    onCancelRef.current = onCancel;
  }, [onCancel]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (open) {
      setQuery('');
      setIndexFilter(null);
      setCapFilter(null);
      setDraft([...selected]);
      setResults([]);
      setVisibleCount(RESULT_PAGE_SIZE);
      setBulkNotice('');
      setLoading(false);
      setError('');
      setShowSelected(false);
      previousFocusRef.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
      if (!dialog.open) dialog.showModal();
      window.requestAnimationFrame(() => searchRef.current?.focus());
      return;
    }

    if (dialog.open) dialog.close();
    const previousFocus = previousFocusRef.current;
    previousFocusRef.current = null;
    if (previousFocus?.isConnected) window.requestAnimationFrame(() => previousFocus.focus());
  }, [open, selected]);

  useEffect(() => {
    if (!open || showSelected) {
      setLoading(false);
      return;
    }
    const normalizedQuery = query.trim();

    const controller = new AbortController();
    setLoading(true);
    setError('');
    const timeout = window.setTimeout(
      () => {
        const request = screening
          ? screenBacktesterUniverse(
              { cap: capFilter, index: indexFilter, query: normalizedQuery },
              controller.signal,
            )
          : searchBacktesterUniverse(normalizedQuery, SEARCH_LIMIT, controller.signal);
        void request
          .then((response) => setResults(response.items))
          .catch((searchError: unknown) => {
            if (searchError instanceof DOMException && searchError.name === 'AbortError') return;
            setResults([]);
            setError(getErrorMessage(searchError));
          })
          .finally(() => {
            if (!controller.signal.aborted) setLoading(false);
          });
      },
      normalizedQuery ? 250 : 0,
    );

    return () => {
      window.clearTimeout(timeout);
      controller.abort();
    };
  }, [capFilter, indexFilter, open, query, screening, showSelected]);

  useEffect(() => {
    setVisibleCount(RESULT_PAGE_SIZE);
    setBulkNotice('');
  }, [capFilter, indexFilter, query, showSelected]);

  // A filter change swaps the whole result set. Typing keeps the old rows while
  // the query debounces, but leaving one index's rows under another's label
  // would misreport what "Add all" is about to do.
  useEffect(() => {
    setResults([]);
  }, [capFilter, indexFilter]);

  useEffect(() => {
    if (!open) return;
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      onCancelRef.current();
    };
    document.addEventListener('keydown', handleEscape, true);
    return () => document.removeEventListener('keydown', handleEscape, true);
  }, [open]);

  const selectedSet = useMemo(() => new Set(draft.map((stock) => stock.symbol)), [draft]);
  const visibleStocks = showSelected ? draft : results.slice(0, visibleCount);
  const hiddenCount = showSelected ? 0 : Math.max(0, results.length - visibleCount);

  const toggleStock = (stock: UniverseSecurity) => {
    setDraft((current) => {
      if (current.some((item) => item.symbol === stock.symbol)) {
        return current.filter((item) => item.symbol !== stock.symbol);
      }
      if (current.length >= MAX_SELECTED_SYMBOLS) return current;
      return [...current, stock];
    });
  };

  // Results arrive sorted by market cap descending, so a truncated bulk add is
  // the largest N of the match set rather than an arbitrary slice.
  const addAllResults = () => {
    const known = new Set(draft.map((item) => item.symbol));
    const merged = [...draft];
    let added = 0;
    for (const stock of results) {
      if (merged.length >= MAX_SELECTED_SYMBOLS) break;
      if (known.has(stock.symbol)) continue;
      known.add(stock.symbol);
      merged.push(stock);
      added += 1;
    }
    setDraft(merged);
    setBulkNotice(
      added < results.length
        ? `Added ${added.toLocaleString('en-US')} of ${results.length.toLocaleString('en-US')} matches, largest by market cap. The selection is capped at ${MAX_SELECTED_SYMBOLS}; narrow with a market cap filter.`
        : `Added ${added.toLocaleString('en-US')} ${added === 1 ? 'symbol' : 'symbols'}.`,
    );
  };

  const containTabFocus = (event: ReactKeyboardEvent<HTMLDialogElement>) => {
    if (event.key !== 'Tab') return;
    const dialog = dialogRef.current;
    if (!dialog) return;
    const focusable = Array.from(
      dialog.querySelectorAll<HTMLElement>(
        'button:not([disabled]), input:not([disabled]), [href], [tabindex]:not([tabindex="-1"])',
      ),
    ).filter((element) => element.getClientRects().length > 0);
    const first = focusable[0];
    const last = focusable.at(-1);
    if (!first || !last) return;
    const activeElement = document.activeElement;
    if (event.shiftKey && (activeElement === first || !dialog.contains(activeElement))) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && (activeElement === last || !dialog.contains(activeElement))) {
      event.preventDefault();
      first.focus();
    }
  };

  const selectionAtLimit = draft.length >= MAX_SELECTED_SYMBOLS;
  const hasQuery = Boolean(query.trim());
  const scopeLabel = [
    indexFilter ? indexLabel(indexFilter) : '',
    capFilter ? `${capLabel(capFilter)} cap` : '',
  ]
    .filter(Boolean)
    .join(' · ');
  const searchStatus = loading
    ? screening
      ? `Screening ${scopeLabel}.`
      : hasQuery
        ? 'Searching the US-listed universe.'
        : 'Loading US-listed symbols.'
    : error
      ? `Search failed. ${error}`
      : showSelected
        ? `${draft.length} selected ${draft.length === 1 ? 'symbol' : 'symbols'}${
            selectionAtLimit ? '. Selection limit reached.' : '.'
          }`
        : bulkNotice
          ? bulkNotice
          : screening
            ? `${results.length.toLocaleString('en-US')} ${results.length === 1 ? 'match' : 'matches'} in ${scopeLabel}${
                hiddenCount > 0
                  ? `. Showing the first ${visibleCount.toLocaleString('en-US')}.`
                  : '.'
              }`
            : !hasQuery
              ? `Showing the first ${results.length.toLocaleString('en-US')} of ${universeTotal.toLocaleString('en-US')} symbols. Search by ticker to filter.`
              : results.length === SEARCH_LIMIT
                ? `Showing the first ${SEARCH_LIMIT} matches. Refine the search for more.`
                : `${results.length} ${results.length === 1 ? 'match' : 'matches'}.`;

  return (
    <dialog
      aria-describedby={descriptionId}
      aria-labelledby={titleId}
      className={styles.selectorDialog}
      onCancel={(event) => {
        event.preventDefault();
        onCancel();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) onCancel();
      }}
      onKeyDown={containTabFocus}
      ref={dialogRef}
    >
      <div className={styles.selectorSurface}>
        <header className={styles.selectorHeader}>
          <div>
            <h2 id={titleId}>Choose US-listed symbols</h2>
            <p id={descriptionId}>
              Browse, search, or screen the current universe and build a focused comparison set of
              up to 500 symbols.
            </p>
          </div>
          <button aria-label="Close symbol selector" onClick={onCancel} type="button">
            ×
          </button>
        </header>

        <div className={styles.selectorToolbar}>
          <label htmlFor={searchId}>Search universe</label>
          <input
            aria-controls={resultsId}
            aria-describedby={statusId}
            autoComplete="off"
            disabled={showSelected}
            id={searchId}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={screening ? 'Ticker or company' : 'Ticker symbol'}
            ref={searchRef}
            type="search"
            value={query}
          />
          <button
            aria-pressed={showSelected}
            className={styles.showSelectedButton}
            onClick={() => setShowSelected((current) => !current)}
            type="button"
          >
            Show selected ({draft.length})
          </button>
          <button disabled={draft.length === 0} onClick={() => setDraft([])} type="button">
            Clear
          </button>
        </div>

        <div className={styles.selectorFilters}>
          <div className={styles.filterGroup}>
            <span id={indexGroupId}>Index</span>
            <div aria-labelledby={indexGroupId} className={styles.filterChips} role="group">
              {UNIVERSE_INDEX_FILTERS.map((entry) => (
                <button
                  aria-pressed={indexFilter === entry.id}
                  className={styles.filterChip}
                  disabled={showSelected}
                  key={entry.id}
                  onClick={() =>
                    setIndexFilter((current) => (current === entry.id ? null : entry.id))
                  }
                  type="button"
                >
                  {entry.label}
                </button>
              ))}
            </div>
          </div>
          <div className={styles.filterGroup}>
            <span id={capGroupId}>Market cap</span>
            <div aria-labelledby={capGroupId} className={styles.filterChips} role="group">
              {MARKET_CAP_BANDS.map((entry) => (
                <button
                  aria-pressed={capFilter === entry.id}
                  className={styles.filterChip}
                  disabled={showSelected}
                  key={entry.id}
                  onClick={() => setCapFilter((current) => (current === entry.id ? null : entry.id))}
                  type="button"
                >
                  {entry.label}
                </button>
              ))}
            </div>
          </div>
        </div>

        <div className={styles.selectorStatusRow}>
          <p aria-live="polite" className={styles.selectorStatus} id={statusId} role="status">
            {searchStatus}
          </p>
          {!showSelected && results.length > 0 ? (
            <button
              className={styles.addAllButton}
              disabled={selectionAtLimit}
              onClick={addAllResults}
              type="button"
            >
              Add all {results.length.toLocaleString('en-US')}
            </button>
          ) : null}
        </div>

        <div
          aria-busy={loading}
          aria-label="US-listed symbol search results"
          className={styles.selectorResults}
          id={resultsId}
          role="group"
        >
          {visibleStocks.map((stock) => (
            <label className={styles.symbolChoice} key={stock.symbol}>
              <input
                checked={selectedSet.has(stock.symbol)}
                disabled={selectionAtLimit && !selectedSet.has(stock.symbol)}
                onChange={() => toggleStock(stock)}
                type="checkbox"
              />
              <span className={styles.symbolCode}>{stock.symbol}</span>
              <span className={styles.symbolName}>{stock.name}</span>
              <span className={styles.symbolExchange}>
                {stock.exchange}
                {stock.type ? ` · ${stock.type}` : ''}
              </span>
              {stock.marketCap ? (
                <span className={styles.symbolCap}>{formatMarketCap(stock.marketCap)}</span>
              ) : null}
            </label>
          ))}

          {hiddenCount > 0 ? (
            <button
              className={styles.showMoreButton}
              onClick={() => setVisibleCount((current) => current + RESULT_PAGE_SIZE)}
              type="button"
            >
              Show {Math.min(hiddenCount, RESULT_PAGE_SIZE).toLocaleString('en-US')} more ·{' '}
              {hiddenCount.toLocaleString('en-US')} remaining
            </button>
          ) : null}

          {!loading && !error && visibleStocks.length === 0 ? (
            <div className={styles.selectorEmpty}>
              <strong>
                {showSelected
                  ? 'No symbols selected'
                  : hasQuery || screening
                    ? 'No matches'
                    : 'No symbols loaded'}
              </strong>
              <span>
                {showSelected
                  ? 'Return to search and add at least one symbol.'
                  : screening
                    ? 'No symbols match this index and market cap combination.'
                    : hasQuery
                      ? 'No US-listed symbols match this search.'
                      : 'Close and reopen the selector. If the list stays empty, check the market-data service.'}
              </span>
            </div>
          ) : null}
        </div>

        <p className={styles.universeDisclosure}>
          Present-day listings and index membership are used. Results do not reconstruct which
          symbols belonged to an index during the backtest window.
        </p>

        <footer className={styles.selectorActions}>
          <span>{draft.length.toLocaleString('en-US')} selected</span>
          <button onClick={onCancel} type="button">
            Cancel
          </button>
          <button
            className={styles.primaryButton}
            disabled={draft.length === 0}
            onClick={() => onApply(draft)}
            type="button"
          >
            Apply {draft.length.toLocaleString('en-US')}
          </button>
        </footer>
      </div>
    </dialog>
  );
}
