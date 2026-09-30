'use client';

import { CircleHelp, CopyCheck, Trash2 } from 'lucide-react';
import { useState } from 'react';

import {
  SCANNER_CANDLESTICK_PATTERNS,
  SCANNER_CANDLESTICK_TIMEFRAMES,
  SCANNER_DEFAULT_INDICATOR_TIMEFRAME,
  type ScannerCandlestickPattern,
  type ScannerFieldFilter,
  type ScannerIndicatorTimeframe,
} from '@/lib/scanner';
import { PALETTES } from '@/features/chart/lib/palettes';
import { INDICATOR_TIMEFRAME_LABELS, INDICATOR_TIMEFRAME_SUMMARIES } from '../lib/scanner-config';
import styles from '../scanner.module.css';

type PatternDefinition = (typeof SCANNER_CANDLESTICK_PATTERNS)[number];
type CandleDiagram = readonly [open: number, close: number, high: number, low: number];

/** Small OHLC diagrams distinguish pattern families without encoding detector parameters. */
function patternDiagram(pattern: PatternDefinition): readonly CandleDiagram[] {
  const name = pattern.label;
  let candles: readonly CandleDiagram[];
  if (name.startsWith('Dragonfly')) return [[3, 3, 2, 16]];
  if (name.startsWith('Gravestone')) return [[13, 13, 1, 14]];
  if (name === 'Doji') return [[8, 8, 2, 14]];
  if (name.startsWith('Hammer')) return [[6, 3, 2, 16]];
  if (name.startsWith('Hanging')) return [[3, 6, 2, 16]];
  if (name.startsWith('Inverted')) return [[14, 11, 1, 15]];
  if (name.startsWith('Shooting')) return [[11, 14, 1, 15]];
  if (name.startsWith('Long Lower')) return [[6, 3, 2, 16]];
  if (name.startsWith('Long Upper')) return [[11, 14, 1, 15]];
  if (name.startsWith('Spinning'))
    return name.includes('Black') ? [[7, 10, 2, 15]] : [[10, 7, 2, 15]];
  if (name.startsWith('Marubozu')) candles = [[15, 2, 2, 15]];
  else if (name.startsWith('Abandoned'))
    candles = [
      [2, 10, 1, 11],
      [14, 14, 13, 15],
      [10, 3, 2, 11],
    ];
  else if (name.startsWith('Tri-Star'))
    candles = [
      [7, 7, 5, 9],
      [13, 13, 11, 15],
      [7, 7, 5, 9],
    ];
  else if (name.startsWith('Doji Star'))
    candles = [
      [2, 10, 1, 11],
      [14, 14, 12, 16],
    ];
  else if (name.includes('Doji Star'))
    candles = [
      [2, 11, 1, 12],
      [14, 14, 12, 16],
      [12, 5, 4, 13],
    ];
  else if (name.startsWith('Morning') || name.startsWith('Evening'))
    candles = [
      [2, 11, 1, 12],
      [15, 13, 12, 16],
      [12, 5, 4, 13],
    ];
  else if (name.startsWith('Engulfing'))
    candles = [
      [6, 12, 4, 14],
      [14, 3, 2, 15],
    ];
  else if (name.startsWith('Harami Cross'))
    candles = [
      [2, 14, 1, 15],
      [8, 8, 5, 11],
    ];
  else if (name.startsWith('Harami'))
    candles = [
      [2, 14, 1, 15],
      [10, 6, 5, 11],
    ];
  else if (name.includes('Three Methods'))
    candles = [
      [15, 3, 2, 16],
      [5, 8, 4, 9],
      [8, 10, 7, 11],
      [10, 12, 9, 13],
      [13, 1, 0, 14],
    ];
  else if (name.includes('Window'))
    candles = [
      [15, 10, 9, 16],
      [6, 2, 1, 7],
    ];
  else if (name.includes('Tasuki'))
    candles = [
      [15, 10, 9, 16],
      [6, 2, 1, 7],
      [3, 8, 2, 9],
    ];
  else if (name.startsWith('Kicking'))
    candles = [
      [10, 15, 10, 15],
      [7, 1, 1, 7],
    ];
  else if (name.startsWith('Tweezer'))
    candles = [
      [4, 12, 3, 16],
      [12, 5, 4, 16],
    ];
  else if (name.startsWith('Three '))
    candles = [
      [15, 10, 9, 16],
      [11, 6, 5, 12],
      [7, 2, 1, 8],
    ];
  else if (name.startsWith('On Neck'))
    candles = [
      [14, 3, 2, 15],
      [1, 3, 0, 4],
    ];
  else
    candles = [
      [2, 12, 1, 13],
      [15, 6, 5, 16],
    ];
  return pattern.category === 'bearish'
    ? candles.map(([open, close, high, low]) => [17 - open, 17 - close, 17 - low, 17 - high])
    : candles;
}

function CandlestickPatternGlyph({ pattern }: { pattern: PatternDefinition }) {
  const candles = patternDiagram(pattern);
  const spacing = 18 / candles.length;
  const width = Math.min(4, spacing - 1);
  return (
    <svg viewBox="0 0 20 20" aria-hidden="true" className={styles.candlestickGlyph}>
      {candles.map(([open, close, high, low], index) => {
        const position = 1 + spacing * (index + 0.5);
        // The chart's own candle pair, identical in both themes.
        const color =
          open === close
            ? 'var(--text-muted)'
            : close < open
              ? PALETTES.light.green
              : PALETTES.light.red;
        return (
          <g key={index} fill={color} stroke={color}>
            <path d={`M${position} ${high + 1}V${low + 1}`} strokeWidth="0.8" />
            <rect
              x={position - width / 2}
              y={Math.min(open, close) + 1}
              width={width}
              height={Math.max(1, Math.abs(open - close))}
              stroke="none"
            />
          </g>
        );
      })}
    </svg>
  );
}

export function candlestickFilterSummary(filter: ScannerFieldFilter): string {
  const patterns = filter.patterns ?? [];
  const selection =
    patterns.length === 1
      ? SCANNER_CANDLESTICK_PATTERNS.find((pattern) => pattern.id === patterns[0])?.label
      : patterns.length === SCANNER_CANDLESTICK_PATTERNS.length
        ? 'All patterns'
        : `${patterns.length} patterns`;
  const timeframe = (filter.timeframe ??
    SCANNER_DEFAULT_INDICATOR_TIMEFRAME) as ScannerIndicatorTimeframe;
  return `Pattern · ${selection} · ${INDICATOR_TIMEFRAME_SUMMARIES[timeframe]}`;
}

/**
 * Every tick applies at once, so the ticks and the interval are read from the live chip rather
 * than kept here: a screen loaded while the list is open shows its own patterns, not the ones the
 * list opened with. Only a list with no chip (nothing ticked yet, or every tick cleared) keeps its
 * own interval, which the next tick opens its chip on.
 */
export function ScannerCandlestickEditor({
  filter,
  onChange,
}: {
  filter?: ScannerFieldFilter;
  onChange: (filter: ScannerFieldFilter) => void;
}) {
  const patterns: ScannerCandlestickPattern[] = filter?.patterns ?? [];
  const chipTimeframe = filter
    ? ((filter.timeframe as ScannerIndicatorTimeframe | undefined) ??
      SCANNER_DEFAULT_INDICATOR_TIMEFRAME)
    : undefined;
  const [draftTimeframe, setDraftTimeframe] = useState<ScannerIndicatorTimeframe>(
    chipTimeframe ?? SCANNER_DEFAULT_INDICATOR_TIMEFRAME,
  );
  const timeframe = chipTimeframe ?? draftTimeframe;
  const [search, setSearch] = useState('');
  const needle = search.trim().toLocaleLowerCase();
  const visiblePatterns = SCANNER_CANDLESTICK_PATTERNS.filter((pattern) =>
    pattern.label.toLocaleLowerCase().includes(needle),
  );
  const hasAllPatterns = patterns.length === SCANNER_CANDLESTICK_PATTERNS.length;

  const changeSelection = (
    nextPatterns: ScannerCandlestickPattern[],
    nextTimeframe = timeframe,
  ) => {
    setDraftTimeframe(nextTimeframe);
    onChange({
      field: 'candlestickPattern',
      operator: 'is',
      value: '',
      patterns: nextPatterns,
      timeframe: nextTimeframe,
    });
  };

  return (
    <>
      <div className={styles.candlestickControls}>
        <select
          aria-label="Candlestick pattern interval"
          value={timeframe}
          onChange={(event) =>
            changeSelection(patterns, event.target.value as ScannerIndicatorTimeframe)
          }
        >
          {SCANNER_CANDLESTICK_TIMEFRAMES.map((interval) => (
            <option key={interval} value={interval}>
              {INDICATOR_TIMEFRAME_LABELS[interval]}
            </option>
          ))}
        </select>
        <a
          href="https://www.tradingview.com/support/solutions/43000752737-candlestick-pattern-in-screener/"
          target="_blank"
          rel="noreferrer"
          aria-label="About candlestick patterns"
        >
          <CircleHelp size={16} />
        </a>
        <button
          type="button"
          aria-label="Clear candlestick patterns"
          onClick={() => changeSelection([])}
        >
          <Trash2 size={15} />
        </button>
      </div>
      <label className={styles.candlestickSearch}>
        <input
          type="search"
          placeholder="Search"
          aria-label="Search candlestick patterns"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          autoFocus
        />
      </label>
      <div className={styles.candlestickList} aria-label="Candlestick patterns">
        {visiblePatterns.map((pattern) => {
          const isSelected = patterns.includes(pattern.id);
          return (
            <label
              key={pattern.id}
              className={`${styles.candlestickRow} ${isSelected ? styles.candlestickSelected : ''}`}
            >
              <input
                type="checkbox"
                checked={isSelected}
                onChange={() =>
                  changeSelection(
                    isSelected
                      ? patterns.filter((id) => id !== pattern.id)
                      : SCANNER_CANDLESTICK_PATTERNS.filter(
                          (entry) => entry.id === pattern.id || patterns.includes(entry.id),
                        ).map((entry) => entry.id),
                  )
                }
              />
              <CandlestickPatternGlyph pattern={pattern} />
              <span>{pattern.label}</span>
            </label>
          );
        })}
        {visiblePatterns.length === 0 && (
          <p className={styles.candlestickEmpty}>No patterns found</p>
        )}
      </div>
      <div className={styles.candlestickFooter}>
        <button
          type="button"
          onClick={() =>
            changeSelection(
              hasAllPatterns ? [] : SCANNER_CANDLESTICK_PATTERNS.map((pattern) => pattern.id),
            )
          }
        >
          <CopyCheck size={16} aria-hidden="true" />
          {hasAllPatterns ? 'Clear all' : 'Select all'}
        </button>
      </div>
    </>
  );
}
