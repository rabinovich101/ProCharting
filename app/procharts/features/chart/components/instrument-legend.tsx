import { useEffect, useState } from 'react';
import { Check, Settings } from 'lucide-react';
import { createPortal } from 'react-dom';

import { ProChartingLogo } from '@/components/brand-logo';
import { isPaneTailStale, type FeedUnconfirmedSince } from '@/features/chart/lib/candle-series';
import { formatCompact } from '@/features/chart/lib/number-format';
import { formatPrice, getPriceDecimals } from '@/features/chart/lib/price-format';
import { getSymbolVenue, isYahooFinanceVenue, stripExchangePrefix } from '@/features/chart/lib/symbol-venue';
import type { Candle } from '@/features/chart/types/market';
import type {
  ChartSettingsState,
  HeaderPanelKey,
  Palette,
  SettingsTab,
} from '@/features/chart/types/rendering';
import {
  SESSION_VOLUME_PROFILE_DOWN_COLOR,
  SESSION_VOLUME_PROFILE_UP_COLOR,
} from '@/lib/sessionVolumeProfile';

import { useIndicatorLegendCollapse } from './indicator-legend-collapse-context';
import { MARKET_SESSION_LABEL, MarketSessionGlyph, type MarketSession } from './market-session';

/** How often the legend re-reads the wall clock for the delayed chip. */
const FRESHNESS_TICK_MS = 30_000;

/** Where the legend's right-click menu opened, and which pane owns it. */
interface LegendMenuState {
  paneIndex: number;
  x: number;
  y: number;
}

/**
 * Structural on purpose: the legend reads four fields off the pane, so it never has to
 * name `ChartPaneState`, which still lives in `chart-workspace.tsx`.
 */
interface PaneLegendSnapshot {
  pane:
    | {
        symbol: string;
        timeframe: string;
        candles: Candle[];
        feedUnconfirmedSince: FeedUnconfirmedSince | null;
      }
    | undefined;
  legendCandle: Candle | null;
  legendChange: number;
  legendChangePercent: number;
  legendDayChange: number;
  legendDayChangePercent: number;
  /** Session Volume Profile only: the hovered profile row, in place of the OHLC block. */
  sessionVolumeProfileRow: { up: number; down: number; total: number } | null;
  legendTone: 'positive' | 'negative';
}

/** The four fields the legend reads off a `StockSessionQuote`, which also stays behind. */
interface LegendSessionQuote {
  session: MarketSession;
  extendedPrice?: number;
  extendedChange?: number;
  extendedChangePercent?: number;
}

interface InstrumentLegendProps {
  paneIndex: number;
  chartSettings: ChartSettingsState;
  palette: Palette;
  getPaneLegendSnapshot: (paneIndex: number) => PaneLegendSnapshot;
  /** `formatSymbol(symbol, symbolSearchOptions)`, bound by the caller — see below. */
  formatSymbol: (symbol: string) => string;
  formatTimeframeLabel: (timeframe: string) => string;
  stockSessions: Record<string, LegendSessionQuote | undefined>;
  /**
   * Is this pane's series cut short by bar replay? A truncated tail is closed by
   * construction, so it is never news. Not "is replay open": while the start point is
   * being picked the pane is painting live candles, and a dead feed there is still news.
   */
  replayTruncated: boolean;
  setActivePaneIndex: (paneIndex: number) => void;
  setLegendMenu: (menu: LegendMenuState | null) => void;
}

/**
 * TradingView's top-left status line for one pane: session glyph, symbol, timeframe, the
 * OHLC block, volume, the last-day change, the pre/post-market quote, and the brand badge.
 * Right-clicking it opens `LegendContextMenu` below.
 *
 * `formatSymbol` arrives **bound** to `symbolSearchOptions` rather than as the two-argument
 * module function: its real second parameter is `readonly SymbolSearchOption[]`, a type
 * still declared in `chart-workspace.tsx`, and under `strictFunctionTypes` a narrowed
 * structural stand-in for it is not assignable. Same reasoning as `WidgetbarDataWindow`'s
 * pre-resolved `symbolLabel`, which cannot be used here because the symbol comes from the
 * snapshot this component fetches itself.
 *
 * Pane-local indicator-collapse state comes from `PaneOverlays`; the menu setters still come
 * down as props so a context-menu interaction re-renders `ChartWorkspace` and trips the chart's
 * dirty gate.
 */
export function InstrumentLegend({
  paneIndex,
  chartSettings,
  palette,
  getPaneLegendSnapshot,
  formatSymbol,
  formatTimeframeLabel,
  stockSessions,
  replayTruncated,
  setActivePaneIndex,
  setLegendMenu,
}: InstrumentLegendProps) {
  const { setToggleHost } = useIndicatorLegendCollapse();
  // A callback ref rather than `useRef`: the legend returns null on a pane with no candle
  // yet, and this has to re-run when the box actually appears.
  const [overlayNode, setOverlayNode] = useState<HTMLDivElement | null>(null);

  /**
   * Coarse clock so the delayed chip can appear on its own.
   *
   * Every other path into this component is data-driven: a candle arrives, or the relay
   * reports a session change. A genuine outage produces neither, which is exactly when
   * the chip has to light -- so without a tick of its own, `Date.now()` would be frozen
   * at whatever the last render saw and the pane would go quiet *and* silent. Thirty
   * seconds is far below the granularity of anything it reports, and this is a cheap
   * re-render of one text node; it deliberately does not ride the chart's own countdown,
   * which lives in the canvas animation frame and stops when the pane is not visible.
   */
  const [, setFreshnessTick] = useState(0);
  useEffect(() => {
    const timer = window.setInterval(() => setFreshnessTick((tick) => tick + 1), FRESHNESS_TICK_MS);
    return () => window.clearInterval(timer);
  }, []);

  /**
   * Publishes the legend's measured height so the indicator stack can sit directly below
   * it. It replaces six breakpoint constants that estimated the height of a box which
   * wraps: a long symbol, a pre-market quote or a narrow pane costs it a second line, and
   * the stack used to land on top of the OHLC values.
   */
  useEffect(() => {
    const host = overlayNode?.parentElement;
    if (!overlayNode || !host) return;

    const publish = () => {
      // 4px above the legend, 4px below it — the same gutter the legend keeps from the
      // pane's top edge.
      const next = `${Math.round(overlayNode.getBoundingClientRect().height) + 8}px`;
      if (host.style.getPropertyValue('--indicator-legend-top') !== next) {
        host.style.setProperty('--indicator-legend-top', next);
      }
    };
    publish();

    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(publish);
    observer.observe(overlayNode);
    return () => {
      observer.disconnect();
      host.style.removeProperty('--indicator-legend-top');
    };
  }, [overlayNode]);

  const {
    pane,
    legendCandle,
    legendChange,
    legendChangePercent,
    legendDayChange,
    legendDayChangePercent,
    sessionVolumeProfileRow,
    legendTone,
  } = getPaneLegendSnapshot(paneIndex);
  if (!pane || !legendCandle) return null;

  const {
    showSymbolTitle,
    showStatusLine,
    showBarChangeValues,
    showVolumeValue,
    showLastDayChange,
    showChartLogo,
  } = chartSettings;
  const showLegendLine = showSymbolTitle || showStatusLine || showVolumeValue || showLastDayChange;
  const showPrimaryChartLogo = paneIndex === 0 && showChartLogo;
  if (!showLegendLine && !showPrimaryChartLogo) return null;

  const timeframeLabel = formatTimeframeLabel(pane.timeframe);
  const symbolLabel = formatSymbol(pane.symbol);
  // Only Yahoo instruments keep sessions; every other venue trades continuously,
  // so they stay on the "market open" glyph the legend has always shown.
  const isYahooVenue = isYahooFinanceVenue(getSymbolVenue(pane.symbol));
  const sessionQuote = isYahooVenue ? stockSessions[stripExchangePrefix(pane.symbol)] : undefined;
  const session: MarketSession = sessionQuote?.session ?? 'regular';
  // The session above is the glyph's: it reports the market. The stale chip reads the feed
  // instead -- the lapse stamp the pane fold maintains -- and decides for itself which venues
  // can be judged at all; see `isPaneTailStale`.
  const isTailStale = isPaneTailStale({
    candles: pane.candles,
    timeframe: pane.timeframe,
    symbol: pane.symbol,
    feedUnconfirmedSince: pane.feedUnconfirmedSince,
    replayTruncated,
  });
  const showExtendedQuote =
    (session === 'pre' || session === 'post') && sessionQuote?.extendedPrice !== undefined;
  const directionColor = legendTone === 'positive' ? palette.green : palette.red;
  const dayChangeColor = legendDayChange >= 0 ? palette.green : palette.red;
  const latestCandle = pane.candles[pane.candles.length - 1] ?? legendCandle;
  // Same instrument precision the price axis uses, so the OHLC legend and the
  // buy/sell buttons never disagree with the price line.
  const legendPriceDecimals = getPriceDecimals(pane.symbol, latestCandle?.close ?? 0);

  return (
    <div
      ref={setOverlayNode}
      className="instrument-legend-overlay"
      aria-label={`${symbolLabel} ${timeframeLabel} OHLC legend pane ${paneIndex + 1}`}
      onContextMenu={(event) => {
        event.preventDefault();
        setActivePaneIndex(paneIndex);
        setLegendMenu({ paneIndex, x: event.clientX, y: event.clientY });
      }}
    >
      {showLegendLine && (
        <div className="instrument-legend-line">
          {showSymbolTitle && (
            <span className="instrument-legend-title">
              <MarketSessionGlyph session={session} />
              <strong>{symbolLabel}</strong>
              <span className="instrument-legend-title-meta">· {timeframeLabel}</span>
            </span>
          )}
          {isTailStale && (
            <span
              className="instrument-legend-stale"
              title="Feed unconfirmed — newest bar's interval has closed"
              role="status"
            >
              Stale
            </span>
          )}
          {showStatusLine && sessionVolumeProfileRow && (
            /* TradingView reports the hovered row as three bare numbers, coloured like the two
               bar segments they measure. No O/H/L/C: this style paints no candles. */
            <span
              className="instrument-legend-profile-row"
              aria-label="Session volume profile row: up, down and total volume"
            >
              <em style={{ color: SESSION_VOLUME_PROFILE_UP_COLOR }} title="Up volume">
                {formatCompact(sessionVolumeProfileRow.up)}
              </em>
              <em style={{ color: SESSION_VOLUME_PROFILE_DOWN_COLOR }} title="Down volume">
                {formatCompact(sessionVolumeProfileRow.down)}
              </em>
              <em title="Total volume">{formatCompact(sessionVolumeProfileRow.total)}</em>
            </span>
          )}
          {showStatusLine && !sessionVolumeProfileRow && (
            <>
              <span className="instrument-legend-field">
                <span>O</span>
                <em style={{ color: directionColor }}>{formatPrice(legendCandle.open, legendPriceDecimals)}</em>
              </span>
              <span className="instrument-legend-field">
                <span>H</span>
                <em style={{ color: directionColor }}>{formatPrice(legendCandle.high, legendPriceDecimals)}</em>
              </span>
              <span className="instrument-legend-field">
                <span>L</span>
                <em style={{ color: directionColor }}>{formatPrice(legendCandle.low, legendPriceDecimals)}</em>
              </span>
              <span className="instrument-legend-field">
                <span>C</span>
                <em style={{ color: directionColor }}>{formatPrice(legendCandle.close, legendPriceDecimals)}</em>
              </span>
              {showBarChangeValues && (
                <span className="instrument-legend-change" style={{ color: directionColor }}>
                  {legendChange >= 0 ? '+' : ''}
                  {formatPrice(legendChange, legendPriceDecimals)} ({legendChangePercent >= 0 ? '+' : ''}
                  {legendChangePercent.toFixed(2)}%)
                </span>
              )}
            </>
          )}
          {showVolumeValue && (
            <span className="instrument-legend-field">
              <span>Vol</span>
              <em style={{ color: directionColor }}>{formatCompact(legendCandle.volume)}</em>
            </span>
          )}
          {showLastDayChange && (
            <span className="instrument-legend-change" style={{ color: dayChangeColor }}>
              {legendDayChange >= 0 ? '+' : ''}
              {formatPrice(legendDayChange, legendPriceDecimals)} ({legendDayChangePercent >= 0 ? '+' : ''}
              {legendDayChangePercent.toFixed(2)}%)
            </span>
          )}
          {showExtendedQuote && sessionQuote && (
            // Pre/post-market print with its change measured against the last
            // regular close — the base TradingView quotes extended hours against.
            <span className="instrument-legend-session-quote">
              <span className="instrument-legend-session-label">{MARKET_SESSION_LABEL[session]}</span>
              <em>{formatPrice(sessionQuote.extendedPrice!, legendPriceDecimals)}</em>
              <em
                style={{
                  color: (sessionQuote.extendedChange ?? 0) >= 0 ? palette.green : palette.red,
                }}
              >
                {(sessionQuote.extendedChange ?? 0) >= 0 ? '+' : ''}
                {formatPrice(sessionQuote.extendedChange ?? 0, legendPriceDecimals)} (
                {(sessionQuote.extendedChangePercent ?? 0) >= 0 ? '+' : ''}
                {(sessionQuote.extendedChangePercent ?? 0).toFixed(2)}%)
              </em>
            </span>
          )}
        </div>
      )}
      {showPrimaryChartLogo && (
        <div className="chart-brand-row">
          <div className="chart-brand-badge" aria-hidden="true">
            <ProChartingLogo className="chart-brand-logo" />
          </div>
          <span ref={setToggleHost} className="indicator-legend-toggle-host" />
        </div>
      )}
    </div>
  );
}

interface LegendContextMenuProps {
  legendMenu: LegendMenuState | null;
  chartSettings: ChartSettingsState;
  updateChartSetting: (key: keyof ChartSettingsState, checked: boolean) => void;
  setLegendMenu: (menu: LegendMenuState | null) => void;
  setHeaderPanel: (panel: HeaderPanelKey | null) => void;
  setSettingsTab: (tab: SettingsTab) => void;
}

/**
 * The right-click menu on the instrument legend: TradingView's per-part visibility
 * toggles for the status line and the indicator legend, plus a jump into the Status line
 * settings tab. Portalled to `.chart-terminal` so it escapes the pane's clipping.
 */
export function LegendContextMenu({
  legendMenu,
  chartSettings,
  updateChartSetting,
  setLegendMenu,
  setHeaderPanel,
  setSettingsTab,
}: LegendContextMenuProps) {
  if (!legendMenu) return null;

  const toggleItems: Array<{ key: keyof ChartSettingsState; label: string }> = [
    { key: 'showSymbolTitle', label: 'Symbol title' },
    { key: 'showStatusLine', label: 'Chart values' },
    { key: 'showBarChangeValues', label: 'Bar change values' },
    { key: 'showVolumeValue', label: 'Volume' },
    { key: 'showLastDayChange', label: 'Last day change values' },
  ];
  const indicatorItems: Array<{ key: keyof ChartSettingsState; label: string }> = [
    { key: 'showIndicatorLegendTitles', label: 'Indicator titles' },
    { key: 'showIndicatorLegendInputs', label: 'Indicator inputs' },
    { key: 'showIndicatorLegend', label: 'Indicator values' },
  ];
  const menuWidth = 213;
  const menuHeight = 380;
  const left = Math.max(4, Math.min(legendMenu.x, window.innerWidth - menuWidth - 4));
  const top = Math.max(4, Math.min(legendMenu.y, window.innerHeight - menuHeight - 4));

  const renderToggleItem = (key: keyof ChartSettingsState, label: string) => (
    <button
      key={key}
      type="button"
      className="legend-context-menu-item"
      role="menuitemcheckbox"
      aria-checked={chartSettings[key]}
      onClick={() => {
        updateChartSetting(key, !chartSettings[key]);
        setLegendMenu(null);
      }}
    >
      <span className="legend-context-menu-check" aria-hidden="true">
        {chartSettings[key] && <Check size={17} strokeWidth={1.8} />}
      </span>
      <span className="legend-context-menu-label">{label}</span>
    </button>
  );

  return createPortal(
    <div
      className="legend-context-menu"
      data-legend-context-menu="true"
      role="menu"
      aria-label={`Legend settings pane ${legendMenu.paneIndex + 1}`}
      style={{ left, top }}
    >
      {toggleItems.map((item) => renderToggleItem(item.key, item.label))}
      <div className="legend-context-menu-separator" role="separator" />
      {renderToggleItem('showChartLogo', 'Show chart logo')}
      <div className="legend-context-menu-separator" role="separator" />
      {indicatorItems.map((item) => renderToggleItem(item.key, item.label))}
      <div className="legend-context-menu-separator" role="separator" />
      <button
        type="button"
        className="legend-context-menu-item"
        role="menuitem"
        onClick={() => {
          setLegendMenu(null);
          setHeaderPanel('settings');
          setSettingsTab('status');
        }}
      >
        <span className="legend-context-menu-check" aria-hidden="true">
          <Settings size={17} strokeWidth={1.8} />
        </span>
        <span className="legend-context-menu-label">Settings…</span>
      </button>
    </div>,
    document.querySelector('.chart-terminal') ?? document.body
  );
}
