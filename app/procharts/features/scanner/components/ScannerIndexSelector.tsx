'use client';

import { ChevronDown, CopyCheck, Info, Trash2, X } from 'lucide-react';
import {
  memo,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
} from 'react';

import {
  SCANNER_INDEXES,
  type ScannerIndexDefinition,
  type ScannerIndexId,
} from '@/lib/scannerIndexes';
import styles from '../scanner.module.css';

interface ScannerIndexSelectorProps {
  selected: readonly ScannerIndexId[];
  onChange: (next: ScannerIndexId[]) => void;
}

interface IndexLogoProps {
  symbol: string;
  logoUrl?: string;
}

type ScannerIndexOption = ScannerIndexDefinition & { readonly id: ScannerIndexId };

const INDEX_OPTIONS: readonly ScannerIndexOption[] = SCANNER_INDEXES;
const INDEX_BY_ID = new Map<ScannerIndexId, ScannerIndexOption>(
  INDEX_OPTIONS.map((index) => [index.id, index]),
);

function IndexLogo({ symbol, logoUrl }: IndexLogoProps) {
  return (
    <span className={styles.indexSelectorLogo} aria-hidden="true">
      <span>{symbol.slice(0, 1)}</span>
      {logoUrl ? (
        <img
          src={logoUrl}
          alt=""
          onError={(event) => {
            event.currentTarget.hidden = true;
          }}
        />
      ) : null}
    </span>
  );
}

function ScannerIndexSelectorComponent({ selected, onChange }: ScannerIndexSelectorProps) {
  const [open, setOpen] = useState(false);
  const [search, setSearch] = useState('');
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const selectAllRef = useRef<HTMLInputElement>(null);
  const dialogId = useId();
  const listboxId = useId();

  const selectedSet = useMemo(() => new Set<ScannerIndexId>(selected), [selected]);
  const selectedIndex = selected.length === 1 ? INDEX_BY_ID.get(selected[0]!) : undefined;
  const normalizedSearch = search.trim().toLocaleLowerCase();
  const visibleIndexes = useMemo(() => {
    if (!normalizedSearch) return INDEX_OPTIONS;
    return INDEX_OPTIONS.filter(({ id, label, symbol }) =>
      `${symbol} ${label} ${id}`.toLocaleLowerCase().includes(normalizedSearch),
    );
  }, [normalizedSearch]);
  const selectedVisibleCount = visibleIndexes.filter(({ id }) => selectedSet.has(id)).length;
  const allVisibleSelected =
    visibleIndexes.length > 0 && selectedVisibleCount === visibleIndexes.length;
  const someVisibleSelected = selectedVisibleCount > 0 && !allVisibleSelected;

  const closeDialog = useCallback((restoreFocus = false) => {
    setOpen(false);
    setSearch('');
    if (restoreFocus) {
      window.requestAnimationFrame(() => triggerRef.current?.focus());
    }
  }, []);

  useEffect(() => {
    if (!open) return;

    const handlePointerDown = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) closeDialog();
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      closeDialog(true);
    };

    document.addEventListener('pointerdown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [closeDialog, open]);

  useEffect(() => {
    if (selectAllRef.current) selectAllRef.current.indeterminate = someVisibleSelected;
  }, [someVisibleSelected]);

  const toggleDialog = (event: ReactMouseEvent<HTMLButtonElement>) => {
    if (open) {
      closeDialog();
      return;
    }

    setOpen(true);
    if (event.detail === 0) {
      window.requestAnimationFrame(() => searchRef.current?.focus());
    }
  };

  const toggleIndex = (indexId: ScannerIndexId) => {
    const nextIds = new Set(selectedSet);
    if (nextIds.has(indexId)) nextIds.delete(indexId);
    else nextIds.add(indexId);
    onChange(INDEX_OPTIONS.filter(({ id }) => nextIds.has(id)).map(({ id }) => id));
  };

  const toggleAllVisible = () => {
    const nextIds = new Set(selectedSet);
    for (const { id } of visibleIndexes) {
      if (allVisibleSelected) nextIds.delete(id);
      else nextIds.add(id);
    }
    onChange(INDEX_OPTIONS.filter(({ id }) => nextIds.has(id)).map(({ id }) => id));
  };

  const clearSelection = () => onChange([]);

  const removeFilter = () => {
    onChange([]);
    closeDialog(true);
  };

  const triggerLabel = selectedIndex
    ? `Index: ${selectedIndex.label}`
    : selected.length > 1
      ? `Index: ${selected.length} selected`
      : 'Choose indices';

  return (
    <div className={styles.indexSelector} ref={rootRef}>
      <div
        className={styles.indexSelectorTriggerGroup}
        data-active={selected.length > 0 ? 'true' : 'false'}
      >
        <button
          ref={triggerRef}
          type="button"
          className={styles.indexSelectorTrigger}
          aria-label={triggerLabel}
          aria-expanded={open}
          aria-controls={dialogId}
          aria-haspopup="dialog"
          onClick={toggleDialog}
        >
          {selectedIndex ? (
            <>
              <IndexLogo symbol={selectedIndex.symbol} logoUrl={selectedIndex.logoUrl} />
              <span className={styles.indexSelectorTriggerLabel}>{selectedIndex.label}</span>
            </>
          ) : (
            <>
              <span>Index</span>
              {selected.length > 1 ? (
                <span className={styles.indexSelectorCount}>{selected.length}</span>
              ) : (
                <ChevronDown size={13} strokeWidth={2} aria-hidden="true" />
              )}
            </>
          )}
        </button>
        {selected.length > 0 ? (
          <button
            type="button"
            className={styles.indexSelectorClear}
            aria-label="Clear selected indices"
            onClick={clearSelection}
          >
            <X size={13} strokeWidth={2.2} aria-hidden="true" />
          </button>
        ) : null}
      </div>

      {open ? (
        <div
          id={dialogId}
          className={styles.indexSelectorDialog}
          role="dialog"
          aria-label="Choose indices"
        >
          <div className={styles.indexSelectorHeader}>
            <strong>
              Index
              <Info size={13} strokeWidth={2} aria-hidden="true" />
            </strong>
            <div>
              {selected.length > 0 ? (
                <button type="button" onClick={clearSelection}>
                  Reset
                </button>
              ) : null}
              <button type="button" aria-label="Remove index filter" onClick={removeFilter}>
                <Trash2 size={14} strokeWidth={1.9} aria-hidden="true" />
              </button>
            </div>
          </div>

          <label className={styles.indexSelectorSearch}>
            <span className={styles.srOnly}>Search indices</span>
            <input
              ref={searchRef}
              type="search"
              value={search}
              placeholder="Search"
              aria-controls={listboxId}
              onChange={(event) => setSearch(event.target.value)}
            />
          </label>

          <div
            id={listboxId}
            className={styles.indexSelectorList}
            role="listbox"
            aria-label="Indices"
            aria-multiselectable="true"
          >
            {visibleIndexes.length > 0 ? (
              visibleIndexes.map((index) => {
                const checked = selectedSet.has(index.id);
                return (
                  <label
                    key={index.id}
                    className={styles.indexSelectorOption}
                    role="option"
                    aria-selected={checked}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      aria-label={`${index.symbol} - ${index.label}`}
                      onChange={() => toggleIndex(index.id)}
                    />
                    <IndexLogo symbol={index.symbol} logoUrl={index.logoUrl} />
                    <span>
                      <strong>{index.symbol}</strong>
                      <span> · {index.label}</span>
                    </span>
                  </label>
                );
              })
            ) : (
              <div className={styles.indexSelectorEmpty}>No indices found</div>
            )}
          </div>

          <label className={styles.indexSelectorFooter}>
            <span className={styles.srOnly}>
              <input
                ref={selectAllRef}
                type="checkbox"
                checked={allVisibleSelected}
                disabled={visibleIndexes.length === 0}
                onChange={toggleAllVisible}
              />
            </span>
            <CopyCheck size={20} strokeWidth={1.55} aria-hidden="true" />
            <span>Select all</span>
          </label>
        </div>
      ) : null}
    </div>
  );
}

export const ScannerIndexSelector = memo(ScannerIndexSelectorComponent);
ScannerIndexSelector.displayName = 'ScannerIndexSelector';
