'use client';

import {
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
} from 'react';
import type { StrategyBatchStock } from '@/lib/strategyBatch';
import styles from './StrategyLab.module.css';

interface StrategyStockSelectorDialogProps {
  open: boolean;
  stocks: readonly StrategyBatchStock[];
  selectedSymbols: readonly string[];
  onApply: (symbols: string[]) => void;
  onCancel: () => void;
}

export function StrategyStockSelectorDialog({
  open,
  stocks,
  selectedSymbols,
  onApply,
  onCancel,
}: StrategyStockSelectorDialogProps) {
  const titleId = useId();
  const descriptionId = useId();
  const searchId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const onCancelRef = useRef(onCancel);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const [query, setQuery] = useState('');
  const [draftSymbols, setDraftSymbols] = useState<string[]>([]);

  useEffect(() => {
    onCancelRef.current = onCancel;
  }, [onCancel]);

  useEffect(() => {
    if (!open) return;
    const handleEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      onCancelRef.current();
    };
    document.addEventListener('keydown', handleEscape, true);
    return () => document.removeEventListener('keydown', handleEscape, true);
  }, [open]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (open) {
      setQuery('');
      setDraftSymbols([...selectedSymbols]);
      previousFocusRef.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
      if (!dialog.open) dialog.showModal();
      window.requestAnimationFrame(() => searchRef.current?.focus());
    } else if (dialog.open) {
      dialog.close();
      const previousFocus = previousFocusRef.current;
      previousFocusRef.current = null;
      if (previousFocus?.isConnected) window.requestAnimationFrame(() => previousFocus.focus());
    }
  }, [open, selectedSymbols]);

  const filteredStocks = useMemo(() => {
    const normalizedQuery = query.trim().toLowerCase();
    if (!normalizedQuery) return stocks;
    return stocks.filter((stock) =>
      [stock.symbol, stock.name, stock.exchange].some((value) =>
        value.toLowerCase().includes(normalizedQuery),
      ),
    );
  }, [query, stocks]);

  const draftSet = useMemo(() => new Set(draftSymbols), [draftSymbols]);

  const toggleSymbol = (symbol: string) => {
    setDraftSymbols((current) =>
      current.includes(symbol)
        ? current.filter((currentSymbol) => currentSymbol !== symbol)
        : [...current, symbol],
    );
  };

  const applySelection = () => {
    const selected = new Set(draftSymbols);
    onApply(stocks.filter((stock) => selected.has(stock.symbol)).map((stock) => stock.symbol));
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

  return (
    <dialog
      aria-describedby={descriptionId}
      aria-labelledby={titleId}
      className={styles.stockDialog}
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
      <div className={styles.stockDialogSurface}>
        <header className={styles.stockDialogHeader}>
          <div>
            <h3 id={titleId}>Choose stocks to test</h3>
            <p id={descriptionId}>
              Apply one strategy independently to each selected stock on the active timeframe.
            </p>
          </div>
          <button
            aria-label="Close stock selector"
            className={styles.stockDialogClose}
            onClick={onCancel}
            type="button"
          >
            ×
          </button>
        </header>

        <div className={styles.stockDialogToolbar}>
          <label htmlFor={searchId}>Search catalog</label>
          <input
            autoComplete="off"
            id={searchId}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Symbol, company, or exchange"
            ref={searchRef}
            type="search"
            value={query}
          />
          <span aria-live="polite">
            {draftSymbols.length} of {stocks.length} selected
          </span>
          <button
            onClick={() => setDraftSymbols(stocks.map((stock) => stock.symbol))}
            type="button"
          >
            Select all
          </button>
          <button onClick={() => setDraftSymbols([])} type="button">
            Clear
          </button>
        </div>

        <div aria-label="Curated stock catalog" className={styles.stockChecklist} role="group">
          {filteredStocks.map((stock) => (
            <label className={styles.stockChoice} key={stock.symbol}>
              <input
                checked={draftSet.has(stock.symbol)}
                onChange={() => toggleSymbol(stock.symbol)}
                type="checkbox"
              />
              <span
                aria-hidden="true"
                className={styles.stockMarker}
                style={{ backgroundColor: stock.color }}
              />
              <span className={styles.stockChoiceSymbol}>{stock.symbol}</span>
              <span className={styles.stockChoiceName}>{stock.name}</span>
              <span className={styles.stockChoiceExchange}>{stock.exchange}</span>
            </label>
          ))}
          {filteredStocks.length === 0 ? (
            <p className={styles.stockSearchEmpty}>No curated stocks match this search.</p>
          ) : null}
        </div>

        <p className={styles.stockUniverseNote}>
          This present-day large-cap catalog is a focused comparison universe, not every US or
          Yahoo-listed security and not a historical index membership list.
        </p>

        <footer className={styles.stockDialogActions}>
          <button onClick={onCancel} type="button">
            Cancel
          </button>
          <button
            className={styles.stockDialogApply}
            disabled={draftSymbols.length === 0}
            onClick={applySelection}
            type="button"
          >
            Test {draftSymbols.length} {draftSymbols.length === 1 ? 'stock' : 'stocks'}
          </button>
        </footer>
      </div>
    </dialog>
  );
}
