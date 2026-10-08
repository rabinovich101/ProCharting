'use client';

import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ChangeEvent,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import { compactScannerNumber, parseScannerNumber } from '@/lib/scanner';
import {
  formatMarketCap,
  isMarketCapRangeOperator,
  MARKET_CAP_CONDITIONS,
  MARKET_CAP_VALUE_HINT,
  MARKET_CAP_VALUE_PLACEHOLDER,
  marketCapValueError,
  UNIVERSE_INDEX_FILTERS,
  type MarketCapFilter,
  type MarketCapOperator,
  type UniverseIndexId,
} from '@/lib/universeFilters';
import {
  screenBacktesterUniverse,
  searchBacktesterUniverse,
  type UniverseSecurity,
} from '../api';
import { BACKTESTER_CSV_MAX_BYTES, parseBacktesterCsvSymbols } from '../csvSymbols';
import styles from '../backtester.module.css';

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
/** The scope line while an unreadable market cap holds the screen. */
const CAP_HELD_STATUS = 'Market cap not applied. Nothing is screened until it is a number.';

interface CsvImportReceipt {
  dataRows: number;
  duplicateRows: number;
  fileName: string;
  invalidRows: number;
  overflowRows: number;
  selectedCount: number;
}

const getErrorMessage = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

const indexLabel = (id: UniverseIndexId) =>
  UNIVERSE_INDEX_FILTERS.find((entry) => entry.id === id)?.label ?? id;

const conditionLabel = (id: MarketCapOperator) =>
  MARKET_CAP_CONDITIONS.find((entry) => entry.id === id)?.label ?? id;

/** The typed condition, or null while a bound it needs is empty or unreadable. */
const readCapFilter = (
  operator: MarketCapOperator,
  value: number | null,
  valueTo: number | null,
): MarketCapFilter | null => {
  if (value === null) return null;
  if (!isMarketCapRangeOperator(operator)) return { operator, value };
  if (valueTo === null) return null;
  return {
    operator,
    value: Math.min(value, valueTo),
    valueTo: Math.max(value, valueTo),
  };
};

const capSummary = (cap: MarketCapFilter) =>
  cap.operator === 'between'
    ? `cap ${formatMarketCap(cap.value)}–${formatMarketCap(cap.valueTo ?? cap.value)}`
    : `cap ${conditionLabel(cap.operator).toLocaleLowerCase()} ${formatMarketCap(cap.value)}`;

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
  const csvImportTitleId = useId();
  const csvImportHintId = useId();
  const indexGroupId = useId();
  const capGroupId = useId();
  const capErrorId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const csvFileInputRef = useRef<HTMLInputElement>(null);
  const csvImportAttemptRef = useRef(0);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const onCancelRef = useRef(onCancel);
  const [query, setQuery] = useState('');
  const [indexFilter, setIndexFilter] = useState<UniverseIndexId | null>(null);
  const [capOperator, setCapOperator] = useState<MarketCapOperator>('gte');
  const [capValue, setCapValue] = useState('');
  const [capValueTo, setCapValueTo] = useState('');
  const [draft, setDraft] = useState<UniverseSecurity[]>([]);
  const [results, setResults] = useState<UniverseSecurity[]>([]);
  const [visibleCount, setVisibleCount] = useState(RESULT_PAGE_SIZE);
  const [bulkNotice, setBulkNotice] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [showSelected, setShowSelected] = useState(false);
  const [csvImportPending, setCsvImportPending] = useState(false);
  const [csvImportError, setCsvImportError] = useState('');
  const [csvImportReceipt, setCsvImportReceipt] = useState<CsvImportReceipt | null>(null);

  const capError = marketCapValueError(capOperator, capValue, capValueTo);
  const capInvalid = capError !== null;
  const capNumber = parseScannerNumber(capValue);
  const capNumberTo = parseScannerNumber(capValueTo);
  // Keyed on the numbers, not the text, so compacting 1000000000 to 1B on blur does not refetch.
  const capFilter = useMemo(
    () => readCapFilter(capOperator, capNumber, capNumberTo),
    [capOperator, capNumber, capNumberTo],
  );
  const capTyped = Boolean(capValue.trim() || capValueTo.trim());
  const screening = indexFilter !== null || capFilter !== null;
  // Show selected lists the draft, which no cap applies to.
  const holdingCap = capInvalid && !showSelected;

  useEffect(() => {
    onCancelRef.current = onCancel;
  }, [onCancel]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    csvImportAttemptRef.current += 1;

    if (open) {
      setQuery('');
      setIndexFilter(null);
      setCapOperator('gte');
      setCapValue('');
      setCapValueTo('');
      setDraft([...selected]);
      setResults([]);
      setVisibleCount(RESULT_PAGE_SIZE);
      setBulkNotice('');
      setLoading(false);
      setError('');
      setShowSelected(false);
      setCsvImportPending(false);
      setCsvImportError('');
      setCsvImportReceipt(null);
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
    // An unreadable cap holds the screen. Dropping it would list, and offer to add, a universe
    // nobody asked for.
    if (!open || showSelected || capInvalid) {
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
      // Anything typed debounces; picking a chip or a condition fires at once.
      normalizedQuery || capTyped ? 250 : 0,
    );

    return () => {
      window.clearTimeout(timeout);
      controller.abort();
    };
  }, [capFilter, capInvalid, capTyped, indexFilter, open, query, screening, showSelected]);

  useEffect(() => {
    setVisibleCount(RESULT_PAGE_SIZE);
    setBulkNotice('');
  }, [capFilter, capInvalid, indexFilter, query, showSelected]);

  // A filter change swaps the whole result set. Typing keeps the old rows while
  // the query debounces, but leaving one index's rows under another's label
  // would misreport what "Add all" is about to do. An unreadable cap empties it.
  useEffect(() => {
    setResults([]);
  }, [capFilter, capInvalid, indexFilter]);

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

  const clearCsvImportFeedback = () => {
    setCsvImportError('');
    setCsvImportReceipt(null);
  };

  const toggleStock = (stock: UniverseSecurity) => {
    clearCsvImportFeedback();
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
    clearCsvImportFeedback();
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

  const importCsv = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = '';
    if (!file) return;

    const attempt = ++csvImportAttemptRef.current;
    setCsvImportError('');
    setCsvImportReceipt(null);

    if (file.size > BACKTESTER_CSV_MAX_BYTES) {
      setCsvImportPending(false);
      setCsvImportError(
        `Choose a CSV file that is ${BACKTESTER_CSV_MAX_BYTES / (1024 * 1024)} MiB or smaller.`,
      );
      return;
    }

    setCsvImportPending(true);

    try {
      const csv = await file.text();
      if (attempt !== csvImportAttemptRef.current) return;
      const parsed = parseBacktesterCsvSymbols(csv, MAX_SELECTED_SYMBOLS);

      const knownStocks = new Map(
        [...results, ...draft].map((stock) => [stock.symbol, stock] as const),
      );
      const importedStocks = parsed.symbols.map((entry): UniverseSecurity => {
        const known = knownStocks.get(entry.symbol);
        return {
          symbol: entry.symbol,
          name: entry.name || known?.name || entry.symbol,
          exchange: entry.exchange || known?.exchange || 'CSV import',
          ...(known?.type ? { type: known.type } : {}),
          ...(known?.marketCap ? { marketCap: known.marketCap } : {}),
        };
      });

      setDraft(importedStocks);
      setQuery('');
      setBulkNotice('');
      setError('');
      setShowSelected(true);
      setCsvImportReceipt({
        dataRows: parsed.dataRows,
        duplicateRows: parsed.duplicateRows,
        fileName: file.name,
        invalidRows: parsed.invalidRows,
        overflowRows: parsed.overflowRows,
        selectedCount: importedStocks.length,
      });
    } catch (importError) {
      if (attempt !== csvImportAttemptRef.current) return;
      setCsvImportError(getErrorMessage(importError));
    } finally {
      if (attempt === csvImportAttemptRef.current) {
        setCsvImportPending(false);
      }
    }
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
    indexFilter ? indexLabel(indexFilter) : 'the US market',
    capFilter ? capSummary(capFilter) : '',
  ]
    .filter(Boolean)
    .join(' · ');
  const listStatus = loading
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
  const searchStatus = holdingCap ? CAP_HELD_STATUS : listStatus;
  const csvImportSkippedSummary = csvImportReceipt
    ? [
        csvImportReceipt.duplicateRows > 0
          ? `${csvImportReceipt.duplicateRows.toLocaleString('en-US')} duplicate ${csvImportReceipt.duplicateRows === 1 ? 'row' : 'rows'} skipped`
          : '',
        csvImportReceipt.invalidRows > 0
          ? `${csvImportReceipt.invalidRows.toLocaleString('en-US')} invalid ${csvImportReceipt.invalidRows === 1 ? 'row' : 'rows'} skipped`
          : '',
        csvImportReceipt.overflowRows > 0
          ? `${csvImportReceipt.overflowRows.toLocaleString('en-US')} over the 500-symbol limit skipped`
          : '',
      ]
        .filter(Boolean)
        .join(' · ')
    : '';
  const csvImportSummary = csvImportReceipt
    ? [
        `${csvImportReceipt.selectedCount.toLocaleString('en-US')} selected from ${csvImportReceipt.dataRows.toLocaleString('en-US')} data ${csvImportReceipt.dataRows === 1 ? 'row' : 'rows'}`,
        csvImportSkippedSummary,
      ]
        .filter(Boolean)
        .join(' · ')
    : '';
  const csvImportLiveMessage = csvImportPending
    ? 'Reading CSV file…'
    : csvImportReceipt
      ? `${csvImportReceipt.fileName} imported.${csvImportSkippedSummary ? ` ${csvImportSkippedSummary}.` : ''}`
      : '';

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
          <button
            disabled={draft.length === 0}
            onClick={() => {
              clearCsvImportFeedback();
              setDraft([]);
            }}
            type="button"
          >
            Clear
          </button>
        </div>

        <section className={styles.csvImportRow} aria-labelledby={csvImportTitleId}>
          <div className={styles.csvImportCopy}>
            <strong id={csvImportTitleId}>Import scanner CSV</strong>
            <span id={csvImportHintId}>
              Replace the current selection from a Symbol or Ticker column. Up to 500 stocks;
              maximum file size 50 MiB.
            </span>
          </div>
          <input
            accept=".csv,text/csv"
            aria-describedby={csvImportHintId}
            aria-label="Stock symbol CSV file"
            className={styles.csvFileInput}
            onChange={(event) => void importCsv(event)}
            ref={csvFileInputRef}
            tabIndex={-1}
            type="file"
          />
          <button
            aria-describedby={csvImportHintId}
            aria-disabled={csvImportPending}
            aria-busy={csvImportPending}
            className={styles.csvImportButton}
            onClick={() => {
              if (!csvImportPending) csvFileInputRef.current?.click();
            }}
            type="button"
          >
            {csvImportPending ? 'Reading CSV…' : 'Choose CSV file'}
          </button>
          <span
            aria-atomic="true"
            aria-live="polite"
            className={styles.csvImportLive}
          >
            {csvImportLiveMessage}
          </span>
          {csvImportPending ? (
            <p aria-hidden="true" className={styles.csvImportReceipt}>
              <span>Reading CSV file…</span>
            </p>
          ) : csvImportReceipt ? (
            <p aria-hidden="true" className={styles.csvImportReceipt}>
              <strong title={csvImportReceipt.fileName}>{csvImportReceipt.fileName}</strong>
              <span>{csvImportSummary}</span>
            </p>
          ) : csvImportError ? (
            <p className={styles.csvImportError} role="alert">
              {csvImportError}
            </p>
          ) : null}
        </section>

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
            <div aria-labelledby={capGroupId} className={styles.capFields} role="group">
              <label className={styles.editorField}>
                <span>Condition</span>
                <select
                  disabled={showSelected}
                  onChange={(event) => setCapOperator(event.target.value as MarketCapOperator)}
                  value={capOperator}
                >
                  {MARKET_CAP_CONDITIONS.map((entry) => (
                    <option key={entry.id} value={entry.id}>
                      {entry.label}
                    </option>
                  ))}
                </select>
              </label>
              <label
                className={styles.editorField}
                data-invalid={capError?.bound === 'value' || undefined}
              >
                <span>{isMarketCapRangeOperator(capOperator) ? 'From' : 'Value'}</span>
                <input
                  aria-describedby={capError?.bound === 'value' ? capErrorId : undefined}
                  aria-invalid={capError?.bound === 'value' || undefined}
                  autoComplete="off"
                  disabled={showSelected}
                  inputMode="decimal"
                  // 1000000000 reads 1B once the field is left; the rewrite is exact or skipped.
                  onBlur={() => setCapValue((current) => compactScannerNumber(current))}
                  onChange={(event) => setCapValue(event.target.value)}
                  placeholder={MARKET_CAP_VALUE_PLACEHOLDER}
                  type="text"
                  value={capValue}
                />
              </label>
              {isMarketCapRangeOperator(capOperator) ? (
                <label
                  className={styles.editorField}
                  data-invalid={capError?.bound === 'valueTo' || undefined}
                >
                  <span>To</span>
                  <input
                    aria-describedby={capError?.bound === 'valueTo' ? capErrorId : undefined}
                    aria-invalid={capError?.bound === 'valueTo' || undefined}
                    autoComplete="off"
                    disabled={showSelected}
                    inputMode="decimal"
                    onBlur={() => setCapValueTo((current) => compactScannerNumber(current))}
                    onChange={(event) => setCapValueTo(event.target.value)}
                    placeholder={MARKET_CAP_VALUE_PLACEHOLDER}
                    type="text"
                    value={capValueTo}
                  />
                </label>
              ) : null}
              {capValue.trim() || (isMarketCapRangeOperator(capOperator) && capValueTo.trim()) ? (
                <button
                  className={styles.filterChip}
                  disabled={showSelected}
                  onClick={() => {
                    setCapValue('');
                    setCapValueTo('');
                  }}
                  type="button"
                >
                  Clear cap
                </button>
              ) : null}
            </div>
          </div>
          {capError ? (
            <p className={styles.capError} id={capErrorId} role="alert">
              {capError.message}
            </p>
          ) : null}
          <p className={styles.capHint}>{MARKET_CAP_VALUE_HINT}</p>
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

          {!holdingCap && !loading && !error && visibleStocks.length === 0 ? (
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
            disabled={csvImportPending || draft.length === 0}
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
