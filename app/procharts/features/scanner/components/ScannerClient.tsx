'use client';

import {
  ArrowLeft,
  Bookmark,
  Check,
  ChevronDown,
  Plus,
  RotateCw,
  Save,
  Search,
  SlidersHorizontal,
  Trash2,
  X,
} from 'lucide-react';
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
} from 'react';

import {
  DEFAULT_SCANNER_FILTERS,
  SCANNER_ASSET_GROUPS,
  SCANNER_CROSS_DEFAULT_SLOW_LENGTH,
  SCANNER_DEFAULT_EXTREME_PERIOD,
  SCANNER_DEFAULT_INDICATOR_TIMEFRAME,
  SCANNER_INDICATOR_DEFAULT_LENGTH,
  SCANNER_INDICATOR_LENGTHS,
  SCANNER_INDICATOR_LINES,
  SCANNER_INDICATOR_TIMEFRAMES,
  SCANNER_MACD_DIVERGENCE_SIGNALS,
  SCANNER_PROSCRIPT_SIGNALS,
  SCANNER_PROSCRIPT_SIGNAL_TIMEFRAMES,
  SCANNER_PROSCRIPT_WITHIN_DAYS_DEFAULT,
  SCANNER_PROSCRIPT_WITHIN_DAYS_MAX,
  parseScannerProScriptWithinDays,
  SCANNER_MACD_DIVERGENCE_TIMEFRAMES,
  SCANNER_MAX_MULTI_TIMEFRAME_PERIOD,
  SCANNER_MULTI_TIMEFRAME_LEVEL_TIMEFRAMES,
  SCANNER_MULTI_TIMEFRAME_PERIOD_DEFAULT,
  SCANNER_MAX_PIVOT_BARS,
  SCANNER_MAX_SLOPE_LOOKBACK,
  SCANNER_MAX_SUPERTREND_AGE,
  SCANNER_PIVOT_BARS_DEFAULT,
  SCANNER_SLOPE_OPERATORS,
  SCANNER_TARGET_LENGTHS,
  SCANNER_TARGET_LINES,
  isScannerBreakLevelField,
  isScannerCandlestickPatternField,
  isScannerCrossField,
  isScannerCrossOperator,
  isScannerComparableIndicatorField,
  isScannerConstantCrossField,
  isScannerExtremeDistanceField,
  isScannerPriceRangeField,
  isScannerIndicatorTarget,
  isScannerFieldFilterActive,
  isScannerIndicatorField,
  isScannerLevelField,
  isScannerLevelFilterActive,
  isScannerMacdDivergenceField,
  isScannerProScriptSignalField,
  isScannerMovingAverageField,
  isScannerMultiTimeframeLevelField,
  isScannerNewExtremeField,
  isScannerPercentOperator,
  isScannerRangeOperator,
  isScannerResistanceLevelField,
  isScannerSlopeField,
  isScannerSupertrendField,
  isScannerTimeframePercentField,
  isScannerTrendlineLevelField,
  isScannerVolumeLevelField,
  resolveScannerVolumeLevelStrength,
  scannerVolumeLevelStrengthColumn,
  scannerVolumeLevelStrengthSort,
  SCANNER_VOLUME_LEVEL_STRENGTH_DEFAULT,
  SCANNER_VOLUME_LEVEL_STRENGTHS,
  scannerVolumeLevelStrengthFloor,
  normalizeScannerSort,
  compactScannerNumber,
  parseScannerNumber,
  parseScannerMultiTimeframePeriod,
  parseScannerPivotBars,
  parseScannerPresetDefinition,
  parseScannerSlopeLookback,
  parseScannerSupertrendAge,
  resolveScannerLevelValue,
  resolveScannerPriceRange,
  resolveScannerSupertrendAge,
  resolveScannerSupertrendDirection,
  scannerExtremePeriodOf,
  scannerFilterIdentity,
  scannerFilterOperatorsFor,
  scannerFilterTargetsFor,
  scannerIndicatorDefaultLine,
  scannerLevelSort,
  scannerLevelTimeframe,
  scannerPriceRangeColumn,
  scannerPriceRangePeriods,
  scannerSupertrendAgeColumn,
  scannerSupertrendDirectionColumn,
  scannerSupertrendTimeframes,
  scannerTargetDefaultLength,
  scannerTargetDefaultLine,
  scannerTimeframePercentColumn,
  serializeScannerPresetDefinition,
  SCANNER_VWAP_DEFAULT_OPTIONS,
  isScannerVwapBandLine,
  parseScannerVwapOptions,
  type ScannerAssetGroup,
  type ScannerComparableIndicatorField,
  type ScannerFieldFilter,
  type ScannerFilterField,
  type ScannerFilterOperator,
  type ScannerFilterState,
  type ScannerFilterTarget,
  type ScannerIndicatorTimeframe,
  type ScannerLevelField,
  type ScannerLocalSeriesCoverage,
  type ScannerMovingAverageField,
  type ScannerPreset,
  type ScannerRow,
  type ScannerSlopeField,
  type ScannerSort,
  type ScannerTableView,
  type ScannerTrendlineLevelField,
} from '@/lib/scanner';
import { AuthGate } from '@/features/auth/components/AuthGate';
import { useSupabaseAuthUser } from '@/features/auth/lib/useSupabaseAuthUser';
import { useChartTheme } from '@/features/chart/lib/use-chart-theme';
import type { ThemeName } from '@/features/chart/types/rendering';
import { readChartAutomaticTrendLineOptions } from '@/lib/chart-auto-trend-line-settings';
import { readChartVolumeZoneOptions } from '@/lib/chart-sr-volume-settings';
import { readChartVwapOptions } from '@/lib/chart-vwap-settings';
import {
  fetchSharedProScriptIndicators,
  proScriptIndicatorSourceHash,
} from '@/lib/sharedIndicators';
import type { AutomaticTrendLineOptions, VolumeZoneOptions } from '@/lib/indicators';
import { SCANNER_ASSET_LABELS, type ScannerTableColumn } from '@/lib/scannerTable';
import type { ScannerIndexId } from '@/lib/scannerIndexes';
import {
  VOLUME_SUPPORT_RESISTANCE_DEFAULTS,
  VOLUME_ZONE_INPUT_LIMITS,
  isVolumeZoneIntegerOption,
} from '../../../../../packages/scanner-core/src/indicators';
import {
  VWAP_BANDS_MODES,
  type VwapBandsMode,
} from '../../../../../packages/scanner-core/src/vwap';
import styles from '../scanner.module.css';
import { extremeFilterSummary } from '../lib/scanner-extreme-editor';
import {
  PRICE_RANGE_DEFAULT_OPERATOR,
  PRICE_RANGE_DEFAULT_PERIOD,
  priceRangeFilterSummary,
} from '../lib/scanner-price-range-editor';
import {
  SCANNER_TRENDLINE_DEFAULT_OPTIONS,
  TRENDLINE_SIDES,
  isCustomTrendlineGeometry,
  showsCustomTrendlineGeometry,
  trendlineFilterSummary,
} from '../lib/scanner-trendline-editor';
import {
  CHECKLIST_FILTER_SPECS,
  COMPARABLE_FILTERS,
  CROSS_DIRECTION_LABELS,
  FILTER_CATALOG,
  FILTER_DIALOG_ID,
  FILTER_LABELS,
  FILTER_RAIL_LABELS,
  INDICATOR_FIXED_PARAMETERS,
  INDICATOR_SHORT_LABELS,
  INDICATOR_TIMEFRAME_LABELS,
  INDICATOR_TIMEFRAME_SUMMARIES,
  VOLUME_LEVEL_STRENGTH_LABELS,
  MACD_DIVERGENCE_HINTS,
  MACD_DIVERGENCE_SIGNAL_LABELS,
  PROSCRIPT_SIGNAL_HINT,
  PROSCRIPT_SIGNAL_LABELS,
  PRICE_TARGETS,
  SLOPE_OPERATOR_LABELS,
  TABLE_COLUMNS,
  TARGET_LABELS,
  TARGET_LINE_LABELS,
  TARGET_LINE_SUMMARY_LABELS,
  contextualFilterPresetSet,
  filterInputHint,
  filterInputPlaceholder,
  filterInputType,
  filterInputUnit,
  isCompactQuantityField,
  matchingPresetId,
  levelParametersSummary,
  volumeLevelStrengthSummary,
  movingAveragePresets,
  operatorLabel,
  percentSummary,
  slopeSummary,
  targetSummary,
  type FilterPreset,
  bollingerBandsPresets,
  newExtremeFieldForDistance,
  extremePeriodLabel,
  filterFieldMatchesSearch,
} from '../lib/scanner-config';
import {
  MAX_SCANNER_PRESETS,
  loadLocalScannerPresets,
  mergeScannerPresets,
  persistLocalScannerPresets,
  type ScannerPresetRow,
} from '../lib/scanner-preset-storage';
import { migrateScannerFilters, SCANNER_PAGE_SIZE } from '../lib/scanner-client';
import { dropUnreadableScannerFilters } from '../lib/scanner-unreadable-filters';
import { isScannerStrategySource } from '../lib/scanner-strategies';
import { scannerValueError } from '../lib/scanner-value-error';
import {
  VWAP_ANCHOR_LABELS,
  VWAP_ANCHOR_NOTE,
  VWAP_BANDS_MODE_LABELS,
  VWAP_BANDS_NOTE,
  VWAP_CALENDAR_ANCHORS,
  VWAP_PLOT_LABELS,
  VWAP_PRESETS,
  describeVwapPlot,
  isCustomVwapDraft,
  isDefaultVwapOptions,
  parseVwapBandMultiplier,
  vwapDraftError,
  vwapFilterSubject,
  vwapOptionDraft,
  vwapOptionsFromDraft,
  vwapPresetMatchingFilter,
  vwapSettingsSubtitle,
  type VwapOptionDraft,
} from '../lib/scanner-vwap-editor';
import {
  SCANNER_VOLUME_ZONE_DEFAULT_OPTIONS,
  VOLUME_ZONE_SETTING_FIELDS,
  isCustomVolumeZoneGeometry,
  showsCustomVolumeZoneGeometry,
  volumeZoneDraftErrors,
  volumeZoneOptionDraft,
  volumeZoneOptionsFromDraft,
  type VolumeZoneOptionDraft,
} from '../lib/scanner-volume-zone-editor';
import {
  downloadScannerExport,
  fetchScannerPage,
  type ScannerExportFormat,
} from '../services/scanner-client-service';
import { ScannerExtremeEditor } from './scanner-extreme-editor';
import { ScannerPriceRangeEditor } from './scanner-price-range-editor';
import { ScannerCandlestickEditor, candlestickFilterSummary } from './scanner-candlestick-editor';
import {
  ScannerChecklistEditor,
  checklistFilterSummary,
  isChecklistFilter,
} from './scanner-checklist-editor';
import { ScannerStrategyList } from './scanner-strategy-list';
import { ScannerTrendlineEditor } from './scanner-trendline-editor';
import { ScannerHeader } from './ScannerHeader';
import { ScannerIndexSelector } from './ScannerIndexSelector';
import { ScannerNotices } from './ScannerNotices';
import { ScannerResultsTable } from './ScannerResultsTable';
import { ScannerViewBar } from './ScannerViewBar';

type SupertrendAgeMode = 'current' | 'first' | 'exact';

/** Above this many targets the list splits into Target/Indicators, as the reference does. */
const TARGET_GROUPING_THRESHOLD = 5;

/** The filter panel's opener when the Strategies control opened it on the strategy list alone. */
const STRATEGIES_OPENER = 'strategies';

/** The manual editor's one correction line, named by whichever typed bound it is about. */
const VALUE_ERROR_ID = 'scanner-value-error';

const SUPERTREND_DIRECTION_LABELS = {
  up: 'Up trend',
  down: 'Down trend',
} as const;

/** A published study as the signal filter needs it: what to call it, and what source it holds. */
interface SignalIndicator {
  id: string;
  title: string;
  hash: string;
}

/**
 * Reconciles a filter set against the Community strategies.
 *
 * Two different repairs, and they are deliberately in the same place, because both are answers to a
 * study changing under a filter that was saved earlier:
 *
 * - A study that has been **deleted**, or no longer draws a buy or sell marker, can no longer be
 *   scanned for. Its chip is dropped. Only its chip: `isScannerFilterState` accepts a saved filter
 *   set only when every filter in it validates, so leaving a dead chip in place to fail validation
 *   later would take the whole preset with it -- every other filter the person had set as well.
 * - A study that has been **edited** keeps its id and changes its source, and its chip still names
 *   the fingerprint it was saved against. That chip is rewritten to the current one rather than
 *   dropped, because the person asked to scan for *this study* and it still exists. The scan then
 *   reports it as still being calculated until the sweep lands, which is the truth.
 *
 * Returns the state it was given when there is nothing to repair -- including while the library is
 * still loading, which is not an empty library -- so every path that seats a filter set can run it.
 */
const repairProScriptSignalFilters = (
  state: ScannerFilterState,
  library: SignalIndicator[] | null,
): ScannerFilterState => {
  if (library === null) return state;
  const fieldFilters = state.fieldFilters ?? [];
  if (!fieldFilters.some((filter) => isScannerProScriptSignalField(filter.field))) return state;
  const byId = new Map(library.map((entry) => [entry.id, entry]));
  const next = fieldFilters.flatMap((filter) => {
    if (!isScannerProScriptSignalField(filter.field)) return [filter];
    const published = filter.indicatorId ? byId.get(filter.indicatorId) : undefined;
    if (!published) return [];
    return filter.indicatorHash === published.hash
      ? [filter]
      : [{ ...filter, indicatorHash: published.hash }];
  });
  const changed =
    next.length !== fieldFilters.length ||
    next.some((filter, index) => filter !== fieldFilters[index]);
  return changed ? normalizeScannerSort({ ...state, fieldFilters: next }) : state;
};

function ScannerWorkspace({ theme }: { theme: ThemeName }) {
  /**
   * `AuthGate` already drives a session subscription through this hook, and the
   * Supabase browser client is a per-tab singleton — a second
   * `onAuthStateChange` here was a duplicate listener on the same client, not a
   * second source of truth.
   */
  const { user: authUser, supabase } = useSupabaseAuthUser();
  const presetStatusRevisionRef = useRef(0);
  const [filters, setFilters] = useState<ScannerFilterState>({ ...DEFAULT_SCANNER_FILTERS });
  const [rows, setRows] = useState<ScannerRow[]>([]);
  const [total, setTotal] = useState(0);
  const [offset, setOffset] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [loadMoreError, setLoadMoreError] = useState('');
  const [warnings, setWarnings] = useState<string[]>([]);
  // Undefined means "this scan rebuilt nothing per request", which is not the same as
  // "complete": it is the case where completeness does not apply at all.
  const [localSeries, setLocalSeries] = useState<ScannerLocalSeriesCoverage | undefined>(
    undefined,
  );
  const [updatedAt, setUpdatedAt] = useState(0);
  const [refreshNonce, setRefreshNonce] = useState(0);
  const [exportFormat, setExportFormat] = useState<ScannerExportFormat | null>(null);
  const [exportError, setExportError] = useState('');
  const [exportStatusMessage, setExportStatusMessage] = useState('');
  const [presets, setPresets] = useState<ScannerPreset[]>([]);
  const [activePresetId, setActivePresetId] = useState('');
  const [presetName, setPresetName] = useState('');
  const [presetStatus, setPresetStatus] = useState('');
  const [filterMenuOpen, setFilterMenuOpen] = useState(false);
  const [filterMenuOpener, setFilterMenuOpener] = useState<string | null>(null);
  const [filterSearch, setFilterSearch] = useState('');
  const [tableView, setTableView] = useState<ScannerTableView>('custom');
  const [editingField, setEditingField] = useState<ScannerFilterField | null>(null);
  const [editingFilterIdentity, setEditingFilterIdentity] = useState<string | null>(null);
  const [editingOperator, setEditingOperator] = useState<ScannerFilterOperator>('gte');
  const [editingValue, setEditingValue] = useState('');
  const [editingValueTo, setEditingValueTo] = useState('');
  const [editingLength, setEditingLength] = useState('');
  const [editingLength2, setEditingLength2] = useState('');
  const [editingLine, setEditingLine] = useState('');
  const [editingTimeframe, setEditingTimeframe] = useState<ScannerIndicatorTimeframe>(
    SCANNER_DEFAULT_INDICATOR_TIMEFRAME,
  );
  /** The lowest S/R Vol zone strength the chip accepts, 1-10. */
  const [editingMinStrength, setEditingMinStrength] = useState(
    String(SCANNER_VOLUME_LEVEL_STRENGTH_DEFAULT),
  );
  /**
   * The chart's own Auto Trend Lines geometry, which a new trend-line filter opens on and every
   * trend-line editor resets to.
   *
   * Read when the editor opens rather than during render: the source is this browser's layout
   * cache, so a render-time read is a hydration hazard, and opening late also picks up a change
   * made on the chart a moment ago. Null when the chart has no such study here, which the
   * editor reads as the shipped defaults.
   */
  const [editingTrendlineSeed, setEditingTrendlineSeed] =
    useState<AutomaticTrendLineOptions | null>(null);
  /**
   * The same two things for the S/R Vol study: the geometry a new zone filter opens on and resets
   * to, and the text the panel's six inputs are holding.
   *
   * The draft is text rather than numbers so a half-typed value is not clamped mid-keystroke, and
   * it lives here rather than in a child component because the zone filters share the editor every
   * other non-trend-line filter uses.
   */
  const [editingVolumeZoneSeed, setEditingVolumeZoneSeed] = useState<VolumeZoneOptions | null>(
    null,
  );
  const [editingVolumeZoneDraft, setEditingVolumeZoneDraft] = useState<VolumeZoneOptionDraft>(() =>
    volumeZoneOptionDraft(SCANNER_VOLUME_ZONE_DEFAULT_OPTIONS),
  );
  /** Collapsed unless a saved chip carries a geometry, which is numbers worth showing on sight. */
  const [volumeZoneSettingsOpen, setVolumeZoneSettingsOpen] = useState(false);
  /**
   * The VWAP filter's settings, three ways: what Reset defaults restores (the chart's own VWAP
   * when it has one), what the editor opened with, and the text the panel holds now. The one-tap
   * list applies whatever the panel holds, and its subtitle says so.
   */
  const [editingVwapSeed, setEditingVwapSeed] = useState<VwapOptionDraft>(() =>
    vwapOptionDraft(SCANNER_VWAP_DEFAULT_OPTIONS),
  );
  const [editingVwapOpening, setEditingVwapOpening] = useState<VwapOptionDraft>(() =>
    vwapOptionDraft(SCANNER_VWAP_DEFAULT_OPTIONS),
  );
  const [editingVwapDraft, setEditingVwapDraft] = useState<VwapOptionDraft>(() =>
    vwapOptionDraft(SCANNER_VWAP_DEFAULT_OPTIONS),
  );
  const [vwapSettingsOpen, setVwapSettingsOpen] = useState(false);
  const [editingTarget, setEditingTarget] = useState<ScannerFilterTarget>('value');
  const [editingTargetLength, setEditingTargetLength] = useState('');
  const [editingTargetLine, setEditingTargetLine] = useState('');
  /** Empty means the target rides the filter's own interval. */
  const [editingTargetTimeframe, setEditingTargetTimeframe] = useState('');
  const [editingManual, setEditingManual] = useState(false);
  const [presetSearch, setPresetSearch] = useState('');
  /** Empty means the chip carries no slope condition. */
  const [editingSlopeOperator, setEditingSlopeOperator] = useState('');
  const [editingSlopeLookback, setEditingSlopeLookback] = useState('');
  const [editingSlopeValue, setEditingSlopeValue] = useState('');
  const [editingSlopeValueTo, setEditingSlopeValueTo] = useState('');
  const [editingSupertrendAllTimeframes, setEditingSupertrendAllTimeframes] = useState(false);
  const [editingSupertrendAgeMode, setEditingSupertrendAgeMode] =
    useState<SupertrendAgeMode>('current');
  const [editingSupertrendAge, setEditingSupertrendAge] = useState('2');
  const [editingIndicatorId, setEditingIndicatorId] = useState('');
  const [editingWithinDays, setEditingWithinDays] = useState(
    SCANNER_PROSCRIPT_WITHIN_DAYS_DEFAULT,
  );
  /**
   * The Community library, with each study's source fingerprint alongside it.
   *
   * Null while it is still loading, which is not the same as empty: an empty library means "nobody
   * has published a study", and the editor says so rather than offering a picker with nothing in
   * it. This list is also the only place a deleted study disappears from -- see the effect below.
   */
  const [signalIndicators, setSignalIndicators] = useState<
    { id: string; title: string; hash: string }[] | null
  >(null);
  /** The library request failed, so `signalIndicators` stays null and is not still loading. */
  const [signalLibraryFailed, setSignalLibraryFailed] = useState(false);
  /**
   * The same library, readable by `applyPreset` before React re-renders with it. Read from state, a
   * preset picked between the library landing and that re-render saw null, seated its chips
   * unrepaired, and overwrote the repair the loading effect had just queued.
   */
  const signalIndicatorsRef = useRef<SignalIndicator[] | null>(null);
  const loadMoreRef = useRef<HTMLDivElement | null>(null);
  const exportControllerRef = useRef<AbortController | null>(null);
  const addFilterButtonRef = useRef<HTMLButtonElement | null>(null);
  const filterDialogRef = useRef<HTMLDivElement | null>(null);
  const filterMenuTriggerRef = useRef<HTMLButtonElement | null>(null);

  const closeFilterMenu = useCallback((restoreFocus = false) => {
    const trigger = filterMenuTriggerRef.current;
    setFilterMenuOpen(false);
    setFilterMenuOpener(null);
    setEditingField(null);
    setEditingFilterIdentity(null);
    if (restoreFocus) {
      window.requestAnimationFrame(() => {
        (trigger?.isConnected ? trigger : addFilterButtonRef.current)?.focus();
      });
    }
  }, []);

  /**
   * Filter geometry is DOM-adjacent, transient state. Keep it out of React so viewport and
   * scroll corrections do not re-render the scanner table. The fixed panel starts at a safe
   * fallback inset, then shifts or flips around the control that actually opened it.
   */
  const positionFilterDialog = useCallback(() => {
    const dialog = filterDialogRef.current;
    const trigger = filterMenuTriggerRef.current;
    // A chip cleared from inside its own checklist is gone while the menu stays open. Its detached
    // rect reads as all zeros, which would throw the menu into the viewport's corner mid-edit.
    if (!dialog || !trigger?.isConnected) return;

    const visualViewport = window.visualViewport;
    const viewportLeft = visualViewport?.offsetLeft ?? 0;
    const viewportTop = visualViewport?.offsetTop ?? 0;
    const viewportWidth = visualViewport?.width ?? document.documentElement.clientWidth;
    const viewportHeight = visualViewport?.height ?? document.documentElement.clientHeight;
    const viewportRight = viewportLeft + viewportWidth;
    const viewportBottom = viewportTop + viewportHeight;
    const viewportInset = viewportWidth <= 720 ? 12 : 20;
    const triggerGap = 6;
    const triggerRect = trigger.getBoundingClientRect();
    dialog.style.setProperty(
      '--filter-dialog-max-width',
      `${Math.max(1, viewportWidth - viewportInset * 2)}px`,
    );
    dialog.style.setProperty(
      '--filter-dialog-max-height',
      `${Math.max(1, viewportHeight - viewportInset * 2)}px`,
    );
    const dialogRect = dialog.getBoundingClientRect();
    const minLeft = viewportLeft + viewportInset;
    const minTop = viewportTop + viewportInset;
    const maxLeft = Math.max(minLeft, viewportRight - dialogRect.width - viewportInset);
    const left = Math.min(Math.max(triggerRect.left, minLeft), maxLeft);
    const spaceBelow = viewportBottom - triggerRect.bottom - triggerGap - viewportInset;
    const spaceAbove = triggerRect.top - triggerGap - minTop;
    const maxTop = Math.max(minTop, viewportBottom - dialogRect.height - viewportInset);
    const preferredTop =
      dialogRect.height <= spaceBelow || spaceBelow >= spaceAbove
        ? triggerRect.bottom + triggerGap
        : triggerRect.top - dialogRect.height - triggerGap;
    const top = Math.min(Math.max(preferredTop, minTop), maxTop);

    dialog.style.setProperty('--filter-dialog-left', `${Math.round(left)}px`);
    dialog.style.setProperty('--filter-dialog-top', `${Math.round(top)}px`);
  }, []);

  useLayoutEffect(() => {
    if (!filterMenuOpen) return;
    const dialog = filterDialogRef.current;
    const trigger = filterMenuTriggerRef.current;
    if (!dialog || !trigger) return;

    positionFilterDialog();
    const resizeObserver = new ResizeObserver(positionFilterDialog);
    const repositionOnAncestorScroll = (event: Event) => {
      if (event.target instanceof Node && dialog.contains(event.target)) return;
      positionFilterDialog();
    };
    resizeObserver.observe(dialog);
    resizeObserver.observe(trigger);
    window.addEventListener('resize', positionFilterDialog);
    window.addEventListener('scroll', repositionOnAncestorScroll, true);
    window.visualViewport?.addEventListener('resize', positionFilterDialog);
    window.visualViewport?.addEventListener('scroll', positionFilterDialog, { passive: true });
    return () => {
      resizeObserver.disconnect();
      window.removeEventListener('resize', positionFilterDialog);
      window.removeEventListener('scroll', repositionOnAncestorScroll, true);
      window.visualViewport?.removeEventListener('resize', positionFilterDialog);
      window.visualViewport?.removeEventListener('scroll', positionFilterDialog);
    };
  }, [filterMenuOpen, filterMenuOpener, positionFilterDialog]);

  useEffect(() => {
    if (!filterMenuOpen) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      closeFilterMenu(true);
    };
    document.addEventListener('keydown', closeOnEscape);
    return () => document.removeEventListener('keydown', closeOnEscape);
  }, [closeFilterMenu, filterMenuOpen]);

  useEffect(
    () => () => {
      exportControllerRef.current?.abort();
    },
    [],
  );

  useEffect(() => {
    exportControllerRef.current?.abort();
    exportControllerRef.current = null;
    setExportFormat(null);
    setExportError('');
    setExportStatusMessage('');
  }, [filters, tableView]);

  const markPresetDirty = useCallback(() => {
    if (!activePresetId) return;
    presetStatusRevisionRef.current += 1;
    setPresetStatus('Unsaved changes.');
  }, [activePresetId]);

  /**
   * Loads the Community library once, keeps only its strategies (studies that draw a buy or sell
   * marker), and keeps the chips on screen honest about them.
   *
   * What "honest" means is `repairProScriptSignalFilters`. It is called from here *and* from
   * `applyPreset`, because those are the two ways a chip and the library can meet: the library can
   * land under a screen that is already open, or a saved screen can be opened after it landed.
   * This effect only ever saw the first, and the current filters are not persisted, so every real
   * saved chip arrives through the second.
   */
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      const indicators = await fetchSharedProScriptIndicators().catch(() => null);
      if (cancelled) return;
      if (indicators === null) {
        setSignalLibraryFailed(true);
        return;
      }
      const resolved = (
        await Promise.all(
          indicators
            .filter((indicator) => isScannerStrategySource(indicator.source))
            .map(async (indicator) => {
              const hash = await proScriptIndicatorSourceHash(indicator.source);
              return hash === null ? null : { id: indicator.id, title: indicator.title, hash };
            }),
        )
      ).filter((entry): entry is { id: string; title: string; hash: string } => entry !== null);
      if (cancelled) return;
      signalIndicatorsRef.current = resolved;
      setSignalIndicators(resolved);
      // Repairs a screen that was already open when the library landed. A saved screen opened later
      // is repaired by `applyPreset`, because this effect runs once and never sees it.
      setFilters((current) => repairProScriptSignalFilters(current, resolved));
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const updateFilters = useCallback(
    (patch: Partial<ScannerFilterState>) => {
      setFilters((current) => normalizeScannerSort({ ...current, ...patch }));
      setRows([]);
      setTotal(0);
      setOffset(0);
      setLoading(true);
      setError('');
      setWarnings([]);
      setLocalSeries(undefined);
      setLoadMoreError('');
      markPresetDirty();
    },
    [markPresetDirty],
  );

  useEffect(() => {
    setPresets(loadLocalScannerPresets());
  }, []);

  useEffect(() => {
    if (!supabase || !authUser) return;
    let cancelled = false;

    const syncPresets = async () => {
      const statusRevision = presetStatusRevisionRef.current;
      const { data, error: syncError } = await supabase
        .from('scanner_presets')
        .select('id, name, definition, created_at, updated_at')
        .order('updated_at', { ascending: false })
        .limit(MAX_SCANNER_PRESETS);
      if (cancelled) return;
      if (syncError) {
        if (presetStatusRevisionRef.current === statusRevision) {
          setPresetStatus('Presets are saved locally; account sync is unavailable.');
        }
        return;
      }

      const remote = ((data ?? []) as ScannerPresetRow[]).flatMap((row): ScannerPreset[] => {
        const definition = parseScannerPresetDefinition(row.definition);
        if (!definition) return [];
        return [
          {
            id: row.id,
            name: row.name,
            filters: definition.filters,
            tableView: definition.tableView,
            createdAt: Date.parse(row.created_at),
            updatedAt: Date.parse(row.updated_at),
          },
        ];
      });
      const merged = mergeScannerPresets(loadLocalScannerPresets(), remote);
      setPresets(merged);
      persistLocalScannerPresets(merged);

      const rowsToSync = merged.map((preset) => ({
        id: preset.id,
        user_id: authUser.id,
        name: preset.name,
        definition: serializeScannerPresetDefinition(preset),
        created_at: new Date(preset.createdAt).toISOString(),
        updated_at: new Date(preset.updatedAt).toISOString(),
      }));
      if (rowsToSync.length > 0) {
        const { error: upsertError } = await supabase.from('scanner_presets').upsert(rowsToSync);
        if (!cancelled && presetStatusRevisionRef.current === statusRevision) {
          setPresetStatus(
            upsertError
              ? 'Presets are saved locally; account sync is unavailable.'
              : 'Presets synced to your account.',
          );
        }
      }
    };

    void syncPresets();
    return () => {
      cancelled = true;
    };
  }, [authUser, supabase]);

  /**
   * `AuthGate` keeps this workspace mounted behind a blur for signed-out
   * visitors, so it can show what an account buys them. That is deliberate, but
   * it used to mean every signed-out visitor paid for a full market scan they
   * could never read. Gate the fetch, not the render.
   *
   * `loading` stays true in that case on purpose: the blurred shell then reads
   * as a screener mid-scan, which is the honest impression, rather than the
   * "No assets match — broaden your range" empty state, which is not.
   */
  useEffect(() => {
    if (!authUser) return;
    const controller = new AbortController();
    const handle = window.setTimeout(async () => {
      setLoading(true);
      if (offset === 0) setError('');
      setLoadMoreError('');
      try {
        const scannerData = await fetchScannerPage(filters, offset, controller.signal);
        if (controller.signal.aborted) return;
        setRows((current) => {
          if (offset === 0) return scannerData.rows;
          const loadedIds = new Set(current.map((row) => row.id));
          return [...current, ...scannerData.rows.filter((row) => !loadedIds.has(row.id))];
        });
        setTotal(
          scannerData.rows.length < SCANNER_PAGE_SIZE
            ? Math.min(scannerData.total, offset + scannerData.rows.length)
            : scannerData.total,
        );
        setWarnings(scannerData.warnings);
        setLocalSeries(scannerData.localSeries);
        setUpdatedAt(scannerData.updatedAt);
      } catch (fetchError) {
        if (controller.signal.aborted) return;
        const message =
          fetchError instanceof Error ? fetchError.message : 'Scanner data could not be loaded.';
        if (offset === 0) {
          setRows([]);
          setTotal(0);
          setWarnings([]);
          setLocalSeries(undefined);
          setError(message);
        } else {
          setLoadMoreError(message);
        }
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }, 250);

    return () => {
      controller.abort();
      window.clearTimeout(handle);
    };
  }, [authUser, filters, offset, refreshNonce]);

  const hasMore = rows.length < total;

  useEffect(() => {
    const target = loadMoreRef.current;
    if (!target || !hasMore || loading || loadMoreError) return;

    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) setOffset(rows.length);
      },
      { rootMargin: '600px 0px' },
    );
    observer.observe(target);
    return () => observer.disconnect();
  }, [hasMore, loadMoreError, loading, rows.length]);

  const refreshScanner = useCallback(() => {
    setRows([]);
    setTotal(0);
    setOffset(0);
    setLoading(true);
    setError('');
    setWarnings([]);
    setLocalSeries(undefined);
    setLoadMoreError('');
    setRefreshNonce((value) => value + 1);
  }, []);

  const toggleAssetGroup = (group: ScannerAssetGroup) => {
    const selected = filters.assetGroups.includes(group);
    if (selected && filters.assetGroups.length === 1) return;
    updateFilters({
      assetGroups: selected
        ? filters.assetGroups.filter((value) => value !== group)
        : SCANNER_ASSET_GROUPS.filter((value) => [...filters.assetGroups, group].includes(value)),
    });
  };

  const changeIndexes = useCallback(
    (indexIds: ScannerIndexId[]) => updateFilters({ indexIds }),
    [updateFilters],
  );

  // The four handlers the results table receives are `useCallback`ed, and its
  // columns memoized, so that a keystroke anywhere else in this 42-`useState`
  // component leaves every one of its props identical and `React.memo` can skip
  // the whole table. Without that the memo is decorative.
  const changeSort = useCallback(
    (sort: ScannerSort) => {
      updateFilters({
        sort,
        direction: filters.sort === sort && filters.direction === 'desc' ? 'asc' : 'desc',
      });
    },
    [filters.direction, filters.sort, updateFilters],
  );

  const savePreset = async () => {
    const statusRevision = ++presetStatusRevisionRef.current;
    const name = presetName.trim();
    if (!name) {
      setPresetStatus('Name the preset before saving.');
      return;
    }

    const now = Date.now();
    const existing = activePresetId
      ? presets.find((preset) => preset.id === activePresetId)
      : undefined;
    const preset: ScannerPreset = {
      id: existing?.id ?? crypto.randomUUID(),
      name,
      filters: {
        ...filters,
        assetGroups: [...filters.assetGroups],
        indexIds: [...(filters.indexIds ?? [])],
        fieldFilters: (filters.fieldFilters ?? []).map((filter) => ({ ...filter })),
      },
      tableView,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    const next = mergeScannerPresets(
      presets.filter((value) => value.id !== preset.id),
      [preset],
    );
    setPresets(next);
    persistLocalScannerPresets(next);
    setActivePresetId(preset.id);
    setPresetName(preset.name);
    setPresetStatus(
      authUser
        ? 'Preset saved and syncing…'
        : 'Preset saved locally. Sign in from the chart to sync it.',
    );

    if (supabase && authUser) {
      const { error: syncError } = await supabase.from('scanner_presets').upsert({
        id: preset.id,
        user_id: authUser.id,
        name: preset.name,
        definition: serializeScannerPresetDefinition(preset),
        created_at: new Date(preset.createdAt).toISOString(),
        updated_at: new Date(preset.updatedAt).toISOString(),
      });
      if (presetStatusRevisionRef.current === statusRevision) {
        setPresetStatus(
          syncError
            ? 'Preset saved locally; account sync failed.'
            : 'Preset saved to your account.',
        );
      }
    }
  };

  const applyPreset = (presetId: string) => {
    presetStatusRevisionRef.current += 1;
    setActivePresetId(presetId);
    const preset = presets.find((value) => value.id === presetId);
    if (!preset) {
      setPresetName('');
      setPresetStatus('');
      return;
    }
    setPresetName(preset.name);
    setTableView(preset.tableView);
    // A saved screen can name a study that has been deleted or edited since it was saved, so it is
    // reconciled against the library on the way in rather than seated stale. A condition the scan
    // refuses (a value it cannot read) is dropped and named below, or every scan would fail.
    const {
      filters: migrated,
      droppedFilters,
      clearedBounds,
    } = dropUnreadableScannerFilters(
      repairProScriptSignalFilters(migrateScannerFilters(preset.filters), signalIndicatorsRef.current),
    );
    // A legacy bound is migrated into a chip, so it is named on its own only when no chip went.
    const removed = [
      ...droppedFilters.map((filter) => {
        const summary = filterSummary(filter).trim();
        // An inactive chip words no condition, so the text that could not be read is quoted.
        return isScannerFieldFilterActive(filter) || !filter.value.trim()
          ? summary
          : `${summary} "${filter.value}"`;
      }),
      ...(droppedFilters.length === 0 ? clearedBounds : []),
    ];
    setFilters({
      ...migrated,
      assetGroups: [...migrated.assetGroups],
      indexIds: [...(migrated.indexIds ?? [])],
      fieldFilters: [...(migrated.fieldFilters ?? [])],
    });
    setRows([]);
    setTotal(0);
    setOffset(0);
    setLoading(true);
    setError('');
    setWarnings([]);
    setLocalSeries(undefined);
    setLoadMoreError('');
    setPresetStatus(
      removed.length === 0
        ? `Loaded ${preset.name}.`
        : `Loaded ${preset.name}. Removed ${removed.length === 1 ? 'a condition' : `${removed.length} conditions`} the scanner cannot read: ${removed.join('; ')}.`,
    );
  };

  const deletePreset = async () => {
    if (!activePresetId) return;
    presetStatusRevisionRef.current += 1;
    const next = presets.filter((preset) => preset.id !== activePresetId);
    setPresets(next);
    persistLocalScannerPresets(next);
    const deletingId = activePresetId;
    setActivePresetId('');
    setPresetName('');
    setPresetStatus('Preset deleted.');
    if (supabase && authUser) {
      await supabase.from('scanner_presets').delete().eq('id', deletingId);
    }
  };

  const resetFilters = useCallback(() => {
    setFilters({ ...DEFAULT_SCANNER_FILTERS, assetGroups: ['stocks'] });
    setRows([]);
    setTotal(0);
    setOffset(0);
    setLoading(true);
    setError('');
    setWarnings([]);
    setLocalSeries(undefined);
    setLoadMoreError('');
    markPresetDirty();
    closeFilterMenu(false);
  }, [closeFilterMenu, markPresetDirty]);

  const changeTableView = (view: ScannerTableView) => {
    if (view === tableView) return;
    setTableView(view);
    markPresetDirty();
  };

  const openChart = useCallback((row: ScannerRow) => {
    window.location.assign(`/?symbol=${encodeURIComponent(row.id)}`);
  }, []);

  const retryLoadMore = useCallback(() => setRefreshNonce((value) => value + 1), []);

  const activeFieldFilters = filters.fieldFilters ?? [];
  const strategiesOnly = filterMenuOpener === STRATEGIES_OPENER;
  /** The Strategies control opens the panel on the strategies group alone. */
  const catalogGroups = strategiesOnly
    ? FILTER_CATALOG.filter((category) => category.fields.some(isScannerProScriptSignalField))
    : FILTER_CATALOG;
  const appliedStrategyIds = activeFieldFilters.flatMap((filter) =>
    isScannerProScriptSignalField(filter.field) && filter.indicatorId ? [filter.indicatorId] : [],
  );
  const openFilterEditor = (field: ScannerFilterField, filterIdentity?: string) => {
    const existing = filterIdentity
      ? activeFieldFilters.find((filter) => scannerFilterIdentity(filter) === filterIdentity)
      : isScannerMacdDivergenceField(field) ||
          isScannerCandlestickPatternField(field) ||
          isScannerProScriptSignalField(field) ||
          isScannerMultiTimeframeLevelField(field) ||
          isScannerTrendlineLevelField(field) ||
          // Another window is another condition, so the catalog row adds a chip.
          isScannerPriceRangeField(field)
        ? undefined
        : activeFieldFilters.find((filter) => filter.field === field);
    setEditingField(field);
    setEditingFilterIdentity(existing ? scannerFilterIdentity(existing) : null);
    // Read for a saved chip too: it does not take the chart's geometry, but "Reset defaults"
    // inside it means the same thing it means anywhere else on this screen.
    setEditingTrendlineSeed(
      isScannerTrendlineLevelField(field)
        ? (readChartAutomaticTrendLineOptions(authUser?.id ?? null) ??
          SCANNER_TRENDLINE_DEFAULT_OPTIONS)
        : null,
    );
    // The field's own list decides the opening condition, so a field that offers no "or equal"
    // (ATR %) does not open on one the select cannot show.
    const fieldOperators = scannerFilterOperatorsFor(field);
    setEditingOperator(
      existing?.operator ??
        (isScannerTrendlineLevelField(field)
          ? 'near'
          : isScannerPriceRangeField(field)
            ? PRICE_RANGE_DEFAULT_OPERATOR
            : isScannerCrossField(field)
              ? 'is'
              : COMPARABLE_FILTERS.has(field)
                ? fieldOperators.includes('gte')
                  ? 'gte'
                  : (fieldOperators[0] ?? 'gt')
                : 'is'),
    );
    setEditingValue(
      existing?.value ??
        (isScannerTrendlineLevelField(field)
          ? '1'
          : isScannerMacdDivergenceField(field) || isScannerProScriptSignalField(field)
            ? 'buy'
            : isScannerCrossField(field) || isScannerSupertrendField(field)
              ? 'up'
              : ''),
    );
    setEditingValueTo(existing?.valueTo ?? '');
    setPresetSearch('');
    const length = isScannerIndicatorField(field)
      ? (existing?.length ?? SCANNER_INDICATOR_DEFAULT_LENGTH[field])
      : '';
    if (isScannerProScriptSignalField(field)) {
      setEditingLength('');
      setEditingLength2('');
      setEditingLine('');
      setEditingTimeframe(
        (existing?.timeframe as ScannerIndicatorTimeframe | undefined) ??
          SCANNER_DEFAULT_INDICATOR_TIMEFRAME,
      );
      // A saved chip reopens on the study it named; a new one opens on the only published study
      // when there is exactly one, and on nothing when there is a choice to make.
      setEditingIndicatorId(
        existing?.indicatorId ??
          (signalIndicators?.length === 1 ? signalIndicators[0].id : ''),
      );
      setEditingWithinDays(existing?.withinDays ?? SCANNER_PROSCRIPT_WITHIN_DAYS_DEFAULT);
    } else if (isScannerMacdDivergenceField(field) || isScannerSupertrendField(field)) {
      setEditingLength('');
      setEditingLength2('');
      setEditingLine('');
      setEditingTimeframe(
        (existing?.timeframe as ScannerIndicatorTimeframe | undefined) ??
          SCANNER_DEFAULT_INDICATOR_TIMEFRAME,
      );
    } else if (isScannerIndicatorField(field)) {
      setEditingLength(length);
      // A new Bollinger Bands condition opens on Basis, as the reference does. A saved chip with
      // no line still reads the default plot, so only a new one takes Basis.
      setEditingLine(
        existing
          ? (existing.line ?? scannerIndicatorDefaultLine(field) ?? '')
          : field === 'bollingerBands'
            ? 'basis'
            : (scannerIndicatorDefaultLine(field) ?? ''),
      );
      setEditingLength2(
        isScannerCrossField(field) ? (existing?.length2 ?? SCANNER_CROSS_DEFAULT_SLOW_LENGTH) : '',
      );
      setEditingTimeframe(
        (existing?.timeframe as ScannerIndicatorTimeframe | undefined) ??
          SCANNER_DEFAULT_INDICATOR_TIMEFRAME,
      );
      if (field === 'vwap') {
        // Read for a saved chip too: it keeps its own settings, but "Reset defaults" inside it
        // means the chart's VWAP, as it does for a new chip.
        const seed = vwapOptionDraft(
          readChartVwapOptions(authUser?.id ?? null) ?? SCANNER_VWAP_DEFAULT_OPTIONS,
        );
        const opening = existing
          ? vwapOptionDraft(parseScannerVwapOptions(existing.vwapOptions) ?? undefined)
          : seed;
        setEditingVwapSeed(seed);
        setEditingVwapOpening(opening);
        setEditingVwapDraft(opening);
        setVwapSettingsOpen(Boolean(existing && !isDefaultVwapOptions(existing.vwapOptions)));
      }
    } else if (isScannerBreakLevelField(field)) {
      setEditingLine('');
      // The pivot geometry: Left Bars and Right Bars, on the indicator's own defaults.
      setEditingLength(existing?.length ?? SCANNER_PIVOT_BARS_DEFAULT);
      setEditingLength2(existing?.length2 ?? SCANNER_PIVOT_BARS_DEFAULT);
      setEditingTimeframe(
        (existing?.timeframe as ScannerIndicatorTimeframe | undefined) ??
          SCANNER_DEFAULT_INDICATOR_TIMEFRAME,
      );
    } else if (isScannerMultiTimeframeLevelField(field)) {
      setEditingLength(existing?.length ?? SCANNER_MULTI_TIMEFRAME_PERIOD_DEFAULT);
      setEditingLength2('');
      setEditingLine('');
      setEditingTimeframe(
        existing ? scannerLevelTimeframe(existing) : SCANNER_DEFAULT_INDICATOR_TIMEFRAME,
      );
    } else if (isScannerExtremeDistanceField(field)) {
      // The window is the only parameter, and it is not a timeframe: these are wall-clock
      // windows, so the scan's own interval never changes what "52 weeks" measures.
      setEditingLength(existing?.length ?? SCANNER_DEFAULT_EXTREME_PERIOD);
      setEditingLength2('');
      setEditingLine('');
      setEditingTimeframe(SCANNER_DEFAULT_INDICATOR_TIMEFRAME);
    } else if (isScannerPriceRangeField(field)) {
      // A saved chip reopens on the window it screens, which a chip naming none reads as 52
      // weeks; a new one opens on a month.
      setEditingLength(existing ? scannerExtremePeriodOf(existing) : PRICE_RANGE_DEFAULT_PERIOD);
      setEditingLength2('');
      setEditingLine('');
      setEditingTimeframe(SCANNER_DEFAULT_INDICATOR_TIMEFRAME);
    } else if (isScannerVolumeLevelField(field) || isScannerTrendlineLevelField(field)) {
      // Trend-line geometry is edited in its dedicated draft editor.
      setEditingLength('');
      setEditingLength2('');
      setEditingLine('');
      setEditingTimeframe(
        (existing?.timeframe as ScannerIndicatorTimeframe | undefined) ??
          SCANNER_DEFAULT_INDICATOR_TIMEFRAME,
      );
      // A chip saved against the old tier floor reopens on the strength that floor stood for.
      setEditingMinStrength(
        String(
          existing && isScannerVolumeLevelField(field)
            ? scannerVolumeLevelStrengthFloor(existing)
            : SCANNER_VOLUME_LEVEL_STRENGTH_DEFAULT,
        ),
      );
      // Read for a saved chip too: it does not take the chart's geometry, but "Reset defaults"
      // inside the panel means the same thing it means anywhere else on this screen.
      const zoneSeed = isScannerVolumeLevelField(field)
        ? (readChartVolumeZoneOptions(authUser?.id ?? null) ?? SCANNER_VOLUME_ZONE_DEFAULT_OPTIONS)
        : null;
      setEditingVolumeZoneSeed(zoneSeed);
      setEditingVolumeZoneDraft(
        volumeZoneOptionDraft(
          existing && isScannerVolumeLevelField(field)
            ? (existing.volumeZoneOptions ?? VOLUME_SUPPORT_RESISTANCE_DEFAULTS)
            : (zoneSeed ?? undefined),
        ),
      );
      setVolumeZoneSettingsOpen(
        Boolean(existing && isScannerVolumeLevelField(field) && existing.volumeZoneOptions),
      );
    } else {
      setEditingLength('');
      setEditingLength2('');
      setEditingLine('');
      // Change % and Gap % are the plain fields with a timeframe; every other field stays daily-only.
      setEditingTimeframe(
        isScannerTimeframePercentField(field)
          ? ((existing?.timeframe as ScannerIndicatorTimeframe | undefined) ??
              SCANNER_DEFAULT_INDICATOR_TIMEFRAME)
          : SCANNER_DEFAULT_INDICATOR_TIMEFRAME,
      );
    }
    setEditingSlopeOperator(isScannerSlopeField(field) ? (existing?.slopeOperator ?? '') : '');
    setEditingSlopeLookback(existing?.slopeLookback ?? '');
    setEditingSlopeValue(existing?.slopeValue ?? '');
    setEditingSlopeValueTo(existing?.slopeValueTo ?? '');
    setEditingSupertrendAllTimeframes(existing?.allTimeframes === true);
    setEditingSupertrendAgeMode(
      existing?.trendAge === undefined ? 'current' : existing.trendAge === '1' ? 'first' : 'exact',
    );
    setEditingSupertrendAge(
      existing?.trendAge && existing.trendAge !== '1' ? existing.trendAge : '2',
    );
    const target = existing?.target ?? 'value';
    setEditingTarget(isScannerComparableIndicatorField(field) ? target : 'value');
    setEditingTargetLength(existing?.targetLength ?? scannerTargetDefaultLength(target) ?? '');
    setEditingTargetLine(existing?.targetLine ?? scannerTargetDefaultLine(target) ?? '');
    setEditingTargetTimeframe(existing?.targetTimeframe ?? '');
    const availablePresets: FilterPreset[] =
      field === 'vwap'
        ? [...VWAP_PRESETS]
        : isScannerMovingAverageField(field)
          ? movingAveragePresets(field, length)
          : field === 'bollingerBands'
            ? bollingerBandsPresets(length)
            : (contextualFilterPresetSet(field)?.presets ?? []);
    // A VWAP chip saved before the plots existed names none, and screens the average.
    const presetMatchingFilter =
      existing && field === 'vwap' ? vwapPresetMatchingFilter(existing) : existing;
    // Every available subject preset stays reachable from the catalog. Fields without presets and
    // existing custom conditions open directly in the manual editor.
    setEditingManual(
      availablePresets.length === 0 ||
        (existing !== undefined &&
          isScannerTrendlineLevelField(field) &&
          showsCustomTrendlineGeometry(existing)) ||
        // A chip carrying geometry has numbers behind it that the one-tap list cannot show, so it
        // reopens where they are readable -- even when its condition happens to match a preset.
        (existing !== undefined &&
          isScannerVolumeLevelField(field) &&
          showsCustomVolumeZoneGeometry(existing)) ||
        (presetMatchingFilter !== undefined &&
          !matchingPresetId(presetMatchingFilter, availablePresets)),
    );
  };

  /** A strategy row opens a new Strategy signal chip already set to that strategy. */
  const openStrategyEditor = (strategyId: string) => {
    openFilterEditor('proscriptSignal');
    setEditingIndicatorId(strategyId);
  };

  /**
   * Opens the filter panel on a list -- the whole catalog from Add filter, or only the strategies
   * from the Strategies control -- or closes it when the same control opened it.
   */
  const toggleFilterList = (opener: string, trigger: HTMLButtonElement) => {
    if (filterMenuOpen && filterMenuOpener === opener) {
      closeFilterMenu(false);
      return;
    }
    filterMenuTriggerRef.current = trigger;
    setFilterMenuOpen(true);
    setFilterMenuOpener(opener);
    setEditingField(null);
    setEditingFilterIdentity(null);
    setFilterSearch('');
  };

  /**
   * The slope half of the filter being edited, or null when the editor carries none. Daily
   * closes are the history behind it, so it only rides on a 1D moving average.
   */
  const editingSlope = (
    field: ScannerFilterField,
  ): Pick<
    ScannerFieldFilter,
    'slopeOperator' | 'slopeLookback' | 'slopeValue' | 'slopeValueTo'
  > | null => {
    const lookback = editingSlopeLookback.trim();
    const operator = editingSlopeOperator as ScannerFilterOperator;
    if (
      !isScannerSlopeField(field) ||
      editingTimeframe !== SCANNER_DEFAULT_INDICATOR_TIMEFRAME ||
      !editingSlopeOperator ||
      parseScannerSlopeLookback(lookback) === null
    )
      return null;
    if (!isScannerPercentOperator(operator)) {
      return { slopeOperator: operator, slopeLookback: lookback };
    }
    const slopeValue = editingSlopeValue.trim();
    if (parseScannerNumber(slopeValue) === null) return null;
    const slopeValueTo = editingSlopeValueTo.trim();
    if (slopeValueTo && parseScannerNumber(slopeValueTo) === null) return null;
    return {
      slopeOperator: operator,
      slopeLookback: lookback,
      slopeValue,
      ...(slopeValueTo ? { slopeValueTo } : {}),
    };
  };

  /** Switching the slope condition keeps it valid: only the bands carry percentage bounds. */
  const changeEditingSlopeOperator = (operator: string) => {
    setEditingSlopeOperator(operator);
    setEditingSlopeValue('');
    setEditingSlopeValueTo('');
    if (operator && !editingSlopeLookback.trim()) setEditingSlopeLookback('10');
  };

  const commitFieldFilter = (nextFilter: ScannerFieldFilter) => {
    if (!editingField) return;
    const nextIdentity = scannerFilterIdentity(nextFilter);
    const remainingFilters = activeFieldFilters.filter((filter) => {
      const identity = scannerFilterIdentity(filter);
      if (editingFilterIdentity) return identity !== editingFilterIdentity;
      if (
        isScannerMacdDivergenceField(editingField) ||
        isScannerProScriptSignalField(editingField) ||
        isScannerExtremeDistanceField(editingField) ||
        isScannerPriceRangeField(editingField) ||
        isScannerMultiTimeframeLevelField(editingField) ||
        isScannerTrendlineLevelField(editingField)
      )
        return true;
      return filter.field !== editingField;
    });
    updateFilters({
      fieldFilters: [
        ...remainingFilters.filter((filter) => scannerFilterIdentity(filter) !== nextIdentity),
        nextFilter,
      ],
    });
    closeFilterMenu(true);
  };

  const applyFieldFilter = (overrides?: Partial<ScannerFieldFilter>) => {
    if (!editingField) return;
    const operator = overrides?.operator ?? editingOperator;
    const target = overrides?.target ?? editingTarget;
    const comparableIndicator = isScannerComparableIndicatorField(editingField);
    const comparesSeries = comparableIndicator && target !== 'value';
    // A quantity is stored compactly, so the chip reads "1B" even when Apply beats the blur.
    const writeValue = (text: string) =>
      isCompactQuantityField(editingField) ? compactScannerNumber(text) : text;
    const value = writeValue((overrides?.value ?? editingValue).trim());
    const valueTo = writeValue((overrides?.valueTo ?? editingValueTo).trim());
    // Trend-line touch and cross events carry no typed number.
    const trendlineCross =
      isScannerTrendlineLevelField(editingField) &&
      (isScannerCrossOperator(operator) || operator === 'touches');
    const needsValue =
      operator !== 'missing' &&
      !trendlineCross &&
      (!comparesSeries || isScannerPercentOperator(operator));
    const slope = editingSlope(editingField);
    // A slope can carry the chip on its own, so the main condition may stay empty.
    if (needsValue && !value && !slope) return;
    // The same check that disables Apply: unreadable text would be applied and then ignored.
    if (
      needsValue &&
      !isScannerMultiTimeframeLevelField(editingField) &&
      scannerValueError(editingField, operator, value, valueTo) !== null
    )
      return;
    if (isScannerCrossField(editingField) && editingLength === editingLength2) return;
    // A preset names its own plot, so the band check reads the line being applied.
    const vwapLine = overrides?.line || editingLine || scannerIndicatorDefaultLine('vwap');
    if (editingField === 'vwap' && vwapDraftError(editingVwapDraft, vwapLine) !== null) return;
    const vwapOptions =
      editingField === 'vwap' ? vwapOptionsFromDraft(editingVwapDraft, vwapLine) : undefined;
    if (
      isScannerBreakLevelField(editingField) &&
      (parseScannerPivotBars(editingLength) === null ||
        parseScannerPivotBars(editingLength2) === null)
    )
      return;
    if (
      isScannerMultiTimeframeLevelField(editingField) &&
      (editingMultiTimeframePeriodIncomplete || editingMultiTimeframeValueIncomplete)
    )
      return;
    const supertrendAge =
      editingSupertrendAgeMode === 'first'
        ? '1'
        : editingSupertrendAgeMode === 'exact'
          ? editingSupertrendAge.trim()
          : undefined;
    if (
      isScannerSupertrendField(editingField) &&
      (!['up', 'down'].includes(value) ||
        (supertrendAge !== undefined && parseScannerSupertrendAge(supertrendAge) === null) ||
        (editingSupertrendAllTimeframes && supertrendAge !== undefined))
    )
      return;
    if (
      isScannerMacdDivergenceField(editingField) &&
      !SCANNER_MACD_DIVERGENCE_SIGNALS.includes(value as 'buy' | 'sell')
    )
      return;
    const editingIndicator = signalIndicators?.find((entry) => entry.id === editingIndicatorId);
    if (
      isScannerProScriptSignalField(editingField) &&
      (!SCANNER_PROSCRIPT_SIGNALS.includes(value as 'buy' | 'sell') ||
        editingIndicator === undefined ||
        parseScannerProScriptWithinDays(editingWithinDays.trim()) === null)
    )
      return;
    const keepsSecondBound = isScannerPercentOperator(operator) || isScannerRangeOperator(operator);
    const nextFilter: ScannerFieldFilter = {
      field: editingField,
      operator,
      value: needsValue ? value : '',
      ...(isScannerProScriptSignalField(editingField)
        ? {
            timeframe: editingTimeframe,
            indicatorId: editingIndicator!.id,
            // Read off the library rather than off the chip: committing an edit is exactly when a
            // chip saved against an older source should pick up the current one.
            indicatorHash: editingIndicator!.hash,
            withinDays: editingWithinDays.trim(),
          }
        : isScannerMacdDivergenceField(editingField)
        ? { timeframe: editingTimeframe }
        : isScannerSupertrendField(editingField)
          ? editingSupertrendAllTimeframes
            ? { allTimeframes: true as const }
            : {
                timeframe: editingTimeframe,
                ...(supertrendAge !== undefined ? { trendAge: supertrendAge } : {}),
              }
        : isScannerIndicatorField(editingField)
          ? {
              ...(editingLength ? { length: editingLength } : {}),
              ...(SCANNER_INDICATOR_LINES[editingField]
                ? {
                    line:
                      overrides?.line || editingLine || scannerIndicatorDefaultLine(editingField),
                  }
                : {}),
              ...(isScannerCrossField(editingField) && editingLength2
                ? { length2: editingLength2 }
                : {}),
              timeframe: editingTimeframe,
              // Absent for TradingView's defaults, so such a chip keeps the shape it always had.
              ...(vwapOptions ? { vwapOptions } : {}),
            }
          : {}),
      // S/R Breaks carries its pivot geometry; every local level family carries timeframe.
      ...(isScannerBreakLevelField(editingField)
        ? { length: editingLength, length2: editingLength2, timeframe: editingTimeframe }
        : isScannerMultiTimeframeLevelField(editingField)
          ? { length: editingLength.trim(), timeframe: editingTimeframe }
          : isScannerVolumeLevelField(editingField)
            ? // A zone is derived from all three timeframes at once, so the chip has no
              // timeframe left to carry -- only how strong a zone it will accept, and the study
              // geometry behind it when that is not the shipped one.
              {
                minStrength: editingMinStrength,
                ...(editingVolumeZoneOptions
                  ? { volumeZoneOptions: editingVolumeZoneOptions }
                  : {}),
              }
            : isScannerTrendlineLevelField(editingField)
            ? {
                timeframe: editingTimeframe,
                ...(editingTrendlineOptions
                  ? { trendlineOptions: editingTrendlineOptions }
                  : {}),
              }
            : // Change % and Gap % keep the no-timeframe shape on the default daily interval.
              isScannerTimeframePercentField(editingField) &&
                editingTimeframe !== SCANNER_DEFAULT_INDICATOR_TIMEFRAME
              ? { timeframe: editingTimeframe }
              : isScannerExtremeDistanceField(editingField)
                ? { length: editingLength || SCANNER_DEFAULT_EXTREME_PERIOD }
                : {}),
      ...(comparesSeries
        ? {
            target,
            ...(SCANNER_TARGET_LENGTHS[target]
              ? {
                  targetLength:
                    overrides?.targetLength ||
                    editingTargetLength ||
                    scannerTargetDefaultLength(target),
                }
              : {}),
            ...(SCANNER_TARGET_LINES[target]
              ? {
                  targetLine:
                    overrides?.targetLine || editingTargetLine || scannerTargetDefaultLine(target),
                }
              : {}),
            // Only written when the target sits on its own interval, so the common
            // same-interval comparison keeps the shape every saved preset already has.
            ...(() => {
              const targetTimeframe = overrides?.targetTimeframe ?? editingTargetTimeframe;
              return isScannerIndicatorTarget(target) && targetTimeframe
                ? { targetTimeframe }
                : {};
            })(),
          }
        : {}),
      ...(keepsSecondBound && valueTo ? { valueTo } : {}),
      ...(slope ?? {}),
    };
    if (isScannerExtremeDistanceField(nextFilter.field) && !isScannerFieldFilterActive(nextFilter))
      return;
    commitFieldFilter(nextFilter);
  };

  /** Switching condition keeps the filter valid: crosses and % need a series to compare to. */
  const changeEditingOperator = (operator: ScannerFilterOperator) => {
    setEditingOperator(operator);
    // Only a comparable indicator crosses another series; a trend line is its own target, and an
    // oscillator crosses a typed level, so neither of those needs one either.
    const needsSeries =
      editingField !== null &&
      isScannerComparableIndicatorField(editingField) &&
      (isScannerPercentOperator(operator) ||
        (isScannerCrossOperator(operator) && !isScannerConstantCrossField(editingField)));
    if (needsSeries && editingTarget === 'value') {
      // Price is what a moving average is nearly always measured against, but a field with a
      // narrow list may not offer it, so fall back to whatever series that field does have
      // rather than to a target it never offers.
      const fieldTargets = scannerFilterTargetsFor(editingField!);
      changeEditingTarget(
        fieldTargets.includes('price')
          ? 'price'
          : (fieldTargets.find((target) => target !== 'value') ?? 'price'),
      );
    }
    if (isScannerRangeOperator(operator) && editingTarget !== 'value') changeEditingTarget('value');
    // The percentage bounds are typed, so a value carried over from another condition
    // (a price, a raw indicator level) would read as a nonsense percentage.
    if (isScannerPercentOperator(operator)) {
      setEditingValue('');
      setEditingValueTo('');
    }
  };

  /** The slope reads daily bars, so leaving the daily timeframe drops it. */
  const changeEditingTimeframe = (timeframe: ScannerIndicatorTimeframe) => {
    setEditingTimeframe(timeframe);
    if (timeframe !== SCANNER_DEFAULT_INDICATOR_TIMEFRAME) changeEditingSlopeOperator('');
  };

  const changeEditingTarget = (target: ScannerFilterTarget) => {
    setEditingTarget(target);
    setEditingTargetLength(scannerTargetDefaultLength(target) ?? '');
    setEditingTargetLine(scannerTargetDefaultLine(target) ?? '');
    // A fresh target starts on the filter's own interval; empty is what says "the same one".
    setEditingTargetTimeframe('');
  };

  const applyFilterPreset = (preset: FilterPreset) => {
    setEditingOperator(preset.filter.operator);
    setEditingLine(preset.filter.line ?? editingLine);
    const target = preset.filter.target ?? 'value';
    const targetLength = preset.filter.targetLength ?? scannerTargetDefaultLength(target) ?? '';
    const targetLine = preset.filter.targetLine ?? scannerTargetDefaultLine(target) ?? '';
    const targetTimeframe = preset.filter.targetTimeframe ?? '';
    setEditingTarget(target);
    setEditingTargetLength(targetLength);
    setEditingTargetLine(targetLine);
    setEditingTargetTimeframe(targetTimeframe);
    setEditingValue(preset.filter.value ?? '');
    setEditingValueTo(preset.filter.valueTo ?? '');
    // The bounds and the target are passed too: a preset must not inherit a To or a target left
    // in the manual editor, which this render's state still holds.
    applyFieldFilter({
      ...preset.filter,
      value: preset.filter.value ?? '',
      valueTo: preset.filter.valueTo ?? '',
      target,
      targetLength,
      targetLine,
      targetTimeframe,
    });
  };

  const handleFilterCustomize = () => {
    if (editingField && isScannerNewExtremeField(editingField)) {
      setEditingLength(editingValue || SCANNER_DEFAULT_EXTREME_PERIOD);
      setEditingField(editingField === 'newHigh' ? 'percentOffHigh' : 'percentAboveLow');
      setEditingOperator('gte');
      setEditingValue('');
      setEditingValueTo('');
    }
    setEditingManual(true);
  };

  const handleFilterBack = () => {
    if (editingField && isScannerExtremeDistanceField(editingField)) {
      setEditingField(newExtremeFieldForDistance(editingField));
      setEditingValue(editingLength || SCANNER_DEFAULT_EXTREME_PERIOD);
      setEditingValueTo('');
      setEditingOperator('is');
      setPresetSearch('');
      setEditingManual(false);
    } else if (hasPresetList && editingManual) {
      // The one-tap list applies the settings the panel holds, so a multiplier left unreadable
      // goes back to the one the editor opened with rather than blocking every band preset.
      if (
        editingField === 'vwap' &&
        parseVwapBandMultiplier(editingVwapDraft.bandMultiplier) === null
      ) {
        setEditingVwapDraft((current) => ({
          ...current,
          bandMultiplier: editingVwapOpening.bandMultiplier,
        }));
      }
      setEditingManual(false);
    } else {
      setEditingField(null);
      setEditingFilterIdentity(null);
    }
  };

  const removeFieldFilter = (field: ScannerFilterField, filterIdentity?: string) => {
    updateFilters({
      fieldFilters: activeFieldFilters.filter((filter) =>
        filterIdentity ? scannerFilterIdentity(filter) !== filterIdentity : filter.field !== field,
      ),
    });
    if (editingField === field && (!filterIdentity || editingFilterIdentity === filterIdentity)) {
      setEditingField(null);
      setEditingFilterIdentity(null);
    }
  };

  const filterSummary = (filter: ScannerFieldFilter) => {
    if (isScannerCandlestickPatternField(filter.field)) return candlestickFilterSummary(filter);
    const checklistSpec = CHECKLIST_FILTER_SPECS[filter.field];
    if (checklistSpec && filter.values !== undefined) {
      return checklistFilterSummary(checklistSpec, filter);
    }
    if (
      isScannerTrendlineLevelField(filter.field) &&
      (filter.operator === 'near' ||
        filter.operator === 'touches' ||
        showsCustomTrendlineGeometry(filter))
    ) {
      return `${FILTER_RAIL_LABELS[filter.field]} · ${trendlineFilterSummary(filter)}`;
    }
    if (isScannerProScriptSignalField(filter.field)) {
      const timeframe =
        (filter.timeframe as ScannerIndicatorTimeframe | undefined) ??
        SCANNER_DEFAULT_INDICATOR_TIMEFRAME;
      // The study's own title, because that is what the person picked. Falling back to the id keeps
      // a chip readable while the library is still loading rather than blanking the name.
      const title =
        signalIndicators?.find((entry) => entry.id === filter.indicatorId)?.title ??
        filter.indicatorId ??
        '';
      const signal =
        PROSCRIPT_SIGNAL_LABELS[filter.value as keyof typeof PROSCRIPT_SIGNAL_LABELS] ??
        filter.value;
      const days = filter.withinDays ?? SCANNER_PROSCRIPT_WITHIN_DAYS_DEFAULT;
      return `${title} ${INDICATOR_TIMEFRAME_SUMMARIES[timeframe]} · ${signal} · last ${days} day${days === '1' ? '' : 's'}`;
    }
    if (isScannerMacdDivergenceField(filter.field)) {
      const timeframe =
        (filter.timeframe as ScannerIndicatorTimeframe | undefined) ??
        SCANNER_DEFAULT_INDICATOR_TIMEFRAME;
      const signal =
        MACD_DIVERGENCE_SIGNAL_LABELS[
          filter.value as keyof typeof MACD_DIVERGENCE_SIGNAL_LABELS
        ] ?? filter.value;
      return `${FILTER_LABELS[filter.field]} ${INDICATOR_TIMEFRAME_SUMMARIES[timeframe]} · ${signal}`;
    }
    if (isScannerSupertrendField(filter.field)) {
      const scope = filter.allTimeframes
        ? 'all timeframes'
        : INDICATOR_TIMEFRAME_SUMMARIES[
            (filter.timeframe as ScannerIndicatorTimeframe | undefined) ??
              SCANNER_DEFAULT_INDICATOR_TIMEFRAME
          ];
      const age =
        filter.trendAge === undefined
          ? filter.allTimeframes
            ? ''
            : ' · current trend'
          : filter.trendAge === '1'
            ? ' · first candle'
            : ` · ${filter.trendAge} candles since flip`;
      return `Supertrend ${scope} ${filter.value}${age}`;
    }
    if (isScannerCrossField(filter.field)) {
      const fastLength = filter.length ?? SCANNER_INDICATOR_DEFAULT_LENGTH[filter.field];
      const slowLength = filter.length2 ?? SCANNER_CROSS_DEFAULT_SLOW_LENGTH;
      const timeframe =
        (filter.timeframe as ScannerIndicatorTimeframe | undefined) ??
        SCANNER_DEFAULT_INDICATOR_TIMEFRAME;
      const direction =
        CROSS_DIRECTION_LABELS[filter.value as keyof typeof CROSS_DIRECTION_LABELS] ?? filter.value;
      return `${INDICATOR_SHORT_LABELS[filter.field]} ${fastLength}/${slowLength} ${INDICATOR_TIMEFRAME_SUMMARIES[timeframe]} ${direction.toLocaleLowerCase()}`;
    }
    if (isScannerNewExtremeField(filter.field)) {
      return `${FILTER_LABELS[filter.field]} ${extremePeriodLabel(filter.value)}`;
    }
    if (isScannerExtremeDistanceField(filter.field)) return extremeFilterSummary(filter);
    if (isScannerPriceRangeField(filter.field)) return priceRangeFilterSummary(filter);
    const label = FILTER_RAIL_LABELS[filter.field] ?? FILTER_LABELS[filter.field];
    if (filter.operator === 'missing') return `${label} no rating`;
    if (filter.field === 'analystRating') {
      const ratingPreset = contextualFilterPresetSet('analystRating')?.presets.find(
        (preset) => matchingPresetId(filter, [preset]) !== null,
      );
      if (ratingPreset) return `${label} ${ratingPreset.title}`;
    }
    const target = filter.target ?? 'value';
    // A slope can stand alone, and then there is no main condition to word.
    const suffix = !isScannerFieldFilterActive(filter)
      ? ''
      : target !== 'value'
        ? isScannerPercentOperator(filter.operator)
          ? `${filter.operator === 'abovePercent' ? 'above' : 'below'} ${targetSummary(filter)} by ${percentSummary(filter)}`
          : `${operatorLabel(filter.operator, true).toLocaleLowerCase()} ${targetSummary(filter)}`
        : // A trend-line cross has no number, so wording it as one would leave a dangling value.
          isScannerTrendlineLevelField(filter.field) && isScannerCrossOperator(filter.operator)
          ? operatorLabel(filter.operator, false).toLocaleLowerCase()
          : isScannerRangeOperator(filter.operator)
            ? `${filter.operator === 'outside' ? 'outside ' : ''}${filter.value}–${filter.valueTo ?? ''}`
            : `${operatorLabel(filter.operator, isScannerComparableIndicatorField(filter.field)).toLocaleLowerCase()} ${filter.value}`;
    if (filter.field === 'vwap') {
      const timeframe =
        (filter.timeframe as ScannerIndicatorTimeframe | undefined) ??
        SCANNER_DEFAULT_INDICATOR_TIMEFRAME;
      return [vwapFilterSubject(filter), INDICATOR_TIMEFRAME_SUMMARIES[timeframe], suffix]
        .filter(Boolean)
        .join(' ');
    }
    if (isScannerIndicatorField(filter.field)) {
      const length = filter.length ?? SCANNER_INDICATOR_DEFAULT_LENGTH[filter.field];
      const line = filter.line
        ? (TARGET_LINE_SUMMARY_LABELS[filter.line] ??
          (TARGET_LINE_LABELS[filter.line] ?? filter.line).toLocaleLowerCase())
        : '';
      const timeframe =
        (filter.timeframe as ScannerIndicatorTimeframe | undefined) ??
        SCANNER_DEFAULT_INDICATOR_TIMEFRAME;
      return [
        INDICATOR_SHORT_LABELS[filter.field],
        length,
        line,
        INDICATOR_TIMEFRAME_SUMMARIES[timeframe],
        suffix,
        slopeSummary(filter),
      ]
        .filter(Boolean)
        .join(' ');
    }
    if (isScannerLevelField(filter.field)) {
      return [
        label,
        levelParametersSummary(filter),
        isScannerVolumeLevelField(filter.field)
          ? volumeLevelStrengthSummary(filter)
          : INDICATOR_TIMEFRAME_SUMMARIES[scannerLevelTimeframe(filter)],
        suffix,
      ]
        .filter(Boolean)
        .join(' ');
    }
    if (isScannerTimeframePercentField(filter.field)) {
      const percentTimeframe = filter.timeframe as ScannerIndicatorTimeframe | undefined;
      return [
        label,
        percentTimeframe && percentTimeframe !== SCANNER_DEFAULT_INDICATOR_TIMEFRAME
          ? INDICATOR_TIMEFRAME_SUMMARIES[percentTimeframe]
          : '',
        suffix,
      ]
        .filter(Boolean)
        .join(' ');
    }
    return `${label} ${suffix}`;
  };

  const activePresetName = presets.find((preset) => preset.id === activePresetId)?.name;
  /**
   * A scan for "close to breaking out" is worth little without the distance next to the
   * symbol, and the value is parameterized by the chip's pivot bars, so each active S/R
   * filter contributes its own column to the custom view.
   */
  const tableColumns = useMemo(() => {
    const levelColumns: ScannerTableColumn[] = activeFieldFilters
      .filter(isScannerLevelFilterActive)
      .flatMap((filter): ScannerTableColumn[] => {
        const timeframe = isScannerVolumeLevelField(filter.field)
          ? volumeLevelStrengthSummary(filter)
          : INDICATOR_TIMEFRAME_SUMMARIES[scannerLevelTimeframe(filter)];
        const distance: ScannerTableColumn = {
          key: filter.field as ScannerLevelField,
          label: FILTER_RAIL_LABELS[filter.field] ?? FILTER_LABELS[filter.field],
          sublabel: [levelParametersSummary(filter), timeframe].filter(Boolean).join(' '),
          format: 'percent' as const,
          numeric: true,
          sort: scannerLevelSort(filter),
          levelFilterIdentity: scannerFilterIdentity(filter),
          resolve: (row: ScannerRow) => resolveScannerLevelValue(row, filter),
        };
        if (!isScannerVolumeLevelField(filter.field)) return [distance];
        // An S/R Vol distance says how far the level is; this says how strong it is, so a
        // screen for "at a level" can be ordered by the levels worth acting on.
        return [
          distance,
          {
            key: scannerVolumeLevelStrengthColumn(filter.field),
            label: 'Level strength',
            sublabel: timeframe,
            format: 'levelStrength' as const,
            numeric: true,
            sort: scannerVolumeLevelStrengthSort(filter),
            levelFilterIdentity: scannerFilterIdentity(filter),
            resolve: (row: ScannerRow) => resolveScannerVolumeLevelStrength(row, filter),
          },
        ];
      });
    const requestedSupertrendTimeframes = new Set(
      activeFieldFilters
        .filter(
          (filter) => isScannerSupertrendField(filter.field) && isScannerFieldFilterActive(filter),
        )
        .flatMap((filter) => scannerSupertrendTimeframes(filter)),
    );
    const supertrendColumns: ScannerTableColumn[] = SCANNER_INDICATOR_TIMEFRAMES.filter(
      (timeframe) => requestedSupertrendTimeframes.has(timeframe),
    ).flatMap((timeframe) => [
      {
        key: scannerSupertrendDirectionColumn(timeframe),
        label: 'Supertrend',
        sublabel: `${INDICATOR_TIMEFRAME_SUMMARIES[timeframe]} Direction`,
        format: 'trendDirection' as const,
        tone: 'change' as const,
        resolve: (row: ScannerRow) => resolveScannerSupertrendDirection(row, timeframe),
      },
      {
        key: scannerSupertrendAgeColumn(timeframe),
        label: 'Trend age',
        sublabel: `${INDICATOR_TIMEFRAME_SUMMARIES[timeframe]} Candles`,
        format: 'trendAge' as const,
        numeric: true,
        sort: scannerSupertrendAgeColumn(timeframe),
        resolve: (row: ScannerRow) => resolveScannerSupertrendAge(row, timeframe),
      },
    ]);
    // A Change % or Gap % chip on another timeframe earns its own sortable column, like the S/R
    // levels.
    const timeframePercentColumns: ScannerTableColumn[] = activeFieldFilters
      .filter(
        (filter) =>
          isScannerFieldFilterActive(filter) &&
          scannerTimeframePercentColumn(filter.field, filter.timeframe) !== undefined,
      )
      .map((filter) => {
        const columnKey = scannerTimeframePercentColumn(filter.field, filter.timeframe)!;
        return {
          key: columnKey,
          label: FILTER_RAIL_LABELS[filter.field] ?? FILTER_LABELS[filter.field],
          sublabel: INDICATOR_TIMEFRAME_SUMMARIES[filter.timeframe as ScannerIndicatorTimeframe],
          format: 'percent' as const,
          numeric: true,
          tone: 'change' as const,
          sort: columnKey,
          resolve: (row: ScannerRow) => {
            const value = row.technicals?.[columnKey];
            return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
          },
        };
      });
    // Each window an applied Price range chip names earns one sortable column of its band.
    const priceRangeColumns: ScannerTableColumn[] = scannerPriceRangePeriods(
      activeFieldFilters,
    ).map((period) => {
      const columnKey = scannerPriceRangeColumn(period);
      return {
        key: columnKey,
        label: FILTER_LABELS.priceRangePercent,
        sublabel: extremePeriodLabel(period),
        format: 'percent' as const,
        numeric: true,
        sort: columnKey,
        resolve: (row: ScannerRow) => resolveScannerPriceRange(row, period),
      };
    });
    // A Country or Listing type chip shows what each row matched on. Sector is always there.
    const listingColumns: ScannerTableColumn[] = (['country', 'listingType'] as const)
      .filter((field) =>
        activeFieldFilters.some(
          (filter) => filter.field === field && isScannerFieldFilterActive(filter),
        ),
      )
      .map((field) => ({ key: field, label: FILTER_LABELS[field], format: 'text' as const }));
    return tableView === 'custom' &&
      (listingColumns.length > 0 ||
        levelColumns.length > 0 ||
        supertrendColumns.length > 0 ||
        timeframePercentColumns.length > 0 ||
        priceRangeColumns.length > 0)
      ? [
          ...TABLE_COLUMNS.custom,
          ...listingColumns,
          ...levelColumns,
          ...supertrendColumns,
          ...timeframePercentColumns,
          ...priceRangeColumns,
        ]
      : TABLE_COLUMNS[tableView];
  }, [activeFieldFilters, tableView]);

  const requestScannerExport = async (format: ScannerExportFormat) => {
    if (rows.length === 0 || error || exportFormat) return;
    const controller = new AbortController();
    exportControllerRef.current?.abort();
    exportControllerRef.current = controller;
    setExportFormat(format);
    setExportError('');
    setExportStatusMessage('');

    try {
      const readAccessToken = async () =>
        supabase ? (await supabase.auth.getSession()).data.session?.access_token : undefined;
      // Checked before any prewarm, so a signed-out user never starts one.
      if (!(await readAccessToken())) throw new Error('Log in again to export scanner results.');

      await downloadScannerExport({
        getAccessToken: readAccessToken,
        columns: tableColumns,
        filters,
        format,
        signal: controller.signal,
        title: activePresetName ?? 'All markets',
        view: tableView,
      });
      setExportStatusMessage(`${format.toUpperCase()} scanner results downloaded.`);
    } catch (exportFailure) {
      if (exportFailure instanceof DOMException && exportFailure.name === 'AbortError') return;
      setExportError(
        exportFailure instanceof Error
          ? exportFailure.message
          : 'The scanner report could not be downloaded.',
      );
    } finally {
      if (exportControllerRef.current === controller) {
        exportControllerRef.current = null;
        setExportFormat(null);
      }
    }
  };

  const movingAverageField: ScannerMovingAverageField | null =
    editingField && isScannerMovingAverageField(editingField) ? editingField : null;
  const comparableIndicatorField: ScannerComparableIndicatorField | null =
    editingField && isScannerComparableIndicatorField(editingField) ? editingField : null;
  /**
   * `scanner-bollinger-editor`: Length and Timeframe sit under the title, and Manual setup stacks
   * Plot, Condition, Target and Value without captions, as the reference screener lays it out.
   */
  const isBollingerLayout = editingField === 'bollingerBands';
  const contextualPresetSet =
    editingField && !movingAverageField && editingField !== 'bollingerBands'
      ? contextualFilterPresetSet(editingField)
      : null;
  const availableEditingPresets: FilterPreset[] =
    editingField === 'vwap'
      ? [...VWAP_PRESETS]
      : movingAverageField
        ? movingAveragePresets(movingAverageField, editingLength)
        : editingField === 'bollingerBands'
          ? bollingerBandsPresets(editingLength)
          : (contextualPresetSet?.presets ?? []);
  const hasPresetList = availableEditingPresets.length > 0;
  const showingPresetList = hasPresetList && !editingManual;
  const editingExistingFilter = editingFilterIdentity
    ? activeFieldFilters.find((filter) => scannerFilterIdentity(filter) === editingFilterIdentity)
    : undefined;
  const editingChecklistSpec = editingField ? CHECKLIST_FILTER_SPECS[editingField] : undefined;
  const selectedPresetId = editingExistingFilter
    ? matchingPresetId(
        editingField === 'vwap'
          ? vwapPresetMatchingFilter(editingExistingFilter)
          : editingExistingFilter,
        availableEditingPresets,
      )
    : null;
  /** The correction the VWAP panel shows, which also disables Apply. */
  const editingVwapError =
    editingField === 'vwap' ? vwapDraftError(editingVwapDraft, editingLine) : null;
  const editingVwapCustom = isCustomVwapDraft(editingVwapDraft, editingVwapSeed);
  const isEditingVwapBand = isScannerVwapBandLine(editingLine);
  /** Earnings dates exist for stocks only, so the anchor is offered only while stocks are scanned. */
  const isVwapEarningsAvailable = filters.assetGroups.includes('stocks');
  /**
   * The geometry a trend-line chip carries.
   *
   * A saved chip keeps its own, including the absence of any -- a scan saved against the defaults
   * must not start screening the chart's geometry because the chart changed since. So the test is
   * whether the filter exists, not whether it happens to carry options. Only a new chip takes the
   * chart's, and only when that differs from the shipped defaults, so a chart left on the defaults
   * still saves the bare filter it saves today.
   */
  const editingTrendlineOptions = editingExistingFilter
    ? editingExistingFilter.trendlineOptions
    : isCustomTrendlineGeometry(editingTrendlineSeed ?? undefined)
      ? (editingTrendlineSeed ?? undefined)
      : undefined;
  /**
   * The zone geometry the editor is holding, from the panel's own text.
   *
   * Unlike the trend-line seed this is read from the draft rather than from the seed, because the
   * panel lives in this editor: what the trader typed is the answer, and the draft was itself
   * initialised from the saved chip or from the chart. Geometry equal to the shipped defaults
   * resolves to `undefined`, so a filter on those saves the bare shape it saves today.
   */
  const editingVolumeZoneErrors = volumeZoneDraftErrors(editingVolumeZoneDraft);
  const editingVolumeZoneIncomplete =
    editingField !== null &&
    isScannerVolumeLevelField(editingField) &&
    Object.keys(editingVolumeZoneErrors).length > 0;
  const editingVolumeZoneOptions = editingVolumeZoneIncomplete
    ? undefined
    : (() => {
        const options = volumeZoneOptionsFromDraft(editingVolumeZoneDraft);
        return isCustomVolumeZoneGeometry(options) ? options : undefined;
      })();
  /** "Custom" means "not what Reset defaults would restore", which is the chart's own study. */
  const editingVolumeZoneCustom = VOLUME_ZONE_SETTING_FIELDS.some(({ key }) => {
    const opening = volumeZoneOptionDraft(editingVolumeZoneSeed ?? undefined)[key];
    return (
      editingVolumeZoneDraft[key].trim() === '' ||
      Number(editingVolumeZoneDraft[key]) !== Number(opening)
    );
  });
  const matchingEditingPresets = availableEditingPresets.filter((preset) =>
    `${preset.title} ${preset.description ?? ''}`
      .toLocaleLowerCase()
      .includes(presetSearch.toLocaleLowerCase()),
  );
  // Reopening a New high chip puts the chosen window first, as the reference screener does: the
  // reader's current answer leads and the rest keep their order. It is scoped to that one list
  // because everywhere else the order is editorial -- "Above 100" before "10 to 100" reads as a
  // scale, and resorting it by whatever happens to be selected would lose that.
  const editingPresets =
    editingField && isScannerNewExtremeField(editingField) && selectedPresetId
      ? [
          ...matchingEditingPresets.filter((preset) => preset.id === selectedPresetId),
          ...matchingEditingPresets.filter((preset) => preset.id !== selectedPresetId),
        ]
      : matchingEditingPresets;
  const editingDialogTitle =
    contextualPresetSet?.title ??
    (editingField
      ? isScannerExtremeDistanceField(editingField)
        ? FILTER_LABELS[newExtremeFieldForDistance(editingField)]
        : FILTER_LABELS[editingField]
      : strategiesOnly
        ? 'Strategies'
        : 'Filters');
  const editingDialogContext =
    editingField && isScannerTimeframePercentField(editingField)
      ? INDICATOR_TIMEFRAME_LABELS[editingTimeframe]
      : editingField === 'vwap'
        ? showingPresetList
          ? vwapSettingsSubtitle(editingVwapDraft)
          : 'Manual setup'
        : contextualPresetSet?.context;
  const manualLabel = comparableIndicatorField ? 'Manual setup' : contextualPresetSet?.manualLabel;
  /**
   * The targets this field offers, split the way the reference screener does. An oscillator
   * offers only Value and itself, so it renders as one group rather than two.
   */
  const editingTargets = (editingField ? scannerFilterTargetsFor(editingField) : []).filter(
    // A percentage band needs a series on the other side, never a typed number. A crossover does
    // too -- except for an oscillator, which may cross a level, and a level is a number. A range
    // is the reverse: two typed bounds, never a series, which the scan refuses outright.
    (target) =>
      target !== 'value'
        ? !isScannerRangeOperator(editingOperator)
        : !isScannerPercentOperator(editingOperator) &&
          (!isScannerCrossOperator(editingOperator) ||
            (editingField !== null && isScannerConstantCrossField(editingField))),
  );
  // Two groups only when the field offers the whole catalog. A narrowed list is two entries,
  // and splitting those across headings would be chrome with nothing to organise.
  const editingTargetsGrouped = editingTargets.length > TARGET_GROUPING_THRESHOLD;
  const editingPriceTargets = editingTargetsGrouped
    ? editingTargets.filter((target) => PRICE_TARGETS.includes(target))
    : editingTargets;
  const editingIndicatorTargets = editingTargetsGrouped
    ? editingTargets.filter((target) => !PRICE_TARGETS.includes(target))
    : [];
  const editingComparesSeries = comparableIndicatorField !== null && editingTarget !== 'value';
  /** A new filter now opens on a geometry, so the hint must not keep claiming the ship values. */
  const editingTrendlineGeometry = editingTrendlineOptions
    ? 'the Auto Trend Lines settings this filter carries'
    : 'the built-in Auto Trend Lines defaults';
  /** A trend-line cross screens the bar price goes through the line, so there is nothing to type. */
  const editingTrendlineCross = Boolean(
    editingField &&
      isScannerTrendlineLevelField(editingField) &&
      isScannerCrossOperator(editingOperator),
  );
  const editingNeedsValue =
    editingOperator !== 'missing' &&
    !editingTrendlineCross &&
    (!editingComparesSeries || isScannerPercentOperator(editingOperator));
  const editingInputUnit = editingField ? filterInputUnit(editingField) : undefined;
  const editingInputHint = editingField ? filterInputHint(editingField) : undefined;
  const slopeField: ScannerSlopeField | null =
    editingField &&
    isScannerSlopeField(editingField) &&
    editingTimeframe === SCANNER_DEFAULT_INDICATOR_TIMEFRAME
      ? editingField
      : null;
  const editingSlopeFilter = editingField ? editingSlope(editingField) : null;
  /**
   * A typed bound the scan could not read, which disables Apply. SNR keeps its own stricter
   * check, which also requires both bounds, so it is left out rather than worded twice.
   */
  const editingValueError =
    editingField && editingNeedsValue && !isScannerMultiTimeframeLevelField(editingField)
      ? scannerValueError(editingField, editingOperator, editingValue, editingValueTo)
      : null;
  const editingValueInvalid = editingValueError?.bound === 'value';
  const editingValueToInvalid = editingValueError?.bound === 'valueTo';
  const editingCompactsQuantity = editingField !== null && isCompactQuantityField(editingField);

  /** One numeric value: the field it is typed into and the unit it carries. */
  /** The From % / To % bounds of an Above % or Below % condition, with their hint. */
  const percentBoundFields = (
    <>
      <div className={styles.valueFields}>
        <label className={styles.editorField} data-invalid={editingValueInvalid || undefined}>
          <span>From %</span>
          <input
            aria-label="From percent"
            aria-invalid={editingValueInvalid || undefined}
            aria-describedby={editingValueInvalid ? VALUE_ERROR_ID : undefined}
            type="text"
            inputMode="decimal"
            value={editingValue}
            onChange={(event) => setEditingValue(event.target.value)}
            placeholder="0"
            autoFocus
          />
        </label>
        <label className={styles.editorField} data-invalid={editingValueToInvalid || undefined}>
          <span>To %</span>
          <input
            aria-label="To percent"
            aria-invalid={editingValueToInvalid || undefined}
            aria-describedby={editingValueToInvalid ? VALUE_ERROR_ID : undefined}
            type="text"
            inputMode="decimal"
            value={editingValueTo}
            onChange={(event) => setEditingValueTo(event.target.value)}
            placeholder="Any"
          />
        </label>
      </div>
      {editingValueError && (
        <p
          className={`${styles.numericHint} ${styles.valueError}`}
          id={VALUE_ERROR_ID}
          role="alert"
        >
          {editingValueError.message}
        </p>
      )}
      <p className={styles.numericHint}>
        How far{' '}
        {comparableIndicatorField
          ? INDICATOR_SHORT_LABELS[comparableIndicatorField]
          : 'the average'}{' '}
        sits {editingOperator === 'abovePercent' ? 'above' : 'below'} the target. Leave To empty to
        keep the band open-ended.
      </p>
    </>
  );
  const renderValueField = (
    label: string,
    value: string,
    setValue: Dispatch<SetStateAction<string>>,
    invalid: boolean,
    autoFocus = false,
  ) => {
    return (
      <div className={styles.valueInput}>
        <input
          aria-label={label}
          aria-invalid={invalid || undefined}
          aria-describedby={invalid ? VALUE_ERROR_ID : undefined}
          type={filterInputType(editingField!)}
          value={value}
          onChange={(event) => setValue(event.target.value)}
          // 1000000000 reads 1B once the field is left; the rewrite is exact or it does not happen.
          onBlur={
            editingCompactsQuantity
              ? () => setValue((current) => compactScannerNumber(current))
              : undefined
          }
          placeholder={filterInputPlaceholder(editingField!)}
          autoFocus={autoFocus}
        />
        {editingInputUnit && (
          <span
            className={styles.valueUnit}
            data-value-unit={editingInputUnit}
            aria-hidden="true"
          >
            {editingInputUnit}
          </span>
        )}
      </div>
    );
  };
  /** A condition is chosen but its lookback or band is not typed in yet. */
  const editingSlopeIncomplete = Boolean(editingSlopeOperator) && editingSlopeFilter === null;
  /** An S/R level is being edited but one of its pivot bars is not a usable whole number. */
  const editingPivotBarsIncomplete = Boolean(
    editingField &&
      isScannerBreakLevelField(editingField) &&
      (parseScannerPivotBars(editingLength) === null ||
        parseScannerPivotBars(editingLength2) === null),
  );
  const editingSupertrendAgeIncomplete = Boolean(
    editingField &&
      isScannerSupertrendField(editingField) &&
      ((editingSupertrendAgeMode === 'exact' &&
        parseScannerSupertrendAge(editingSupertrendAge) === null) ||
        (editingSupertrendAllTimeframes && editingSupertrendAgeMode !== 'current')),
  );
  const editingMultiTimeframePeriodIncomplete = Boolean(
    editingField &&
      isScannerMultiTimeframeLevelField(editingField) &&
      parseScannerMultiTimeframePeriod(editingLength) === null,
  );
  const editingMultiTimeframeValueIncomplete = Boolean(
    editingField &&
      isScannerMultiTimeframeLevelField(editingField) &&
      (parseScannerNumber(editingValue) === null ||
        (isScannerRangeOperator(editingOperator) && parseScannerNumber(editingValueTo) === null)),
  );
  /** A strategy signal is missing its strategy or a usable day count, so Apply would not fire. */
  const editingProScriptIncomplete = Boolean(
    editingField &&
      isScannerProScriptSignalField(editingField) &&
      (!SCANNER_PROSCRIPT_SIGNALS.includes(editingValue as 'buy' | 'sell') ||
        !signalIndicators?.some((entry) => entry.id === editingIndicatorId) ||
        parseScannerProScriptWithinDays(editingWithinDays.trim()) === null),
  );
  return (
    <main className={`chart-terminal ${styles.shell}`} data-theme={theme}>
      <ScannerHeader />

      <section className={styles.workspace} aria-labelledby="scanner-title">
        <div className={styles.headingRow}>
          <div className={styles.titleStack}>
            <button className={styles.universeButton} type="button" aria-label="Selected markets">
              Stock Screener
              <ChevronDown size={15} />
            </button>
            <h1 id="scanner-title">{activePresetName ?? 'All markets'}</h1>
          </div>
          <div className={styles.headingActions}>
            <div className={styles.presetRow}>
              <Bookmark size={15} aria-hidden="true" />
              <select
                aria-label="Saved scanner presets"
                value={activePresetId}
                onChange={(event) => applyPreset(event.target.value)}
              >
                <option value="">Saved screens</option>
                {presets.map((preset) => (
                  <option key={preset.id} value={preset.id}>
                    {preset.name}
                  </option>
                ))}
              </select>
              <input
                aria-label="Preset name"
                type="text"
                maxLength={80}
                placeholder="Screen name"
                value={presetName}
                onChange={(event) => {
                  setPresetName(event.target.value);
                  markPresetDirty();
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') void savePreset();
                }}
              />
              <button className={styles.saveButton} type="button" onClick={() => void savePreset()}>
                <Save size={14} />
                Save
              </button>
              <button
                className={styles.iconButton}
                type="button"
                aria-label="Delete selected preset"
                disabled={!activePresetId}
                onClick={() => void deletePreset()}
              >
                <Trash2 size={15} />
              </button>
              <span className={styles.presetStatus} role="status">
                {presetStatus}
              </span>
            </div>
            <span className={styles.syncState} data-synced={authUser ? 'true' : 'false'}>
              <span />
              {authUser ? 'Synced' : 'Local presets'}
            </span>
            <button
              className={styles.refreshButton}
              type="button"
              aria-label="Refresh scanner"
              onClick={refreshScanner}
            >
              <RotateCw size={16} />
            </button>
          </div>
        </div>

        <div className={styles.controlDeck}>
          <div className={styles.assetStrip} aria-label="Asset types">
            {SCANNER_ASSET_GROUPS.map((group) => {
              const checked = filters.assetGroups.includes(group);
              return (
                <button
                  className={styles.assetChip}
                  data-checked={checked ? 'true' : 'false'}
                  type="button"
                  key={group}
                  aria-pressed={checked}
                  onClick={() => toggleAssetGroup(group)}
                >
                  {checked && <Check size={13} strokeWidth={2.5} />}
                  {SCANNER_ASSET_LABELS[group]}
                </button>
              );
            })}
          </div>

          <div className={styles.filterRow}>
            <label className={styles.searchField}>
              <Search size={15} aria-hidden="true" />
              <input
                type="search"
                value={filters.query}
                placeholder="Search symbols"
                onChange={(event) => updateFilters({ query: event.target.value })}
              />
            </label>
            <ScannerIndexSelector selected={filters.indexIds ?? []} onChange={changeIndexes} />
            <div className={styles.filterMenuWrap}>
              <button
                ref={addFilterButtonRef}
                className={styles.addFilterButton}
                type="button"
                aria-expanded={filterMenuOpen && filterMenuOpener === 'catalog'}
                aria-controls={FILTER_DIALOG_ID}
                aria-haspopup="dialog"
                onClick={(event) => toggleFilterList('catalog', event.currentTarget)}
              >
                <Plus size={15} />
                Add filter
              </button>
              {filterMenuOpen && (
                <div
                  ref={filterDialogRef}
                  id={FILTER_DIALOG_ID}
                  className={styles.filterDialog}
                  role="dialog"
                  aria-label={
                    editingField
                      ? `${FILTER_LABELS[editingField]} filter`
                      : strategiesOnly
                        ? 'Strategies'
                        : 'Filters'
                  }
                >
                  <div
                    className={
                      isBollingerLayout
                        ? `${styles.filterDialogHeader} ${styles.tallHeader}`
                        : styles.filterDialogHeader
                    }
                  >
                    {editingField && (
                      <button
                        type="button"
                        aria-label={
                          (hasPresetList && editingManual) ||
                          isScannerExtremeDistanceField(editingField)
                            ? 'Back to preset conditions'
                            : strategiesOnly
                              ? 'Back to strategies'
                              : 'Back to filter list'
                        }
                        onClick={handleFilterBack}
                      >
                        <ArrowLeft size={16} />
                      </button>
                    )}
                    <div className={styles.filterDialogTitle}>
                      <strong>{editingDialogTitle}</strong>
                      {editingDialogContext && <span>{editingDialogContext}</span>}
                      {isBollingerLayout && (
                        <div className={styles.dialogParameters} aria-label="Indicator parameters">
                          <label className={styles.dialogParameter}>
                            <span aria-hidden="true">{editingLength}</span>
                            <ChevronDown size={13} strokeWidth={2} aria-hidden="true" />
                            <select
                              aria-label="Length"
                              value={editingLength}
                              onChange={(event) => setEditingLength(event.target.value)}
                            >
                              {SCANNER_INDICATOR_LENGTHS.bollingerBands.map((length) => (
                                <option key={length} value={length}>
                                  {length}
                                </option>
                              ))}
                            </select>
                          </label>
                          <label className={styles.dialogParameter}>
                            <span aria-hidden="true">
                              {INDICATOR_TIMEFRAME_LABELS[editingTimeframe]}
                            </span>
                            <ChevronDown size={13} strokeWidth={2} aria-hidden="true" />
                            <select
                              aria-label="Timeframe"
                              value={editingTimeframe}
                              onChange={(event) =>
                                changeEditingTimeframe(
                                  event.target.value as ScannerIndicatorTimeframe,
                                )
                              }
                            >
                              {SCANNER_INDICATOR_TIMEFRAMES.map((timeframe) => (
                                <option key={timeframe} value={timeframe}>
                                  {INDICATOR_TIMEFRAME_LABELS[timeframe]}
                                </option>
                              ))}
                            </select>
                          </label>
                        </div>
                      )}
                    </div>
                    <button
                      type="button"
                      aria-label="Close filters"
                      onClick={() => closeFilterMenu(true)}
                    >
                      <X size={16} />
                    </button>
                  </div>

                  {!editingField ? (
                    <div className={styles.filterCatalog}>
                      <label className={styles.catalogSearch}>
                        <Search size={15} />
                        <input
                          type="search"
                          aria-label={
                            strategiesOnly ? 'Search strategies' : 'Search available filters'
                          }
                          placeholder={strategiesOnly ? 'Search strategies' : 'Search filters'}
                          value={filterSearch}
                          onChange={(event) => setFilterSearch(event.target.value)}
                          autoFocus
                        />
                      </label>
                      {catalogGroups.map((category) => {
                        // The strategies group lists each Community strategy, not the field.
                        if (category.fields.some(isScannerProScriptSignalField)) {
                          return (
                            <ScannerStrategyList
                              key={category.title}
                              strategies={signalIndicators}
                              libraryFailed={signalLibraryFailed}
                              search={filterSearch}
                              appliedIds={appliedStrategyIds}
                              standalone={strategiesOnly}
                              onSelect={openStrategyEditor}
                            />
                          );
                        }
                        const fields = category.fields.filter((field) =>
                          filterFieldMatchesSearch(field, filterSearch),
                        );
                        if (fields.length === 0) return null;
                        return (
                          <section key={category.title}>
                            <h2>
                              {category.title}
                              <span>{fields.length}</span>
                            </h2>
                            {fields.map((field) => (
                              <button
                                type="button"
                                key={field}
                                onClick={() => openFilterEditor(field)}
                              >
                                <span>{FILTER_LABELS[field]}</span>
                                {activeFieldFilters.some((filter) =>
                                  filter.field === field ||
                                  (isScannerNewExtremeField(field) &&
                                    isScannerExtremeDistanceField(filter.field) &&
                                    newExtremeFieldForDistance(filter.field) === field) ||
                                  // One row stands for both trend-line sides, so a support chip
                                  // has to tick the entry a support chip is added from.
                                  (isScannerTrendlineLevelField(field) &&
                                    isScannerTrendlineLevelField(filter.field)),
                                ) && (
                                  <Check size={15} />
                                )}
                              </button>
                            ))}
                          </section>
                        );
                      })}
                    </div>
                  ) : isScannerCandlestickPatternField(editingField) ? (
                    <ScannerCandlestickEditor
                      filter={editingExistingFilter}
                      onChange={(nextFilter) => {
                        const hasPatterns = (nextFilter.patterns?.length ?? 0) > 0;
                        // Without its chip in the lane (a screen without it was loaded), an
                        // empty list has nothing to clear, and must not clear the loaded chip
                        // that shares the interval it names.
                        if (!hasPatterns && !editingExistingFilter) return;
                        const nextIdentity = scannerFilterIdentity(nextFilter);
                        // The chip keeps its place in the lane, so the open menu anchored to it
                        // does not jump along the row with every tick. A new interval keeps that
                        // place too, and replaces the chip already on that interval.
                        const placeIdentity = editingExistingFilter
                          ? editingFilterIdentity
                          : nextIdentity;
                        let isPlaced = false;
                        const fieldFilters = activeFieldFilters.flatMap((filter) => {
                          const identity = scannerFilterIdentity(filter);
                          if (identity === placeIdentity) {
                            isPlaced = true;
                            return hasPatterns ? [nextFilter] : [];
                          }
                          return identity === editingFilterIdentity || identity === nextIdentity
                            ? []
                            : [filter];
                        });
                        updateFilters({
                          fieldFilters:
                            hasPatterns && !isPlaced ? [...fieldFilters, nextFilter] : fieldFilters,
                        });
                        setEditingFilterIdentity(hasPatterns ? nextIdentity : null);
                      }}
                    />
                  ) : editingChecklistSpec &&
                    isChecklistFilter(editingChecklistSpec, editingExistingFilter) ? (
                    <ScannerChecklistEditor
                      // One list per field: a search typed for sectors must not filter countries.
                      key={editingField}
                      field={editingField}
                      spec={editingChecklistSpec}
                      filter={editingExistingFilter}
                      onChange={(nextFilter) => {
                        const hasValues = (nextFilter.values?.length ?? 0) > 0;
                        if (!hasValues && !editingFilterIdentity) return;
                        const nextIdentity = scannerFilterIdentity(nextFilter);
                        const isEdited = (filter: ScannerFieldFilter) => {
                          const identity = scannerFilterIdentity(filter);
                          return identity === editingFilterIdentity || identity === nextIdentity;
                        };
                        // The chip keeps its place in the lane, so the open menu anchored to it
                        // does not jump along the row with every tick.
                        let isPlaced = false;
                        const fieldFilters = activeFieldFilters.flatMap((filter) => {
                          if (!isEdited(filter)) return [filter];
                          if (!hasValues || isPlaced) return [];
                          isPlaced = true;
                          return [nextFilter];
                        });
                        updateFilters({
                          fieldFilters:
                            hasValues && !isPlaced ? [...fieldFilters, nextFilter] : fieldFilters,
                        });
                        setEditingFilterIdentity(hasValues ? nextIdentity : null);
                      }}
                    />
                  ) : isScannerTrendlineLevelField(editingField) && editingManual ? (
                    // Keyed without the side: the side is chosen inside this editor, and
                    // remounting there would throw away the settings being typed.
                    <ScannerTrendlineEditor
                      key={`${editingFilterIdentity ?? 'new'}:trendline`}
                      filter={{
                        ...editingExistingFilter,
                        field: editingField,
                        operator: editingOperator,
                        value: editingValue,
                        valueTo: editingValueTo,
                        timeframe: editingTimeframe,
                        ...(editingTrendlineOptions
                          ? { trendlineOptions: editingTrendlineOptions }
                          : {}),
                      }}
                      defaultOptions={editingTrendlineSeed ?? undefined}
                      onFieldChange={setEditingField}
                      onApply={commitFieldFilter}
                      onRemove={
                        editingFilterIdentity
                          ? () => {
                              removeFieldFilter(editingField, editingFilterIdentity);
                              closeFilterMenu(true);
                            }
                          : undefined
                      }
                    />
                  ) : isScannerPriceRangeField(editingField) ? (
                    <ScannerPriceRangeEditor
                      key={editingFilterIdentity ?? 'new'}
                      filter={{
                        field: editingField,
                        operator: editingOperator,
                        value: editingValue,
                        valueTo: editingValueTo,
                        length: editingLength || PRICE_RANGE_DEFAULT_PERIOD,
                      }}
                      onApply={commitFieldFilter}
                      onRemove={
                        editingFilterIdentity
                          ? () => {
                              removeFieldFilter(editingField, editingFilterIdentity);
                              closeFilterMenu(true);
                            }
                          : undefined
                      }
                    />
                  ) : isScannerExtremeDistanceField(editingField) ? (
                    <ScannerExtremeEditor
                      key={`${editingFilterIdentity ?? 'new'}:${editingField}`}
                      filter={{
                        field: editingField,
                        operator: editingOperator,
                        value: editingValue,
                        valueTo: editingValueTo,
                        length: editingLength || SCANNER_DEFAULT_EXTREME_PERIOD,
                      }}
                      onApply={commitFieldFilter}
                      onRemove={
                        editingFilterIdentity
                          ? () => {
                              removeFieldFilter(editingField, editingFilterIdentity);
                              closeFilterMenu(true);
                            }
                          : undefined
                      }
                    />
                  ) : (
                    <div
                      className={
                        isBollingerLayout && !showingPresetList
                          ? `${styles.filterEditor} ${styles.stackedFields}`
                          : styles.filterEditor
                      }
                    >
                      {isScannerIndicatorField(editingField) && !isBollingerLayout && (
                        <div
                          className={styles.indicatorParameters}
                          aria-label="Indicator parameters"
                        >
                          {isScannerCrossField(editingField) ? (
                            <>
                              <label className={styles.parameterField}>
                                <span>Fast length</span>
                                <select
                                  aria-label="Fast length"
                                  value={editingLength}
                                  onChange={(event) => setEditingLength(event.target.value)}
                                >
                                  {SCANNER_INDICATOR_LENGTHS[editingField].map((length) => (
                                    <option key={length} value={length}>
                                      {length}
                                    </option>
                                  ))}
                                </select>
                              </label>
                              <label className={styles.parameterField}>
                                <span>Slow length</span>
                                <select
                                  aria-label="Slow length"
                                  value={editingLength2}
                                  onChange={(event) => setEditingLength2(event.target.value)}
                                >
                                  {SCANNER_INDICATOR_LENGTHS[editingField].map((length) => (
                                    <option key={length} value={length}>
                                      {length}
                                    </option>
                                  ))}
                                </select>
                              </label>
                            </>
                          ) : SCANNER_INDICATOR_LENGTHS[editingField].length > 0 ? (
                            <label className={styles.parameterField}>
                              <span>Length</span>
                              <select
                                aria-label="Length"
                                value={editingLength}
                                onChange={(event) => setEditingLength(event.target.value)}
                              >
                                {SCANNER_INDICATOR_LENGTHS[editingField].map((length) => (
                                  <option key={length} value={length}>
                                    {length}
                                  </option>
                                ))}
                              </select>
                            </label>
                          ) : INDICATOR_FIXED_PARAMETERS[editingField] ? (
                            // Stated rather than offered: the snapshot serves this indicator at
                            // the chart's shipped settings only, so a hit describes the very
                            // reading the chart draws.
                            <div
                              className={styles.parameterFixed}
                              role="note"
                              aria-label={`${FILTER_LABELS[editingField]} parameters`}
                            >
                              <span>Length</span>
                              <strong>{INDICATOR_FIXED_PARAMETERS[editingField]}</strong>
                            </div>
                          ) : null}
                          {/* Each VWAP preset chooses its own plot, so the one-tap list shows
                              only Timeframe; Plot joins it in Manual setup. */}
                          {SCANNER_INDICATOR_LINES[editingField] &&
                            !(editingField === 'vwap' && showingPresetList) && (
                              <label className={styles.parameterField}>
                                <span>Plot</span>
                                <select
                                  aria-label="Plot"
                                  value={editingLine}
                                  onChange={(event) => setEditingLine(event.target.value)}
                                >
                                  {SCANNER_INDICATOR_LINES[editingField]?.map((line) => (
                                    <option key={line} value={line}>
                                      {(editingField === 'vwap'
                                        ? VWAP_PLOT_LABELS[line]
                                        : TARGET_LINE_LABELS[line]) ?? line}
                                    </option>
                                  ))}
                                </select>
                              </label>
                            )}
                          <label className={styles.parameterField}>
                            <span>Timeframe</span>
                            <select
                              aria-label="Timeframe"
                              value={editingTimeframe}
                              onChange={(event) =>
                                changeEditingTimeframe(
                                  event.target.value as ScannerIndicatorTimeframe,
                                )
                              }
                            >
                              {SCANNER_INDICATOR_TIMEFRAMES.map((timeframe) => (
                                <option key={timeframe} value={timeframe}>
                                  {INDICATOR_TIMEFRAME_LABELS[timeframe]}
                                </option>
                              ))}
                            </select>
                          </label>
                        </div>
                      )}
                      {isScannerTimeframePercentField(editingField) && (
                        <div
                          className={styles.indicatorParameters}
                          aria-label={`${FILTER_LABELS[editingField]} parameters`}
                        >
                          <label className={styles.parameterField}>
                            <span>Timeframe</span>
                            <select
                              aria-label="Timeframe"
                              value={editingTimeframe}
                              onChange={(event) =>
                                setEditingTimeframe(event.target.value as ScannerIndicatorTimeframe)
                              }
                            >
                              {SCANNER_INDICATOR_TIMEFRAMES.map((timeframe) => (
                                <option key={timeframe} value={timeframe}>
                                  {INDICATOR_TIMEFRAME_LABELS[timeframe]}
                                </option>
                              ))}
                            </select>
                          </label>
                        </div>
                      )}
                      {isScannerBreakLevelField(editingField) && (
                        <div className={styles.indicatorParameters} aria-label="Pivot parameters">
                          <label className={styles.parameterField}>
                            <span>Left bars</span>
                            <input
                              type="text"
                              inputMode="numeric"
                              aria-label="Left bars"
                              value={editingLength}
                              onChange={(event) => setEditingLength(event.target.value)}
                            />
                          </label>
                          <label className={styles.parameterField}>
                            <span>Right bars</span>
                            <input
                              type="text"
                              inputMode="numeric"
                              aria-label="Right bars"
                              value={editingLength2}
                              onChange={(event) => setEditingLength2(event.target.value)}
                            />
                          </label>
                          <label className={styles.parameterField}>
                            <span>Timeframe</span>
                            <select
                              aria-label="Timeframe"
                              value={editingTimeframe}
                              onChange={(event) =>
                                setEditingTimeframe(event.target.value as ScannerIndicatorTimeframe)
                              }
                            >
                              {SCANNER_INDICATOR_TIMEFRAMES.map((timeframe) => (
                                <option key={timeframe} value={timeframe}>
                                  {INDICATOR_TIMEFRAME_LABELS[timeframe]}
                                </option>
                              ))}
                            </select>
                          </label>
                        </div>
                      )}
                      {isScannerMultiTimeframeLevelField(editingField) && (
                        <div className={styles.indicatorParameters} aria-label="SNR parameters">
                          <label className={styles.parameterField}>
                            <span>Number of bars to go back</span>
                            <input
                              type="text"
                              inputMode="numeric"
                              aria-label="Number of bars to go back"
                              aria-invalid={editingMultiTimeframePeriodIncomplete}
                              aria-describedby="scanner-snr-period-hint"
                              value={editingLength}
                              onChange={(event) => setEditingLength(event.target.value)}
                            />
                          </label>
                          <label className={styles.parameterField}>
                            <span>Timeframe</span>
                            <select
                              aria-label="Timeframe"
                              value={editingTimeframe}
                              onChange={(event) =>
                                setEditingTimeframe(event.target.value as ScannerIndicatorTimeframe)
                              }
                            >
                              {SCANNER_MULTI_TIMEFRAME_LEVEL_TIMEFRAMES.map((timeframe) => (
                                <option key={timeframe} value={timeframe}>
                                  {INDICATOR_TIMEFRAME_LABELS[timeframe]}
                                </option>
                              ))}
                            </select>
                          </label>
                        </div>
                      )}
                      {isScannerTrendlineLevelField(editingField) && (
                        <div
                          className={styles.indicatorParameters}
                          aria-label="Auto Trend Lines parameters"
                        >
                          <label className={styles.parameterField}>
                            <span>Side</span>
                            <select
                              aria-label="Side"
                              value={editingField}
                              onChange={(event) =>
                                setEditingField(event.target.value as ScannerTrendlineLevelField)
                              }
                            >
                              {TRENDLINE_SIDES.map((option) => (
                                <option key={option.value} value={option.value}>
                                  {option.label}
                                </option>
                              ))}
                            </select>
                          </label>
                          <label className={styles.parameterField}>
                            <span>Timeframe</span>
                            <select
                              aria-label="Timeframe"
                              value={editingTimeframe}
                              onChange={(event) =>
                                setEditingTimeframe(event.target.value as ScannerIndicatorTimeframe)
                              }
                            >
                              {SCANNER_INDICATOR_TIMEFRAMES.map((timeframe) => (
                                <option key={timeframe} value={timeframe}>
                                  {INDICATOR_TIMEFRAME_LABELS[timeframe]}
                                </option>
                              ))}
                            </select>
                          </label>
                        </div>
                      )}
                      {isScannerVolumeLevelField(editingField) && (
                        <div className={styles.indicatorParameters} aria-label="S/R Vol parameters">
                          <label className={styles.parameterField}>
                            <span>Min strength</span>
                            <select
                              aria-label="Min strength"
                              value={editingMinStrength}
                              onChange={(event) => setEditingMinStrength(event.target.value)}
                            >
                              {SCANNER_VOLUME_LEVEL_STRENGTHS.map((strength: number) => (
                                <option key={strength} value={String(strength)}>
                                  {VOLUME_LEVEL_STRENGTH_LABELS[strength]}
                                </option>
                              ))}
                            </select>
                          </label>
                        </div>
                      )}
                      {showingPresetList ? (
                        <>
                          <label className={styles.catalogSearch}>
                            <Search size={15} />
                            <input
                              type="search"
                              aria-label="Search conditions"
                              placeholder="Search"
                              value={presetSearch}
                              onChange={(event) => setPresetSearch(event.target.value)}
                              autoFocus
                            />
                          </label>
                          <div className={styles.conditionList} aria-label="Preset conditions">
                            {editingPresets.map((preset) => (
                              <button
                                className={styles.conditionRow}
                                type="button"
                                key={preset.id}
                                aria-pressed={selectedPresetId === preset.id}
                                onClick={() => applyFilterPreset(preset)}
                              >
                                <strong>{preset.title}</strong>
                                {preset.description && <span>{preset.description}</span>}
                                {selectedPresetId === preset.id && <Check size={15} />}
                              </button>
                            ))}
                          </div>
                          <div className={styles.editorActions}>
                            {editingFilterIdentity && (
                              <button
                                className={styles.removeFilterButton}
                                type="button"
                                onClick={() => {
                                  removeFieldFilter(editingField, editingFilterIdentity);
                                  closeFilterMenu(true);
                                }}
                              >
                                Remove
                              </button>
                            )}
                            {manualLabel && (
                              <button
                                className={styles.manualLink}
                                type="button"
                                onClick={handleFilterCustomize}
                              >
                                <SlidersHorizontal size={14} />
                                {manualLabel}
                              </button>
                            )}
                          </div>
                          {isScannerNewExtremeField(editingField) && (
                            <p className={styles.numericHint}>
                              All Time uses the available stored daily history.
                            </p>
                          )}
                        </>
                      ) : (
                        <>
                          {isScannerProScriptSignalField(editingField) ? (
                            <>
                              <div className={styles.valueFields}>
                                <label className={styles.editorField}>
                                  <span>Strategy</span>
                                  <select
                                    aria-label="Community strategy"
                                    value={editingIndicatorId}
                                    disabled={!signalIndicators?.length}
                                    onChange={(event) =>
                                      setEditingIndicatorId(event.target.value)
                                    }
                                    autoFocus
                                  >
                                    <option value="">
                                      {signalLibraryFailed
                                        ? 'Unavailable'
                                        : signalIndicators === null
                                          ? 'Loading…'
                                          : signalIndicators.length === 0
                                            ? 'No published strategies'
                                            : 'Choose a strategy'}
                                    </option>
                                    {(signalIndicators ?? []).map((indicator) => (
                                      <option key={indicator.id} value={indicator.id}>
                                        {indicator.title}
                                      </option>
                                    ))}
                                  </select>
                                </label>
                                <label className={styles.editorField}>
                                  <span>Signal</span>
                                  <select
                                    aria-label="Strategy signal"
                                    value={editingValue}
                                    onChange={(event) => setEditingValue(event.target.value)}
                                  >
                                    {SCANNER_PROSCRIPT_SIGNALS.map((signal) => (
                                      <option key={signal} value={signal}>
                                        {PROSCRIPT_SIGNAL_LABELS[signal]}
                                      </option>
                                    ))}
                                  </select>
                                </label>
                                <label className={styles.editorField}>
                                  <span>Timeframe</span>
                                  <select
                                    aria-label="Strategy signal timeframe"
                                    value={editingTimeframe}
                                    onChange={(event) =>
                                      changeEditingTimeframe(
                                        event.target.value as ScannerIndicatorTimeframe,
                                      )
                                    }
                                  >
                                    {SCANNER_PROSCRIPT_SIGNAL_TIMEFRAMES.map((timeframe) => (
                                      <option key={timeframe} value={timeframe}>
                                        {INDICATOR_TIMEFRAME_LABELS[timeframe]}
                                      </option>
                                    ))}
                                  </select>
                                </label>
                              </div>
                              <label className={styles.editorField}>
                                <span>Signalled within the last (days)</span>
                                <input
                                  aria-label="Days since the signal"
                                  type="text"
                                  inputMode="numeric"
                                  value={editingWithinDays}
                                  aria-invalid={
                                    parseScannerProScriptWithinDays(editingWithinDays.trim()) ===
                                    null
                                  }
                                  aria-describedby="scanner-proscript-days-hint"
                                  onChange={(event) => setEditingWithinDays(event.target.value)}
                                  placeholder={SCANNER_PROSCRIPT_WITHIN_DAYS_DEFAULT}
                                />
                              </label>
                              <p className={styles.numericHint} id="scanner-proscript-days-hint">
                                {parseScannerProScriptWithinDays(editingWithinDays.trim()) ===
                                  null &&
                                  `Enter a whole number from 1 to ${SCANNER_PROSCRIPT_WITHIN_DAYS_MAX}. `}
                                {PROSCRIPT_SIGNAL_HINT}
                              </p>
                            </>
                          ) : isScannerMacdDivergenceField(editingField) ? (
                            <>
                              <div className={styles.valueFields}>
                                <label className={styles.editorField}>
                                  <span>Signal</span>
                                  <select
                                    aria-label={`${FILTER_LABELS[editingField]} signal`}
                                    value={editingValue}
                                    onChange={(event) => setEditingValue(event.target.value)}
                                    autoFocus
                                  >
                                    {SCANNER_MACD_DIVERGENCE_SIGNALS.map((signal) => (
                                      <option key={signal} value={signal}>
                                        {MACD_DIVERGENCE_SIGNAL_LABELS[signal]}
                                      </option>
                                    ))}
                                  </select>
                                </label>
                                <label className={styles.editorField}>
                                  <span>Timeframe</span>
                                  <select
                                    aria-label={`${FILTER_LABELS[editingField]} timeframe`}
                                    value={editingTimeframe}
                                    onChange={(event) =>
                                      changeEditingTimeframe(
                                        event.target.value as ScannerIndicatorTimeframe,
                                      )
                                    }
                                  >
                                    {SCANNER_MACD_DIVERGENCE_TIMEFRAMES.map((timeframe) => (
                                      <option key={timeframe} value={timeframe}>
                                        {INDICATOR_TIMEFRAME_LABELS[timeframe]}
                                      </option>
                                    ))}
                                  </select>
                                </label>
                              </div>
                              <p className={styles.numericHint}>
                                {MACD_DIVERGENCE_HINTS[editingField]}
                              </p>
                            </>
                          ) : isScannerSupertrendField(editingField) ? (
                            <>
                              <div className={styles.valueFields}>
                                <label className={styles.editorField}>
                                  <span>Direction</span>
                                  <select
                                    aria-label="Supertrend direction"
                                    value={editingValue}
                                    onChange={(event) => setEditingValue(event.target.value)}
                                    autoFocus
                                  >
                                    {Object.entries(SUPERTREND_DIRECTION_LABELS).map(
                                      ([value, label]) => (
                                        <option key={value} value={value}>
                                          {label}
                                        </option>
                                      ),
                                    )}
                                  </select>
                                </label>
                                <label className={styles.editorField}>
                                  <span>Timeframe</span>
                                  <select
                                    aria-label="Supertrend timeframe"
                                    value={
                                      editingSupertrendAllTimeframes ? 'all' : editingTimeframe
                                    }
                                    onChange={(event) => {
                                      if (event.target.value === 'all') {
                                        setEditingSupertrendAllTimeframes(true);
                                        setEditingSupertrendAgeMode('current');
                                        return;
                                      }
                                      setEditingSupertrendAllTimeframes(false);
                                      changeEditingTimeframe(
                                        event.target.value as ScannerIndicatorTimeframe,
                                      );
                                    }}
                                  >
                                    {SCANNER_INDICATOR_TIMEFRAMES.map((timeframe) => (
                                      <option key={timeframe} value={timeframe}>
                                        {INDICATOR_TIMEFRAME_LABELS[timeframe]}
                                      </option>
                                    ))}
                                    <option value="all">All timeframes</option>
                                  </select>
                                </label>
                                <label className={styles.editorField}>
                                  <span>Trend state</span>
                                  <select
                                    aria-label="Trend state"
                                    value={editingSupertrendAgeMode}
                                    disabled={editingSupertrendAllTimeframes}
                                    onChange={(event) =>
                                      setEditingSupertrendAgeMode(
                                        event.target.value as SupertrendAgeMode,
                                      )
                                    }
                                  >
                                    <option value="current">Current trend</option>
                                    <option value="first">First candle after flip</option>
                                    <option value="exact">Exact candles since flip</option>
                                  </select>
                                </label>
                              </div>
                              {editingSupertrendAgeMode === 'exact' &&
                                !editingSupertrendAllTimeframes && (
                                  <label className={styles.editorField}>
                                    <span>Candles since flip</span>
                                    <input
                                      aria-label="Candles since flip"
                                      type="text"
                                      inputMode="numeric"
                                      value={editingSupertrendAge}
                                      aria-invalid={
                                        parseScannerSupertrendAge(editingSupertrendAge) === null
                                      }
                                      aria-describedby="scanner-supertrend-age-hint"
                                      onChange={(event) =>
                                        setEditingSupertrendAge(event.target.value)
                                      }
                                      placeholder="2"
                                    />
                                  </label>
                                )}
                              <p id="scanner-supertrend-age-hint" className={styles.numericHint}>
                                {editingSupertrendAgeMode === 'exact' &&
                                  parseScannerSupertrendAge(editingSupertrendAge) === null &&
                                  `Enter a whole number from 1 to ${SCANNER_MAX_SUPERTREND_AGE}. `}
                                Uses the chart&apos;s built-in Supertrend settings (ATR 10, factor
                                3). The flip candle is candle 1; exact ages run through{' '}
                                {SCANNER_MAX_SUPERTREND_AGE}. All timeframes requires the same
                                direction on every supported scanner timeframe.
                              </p>
                            </>
                          ) : isScannerCrossField(editingField) ? (
                            <label className={styles.editorField}>
                              <span>Direction</span>
                              <select
                                aria-label="Direction"
                                value={editingValue}
                                onChange={(event) => setEditingValue(event.target.value)}
                                autoFocus
                              >
                                {Object.entries(CROSS_DIRECTION_LABELS).map(([value, label]) => (
                                  <option key={value} value={value}>
                                    {label}
                                  </option>
                                ))}
                              </select>
                            </label>
                          ) : (
                            <>
                              {isBollingerLayout && (
                                <label className={styles.editorField}>
                                  <span>Plot</span>
                                  <select
                                    aria-label="Plot"
                                    value={editingLine}
                                    onChange={(event) => setEditingLine(event.target.value)}
                                  >
                                    {SCANNER_INDICATOR_LINES.bollingerBands?.map((line) => (
                                      <option key={line} value={line}>
                                        {TARGET_LINE_LABELS[line] ?? line}
                                      </option>
                                    ))}
                                  </select>
                                </label>
                              )}
                              <label className={styles.editorField}>
                                <span>Condition</span>
                                <select
                                  value={editingOperator}
                                  onChange={(event) =>
                                    changeEditingOperator(
                                      event.target.value as ScannerFilterOperator,
                                    )
                                  }
                                >
                                  {scannerFilterOperatorsFor(editingField).map((operator) => (
                                    <option key={operator} value={operator}>
                                      {operatorLabel(operator, comparableIndicatorField !== null)}
                                    </option>
                                  ))}
                                </select>
                              </label>
                              {!isBollingerLayout &&
                                isScannerPercentOperator(editingOperator) &&
                                percentBoundFields}
                              {comparableIndicatorField && (
                                <div className={styles.targetFields}>
                                  <label className={styles.editorField}>
                                    <span>Target</span>
                                    <select
                                      aria-label="Target"
                                      value={editingTarget}
                                      onChange={(event) =>
                                        changeEditingTarget(
                                          event.target.value as ScannerFilterTarget,
                                        )
                                      }
                                    >
                                      {editingPriceTargets.length > 0 && (
                                        <optgroup label="Target">
                                          {editingPriceTargets.map((target) => (
                                            <option key={target} value={target}>
                                              {TARGET_LABELS[target]}
                                            </option>
                                          ))}
                                        </optgroup>
                                      )}
                                      {editingIndicatorTargets.length > 0 && (
                                        <optgroup
                                          label={
                                            editingPriceTargets.length > 0 ? 'Indicators' : 'Target'
                                          }
                                        >
                                          {editingIndicatorTargets.map((target) => (
                                            <option key={target} value={target}>
                                              {TARGET_LABELS[target]}
                                            </option>
                                          ))}
                                        </optgroup>
                                      )}
                                    </select>
                                  </label>
                                  {SCANNER_TARGET_LENGTHS[editingTarget] && (
                                    <label className={styles.editorField}>
                                      <span>Target length</span>
                                      <select
                                        aria-label="Target length"
                                        value={editingTargetLength}
                                        onChange={(event) =>
                                          setEditingTargetLength(event.target.value)
                                        }
                                      >
                                        {SCANNER_TARGET_LENGTHS[editingTarget]?.map((length) => (
                                          <option key={length} value={length}>
                                            {length}
                                          </option>
                                        ))}
                                      </select>
                                    </label>
                                  )}
                                  {isScannerIndicatorTarget(editingTarget) && (
                                    <label className={styles.editorField}>
                                      <span>Target timeframe</span>
                                      <select
                                        aria-label="Target timeframe"
                                        value={editingTargetTimeframe || editingTimeframe}
                                        onChange={(event) =>
                                          setEditingTargetTimeframe(
                                            event.target.value === editingTimeframe
                                              ? ''
                                              : event.target.value,
                                          )
                                        }
                                      >
                                        {SCANNER_INDICATOR_TIMEFRAMES.map((timeframe) => (
                                          <option key={timeframe} value={timeframe}>
                                            {INDICATOR_TIMEFRAME_LABELS[timeframe]}
                                          </option>
                                        ))}
                                      </select>
                                    </label>
                                  )}
                                  {SCANNER_TARGET_LINES[editingTarget] && (
                                    <label className={styles.editorField}>
                                      <span>Target line</span>
                                      <select
                                        aria-label="Target line"
                                        value={editingTargetLine}
                                        onChange={(event) =>
                                          setEditingTargetLine(event.target.value)
                                        }
                                      >
                                        {SCANNER_TARGET_LINES[editingTarget]?.map((line) => (
                                          <option key={line} value={line}>
                                            {TARGET_LINE_LABELS[line] ?? line}
                                          </option>
                                        ))}
                                      </select>
                                    </label>
                                  )}
                                </div>
                              )}
                              {/* The reference names the target before the bounds. */}
                              {isBollingerLayout &&
                                isScannerPercentOperator(editingOperator) &&
                                percentBoundFields}
                              {editingNeedsValue && !isScannerPercentOperator(editingOperator) && (
                                <>
                                  <div className={styles.valueFields}>
                                    <div
                                      className={styles.editorField}
                                      data-invalid={editingValueInvalid || undefined}
                                    >
                                      <span>
                                        {isScannerRangeOperator(editingOperator) ? 'From' : 'Value'}
                                      </span>
                                      {renderValueField(
                                        isScannerRangeOperator(editingOperator) ? 'From' : 'Value',
                                        editingValue,
                                        setEditingValue,
                                        editingValueInvalid,
                                        true,
                                      )}
                                    </div>
                                    {isScannerRangeOperator(editingOperator) && (
                                      <div
                                        className={styles.editorField}
                                        data-invalid={editingValueToInvalid || undefined}
                                      >
                                        <span>To</span>
                                        {renderValueField(
                                          'To',
                                          editingValueTo,
                                          setEditingValueTo,
                                          editingValueToInvalid,
                                        )}
                                      </div>
                                    )}
                                  </div>
                                  {editingValueError && (
                                    <p
                                      className={`${styles.numericHint} ${styles.valueError}`}
                                      id={VALUE_ERROR_ID}
                                      role="alert"
                                    >
                                      {editingValueError.message}
                                    </p>
                                  )}
                                </>
                              )}
                            </>
                          )}
                          {slopeField && (
                            <>
                              <div className={styles.valueFields}>
                                <label className={styles.editorField}>
                                  <span>And its own slope</span>
                                  <select
                                    aria-label="Slope"
                                    value={editingSlopeOperator}
                                    onChange={(event) =>
                                      changeEditingSlopeOperator(event.target.value)
                                    }
                                  >
                                    <option value="">No slope condition</option>
                                    {SCANNER_SLOPE_OPERATORS.map((operator) => (
                                      <option key={operator} value={operator}>
                                        {SLOPE_OPERATOR_LABELS[operator]}
                                      </option>
                                    ))}
                                  </select>
                                </label>
                                {editingSlopeOperator && (
                                  <label className={styles.editorField}>
                                    <span>Bars ago</span>
                                    <input
                                      aria-label="Bars ago"
                                      type="text"
                                      inputMode="numeric"
                                      value={editingSlopeLookback}
                                      onChange={(event) =>
                                        setEditingSlopeLookback(event.target.value)
                                      }
                                      placeholder="10"
                                    />
                                  </label>
                                )}
                              </div>
                              {editingSlopeOperator &&
                                isScannerPercentOperator(
                                  editingSlopeOperator as ScannerFilterOperator,
                                ) && (
                                  <div className={styles.valueFields}>
                                    <label className={styles.editorField}>
                                      <span>Move from %</span>
                                      <input
                                        aria-label="Slope move from"
                                        type="text"
                                        inputMode="decimal"
                                        value={editingSlopeValue}
                                        onChange={(event) =>
                                          setEditingSlopeValue(event.target.value)
                                        }
                                        placeholder="0"
                                      />
                                    </label>
                                    <label className={styles.editorField}>
                                      <span>Move to %</span>
                                      <input
                                        aria-label="Slope move to"
                                        type="text"
                                        inputMode="decimal"
                                        value={editingSlopeValueTo}
                                        onChange={(event) =>
                                          setEditingSlopeValueTo(event.target.value)
                                        }
                                        placeholder="Any"
                                      />
                                    </label>
                                  </div>
                                )}
                              {editingSlopeOperator && (
                                <p className={styles.numericHint}>
                                  {INDICATOR_SHORT_LABELS[slopeField]}{' '}
                                  {editingLength || SCANNER_INDICATOR_DEFAULT_LENGTH[slopeField]}{' '}
                                  today against itself {editingSlopeLookback.trim() || '10'} daily
                                  bars ago, rebuilt from daily closes. Up to{' '}
                                  {SCANNER_MAX_SLOPE_LOOKBACK} bars.
                                </p>
                              )}
                            </>
                          )}
                          {isScannerCrossField(editingField) &&
                            editingLength === editingLength2 && (
                              <p className={styles.numericHint}>
                                Fast and slow lengths must be different.
                              </p>
                            )}
                          {isScannerBreakLevelField(editingField) &&
                            (editingPivotBarsIncomplete ? (
                              <p className={styles.numericHint}>
                                Left and right bars must be whole bars, 1–{SCANNER_MAX_PIVOT_BARS}.
                              </p>
                            ) : (
                              <p className={styles.numericHint}>
                                Distance from the last price to the most recent confirmed pivot{' '}
                                {isScannerResistanceLevelField(editingField) ? 'high' : 'low'}, with{' '}
                                {editingLength} bars left and {editingLength2} right, rebuilt from{' '}
                                {INDICATOR_TIMEFRAME_SUMMARIES[editingTimeframe]} bars exactly as
                                the S/R Breaks indicator draws it. Positive means the level is still{' '}
                                {isScannerResistanceLevelField(editingField) ? 'above' : 'below'}{' '}
                                price; negative means price already broke it.
                              </p>
                            ))}
                          {isScannerMultiTimeframeLevelField(editingField) && (
                            <p id="scanner-snr-period-hint" className={styles.numericHint}>
                              {editingMultiTimeframePeriodIncomplete &&
                                `Enter a whole number from 1 to ${SCANNER_MAX_MULTI_TIMEFRAME_PERIOD}. `}
                              {editingMultiTimeframeValueIncomplete &&
                                'Enter a valid percentage in each value field. '}
                              Distance from the last price to the latest rolling{' '}
                              {isScannerResistanceLevelField(editingField) ? 'high' : 'low'} on{' '}
                              {INDICATOR_TIMEFRAME_SUMMARIES[editingTimeframe]} bars. The SNR
                              indicator retains the level until another{' '}
                              {editingLength || SCANNER_MULTI_TIMEFRAME_PERIOD_DEFAULT}-bar{' '}
                              {isScannerResistanceLevelField(editingField) ? 'high' : 'low'} occurs.
                              Positive means the level is still{' '}
                              {isScannerResistanceLevelField(editingField) ? 'above' : 'below'}{' '}
                              price; negative means price has broken it.
                            </p>
                          )}
                          {isScannerVolumeLevelField(editingField) && (
                            <p className={styles.numericHint}>
                              Distance from the last price to the <strong>strongest</strong>{' '}
                              volume-scored{' '}
                              {isScannerResistanceLevelField(editingField)
                                ? 'resistance above'
                                : 'support below'}{' '}
                              the last bar — not the nearest one. Daily, weekly and monthly levels
                              are all derived from the same daily history and merged into one set
                              of zones, so the answer does not change with the timeframe you are
                              looking at, and each zone is rated 1-10 on one scale across the whole
                              market.{' '}
                              {Number(editingMinStrength) <= SCANNER_VOLUME_LEVEL_STRENGTH_DEFAULT
                                ? 'Every zone counts here; raise the minimum strength to screen out the weak ones.'
                                : `Symbols whose strongest ${
                                    isScannerResistanceLevelField(editingField)
                                      ? 'resistance'
                                      : 'support'
                                  } rates below ${editingMinStrength} are excluded.`}{' '}
                              Positive means the zone is still ahead; negative means price already
                              crossed it. The results show each match&apos;s strength, 8 DWM being
                              a zone rated 8 that all three timeframes found.
                            </p>
                          )}
                          {isScannerVolumeLevelField(editingField) && (
                            <details
                              className={styles.trendlineSettings}
                              open={volumeZoneSettingsOpen}
                              onToggle={(event) =>
                                setVolumeZoneSettingsOpen(event.currentTarget.open)
                              }
                            >
                              <summary>
                                S/R Vol settings
                                <span className={styles.trendlineStatus}>
                                  {editingVolumeZoneCustom ? 'Custom' : 'Defaults'}
                                </span>
                              </summary>
                              <div className={styles.trendlineGrid}>
                                {VOLUME_ZONE_SETTING_FIELDS.map(({ key, label }) => {
                                  const limits = VOLUME_ZONE_INPUT_LIMITS[key];
                                  return (
                                    <label
                                      key={key}
                                      className={styles.editorField}
                                      data-invalid={
                                        Boolean(editingVolumeZoneErrors[key]) || undefined
                                      }
                                    >
                                      <span>{label}</span>
                                      <input
                                        aria-label={label}
                                        aria-invalid={
                                          Boolean(editingVolumeZoneErrors[key]) || undefined
                                        }
                                        aria-describedby="scanner-volume-zone-hint"
                                        title={`${limits.min}–${limits.max}`}
                                        type="text"
                                        inputMode={
                                          isVolumeZoneIntegerOption(key) ? 'numeric' : 'decimal'
                                        }
                                        value={editingVolumeZoneDraft[key]}
                                        onChange={(event) =>
                                          setEditingVolumeZoneDraft((current) => ({
                                            ...current,
                                            [key]: event.target.value,
                                          }))
                                        }
                                      />
                                    </label>
                                  );
                                })}
                              </div>
                              <p className={styles.numericHint} id="scanner-volume-zone-hint">
                                {Object.values(editingVolumeZoneErrors).join(' ') ||
                                  'History is counted in each timeframe\u2019s own bars, so 300 is 300 daily, 300 weekly and 300 monthly bars of the same daily history. Min strength here prunes the zones the study keeps; the one above screens which symbols answer.'}
                              </p>
                              <button
                                className={styles.trendlineReset}
                                type="button"
                                onClick={() =>
                                  setEditingVolumeZoneDraft(
                                    volumeZoneOptionDraft(editingVolumeZoneSeed ?? undefined),
                                  )
                                }
                              >
                                Reset defaults
                              </button>
                            </details>
                          )}
                          {editingField === 'vwap' && (
                            <>
                              <p className={styles.numericHint}>
                                {describeVwapPlot(editingLine, editingVwapDraft)}
                              </p>
                              <details
                                className={styles.trendlineSettings}
                                open={vwapSettingsOpen}
                                onToggle={(event) => setVwapSettingsOpen(event.currentTarget.open)}
                              >
                                <summary>
                                  VWAP settings
                                  <span className={styles.trendlineStatus}>
                                    {editingVwapCustom ? 'Custom' : 'Defaults'}
                                  </span>
                                </summary>
                                <div className={`${styles.trendlineGrid} ${styles.vwapGrid}`}>
                                  <label className={styles.editorField}>
                                    <span>Anchor Period</span>
                                    <select
                                      aria-label="Anchor Period"
                                      aria-describedby="scanner-vwap-anchor-note"
                                      value={editingVwapDraft.anchor}
                                      onChange={(event) =>
                                        setEditingVwapDraft((current) => ({
                                          ...current,
                                          anchor: event.target.value as VwapOptionDraft['anchor'],
                                        }))
                                      }
                                    >
                                      {VWAP_CALENDAR_ANCHORS.map((anchor) => (
                                        <option key={anchor} value={anchor}>
                                          {VWAP_ANCHOR_LABELS[anchor]}
                                        </option>
                                      ))}
                                      {isVwapEarningsAvailable ? (
                                        <option value="earnings">Earnings (stocks only)</option>
                                      ) : (
                                        <optgroup label="Stocks only" disabled>
                                          <option value="earnings" disabled>
                                            {VWAP_ANCHOR_LABELS.earnings}
                                          </option>
                                        </optgroup>
                                      )}
                                      <optgroup label="No dividend or split history" disabled>
                                        <option value="dividends" disabled>
                                          {VWAP_ANCHOR_LABELS.dividends}
                                        </option>
                                        <option value="splits" disabled>
                                          {VWAP_ANCHOR_LABELS.splits}
                                        </option>
                                      </optgroup>
                                    </select>
                                  </label>
                                  {/* Stated, not offered: the snapshot stores (H + L + C)/3 only. */}
                                  <div
                                    className={`${styles.editorField} ${styles.vwapFixed}`}
                                    role="note"
                                    aria-label="Source (H + L + C)/3"
                                  >
                                    <span>Source</span>
                                    <strong>(H + L + C)/3</strong>
                                  </div>
                                  <label
                                    className={`${styles.editorField} ${
                                      isEditingVwapBand ? '' : styles.vwapDependentOff
                                    }`}
                                  >
                                    <span>Bands Calculation Mode</span>
                                    <select
                                      aria-label="Bands Calculation Mode"
                                      aria-describedby="scanner-vwap-band-note"
                                      disabled={!isEditingVwapBand}
                                      value={editingVwapDraft.bandsMode}
                                      onChange={(event) =>
                                        setEditingVwapDraft((current) => ({
                                          ...current,
                                          bandsMode: event.target.value as VwapBandsMode,
                                        }))
                                      }
                                    >
                                      {VWAP_BANDS_MODES.map((mode) => (
                                        <option key={mode} value={mode}>
                                          {VWAP_BANDS_MODE_LABELS[mode]}
                                        </option>
                                      ))}
                                    </select>
                                  </label>
                                  <label
                                    className={`${styles.editorField} ${
                                      isEditingVwapBand ? '' : styles.vwapDependentOff
                                    }`}
                                    data-invalid={Boolean(editingVwapError) || undefined}
                                  >
                                    <span>Bands Multiplier</span>
                                    <input
                                      aria-label="Bands Multiplier"
                                      aria-describedby={
                                        editingVwapError
                                          ? 'scanner-vwap-band-note scanner-vwap-error'
                                          : 'scanner-vwap-band-note'
                                      }
                                      aria-invalid={Boolean(editingVwapError) || undefined}
                                      disabled={!isEditingVwapBand}
                                      type="number"
                                      inputMode="decimal"
                                      min="0"
                                      step="0.5"
                                      value={editingVwapDraft.bandMultiplier}
                                      onChange={(event) =>
                                        setEditingVwapDraft((current) => ({
                                          ...current,
                                          bandMultiplier: event.target.value,
                                        }))
                                      }
                                    />
                                  </label>
                                </div>
                                <p className={styles.numericHint}>
                                  <span id="scanner-vwap-band-note">{VWAP_BANDS_NOTE}</span>{' '}
                                  <span id="scanner-vwap-anchor-note">{VWAP_ANCHOR_NOTE}</span>
                                </p>
                                <button
                                  className={styles.trendlineReset}
                                  type="button"
                                  onClick={() => setEditingVwapDraft(editingVwapSeed)}
                                >
                                  Reset defaults
                                </button>
                              </details>
                              {editingVwapError && (
                                <p
                                  className={`${styles.numericHint} ${styles.vwapError}`}
                                  role="alert"
                                  id="scanner-vwap-error"
                                >
                                  {editingVwapError}
                                </p>
                              )}
                            </>
                          )}
                          {isScannerTrendlineLevelField(editingField) && (
                            <p className={styles.numericHint}>
                              {editingTrendlineCross
                                ? `Fires on the bar price goes through the nearest ${
                                    isScannerResistanceLevelField(editingField)
                                      ? 'resistance'
                                      : 'support'
                                  } trend line, rebuilt from ${
                                    INDICATOR_TIMEFRAME_SUMMARIES[editingTimeframe]
                                  } bars with ${editingTrendlineGeometry}.`
                                : `Distance from the last price to the nearest ${
                                    isScannerResistanceLevelField(editingField)
                                      ? 'resistance'
                                      : 'support'
                                  } trend line, rebuilt from ${
                                    INDICATOR_TIMEFRAME_SUMMARIES[editingTimeframe]
                                  } bars with ${editingTrendlineGeometry}. Positive means the line is still ahead; negative means price already broke through it.`}{' '}
                              The indicator keeps only currently valid geometry, so a break it finds
                              is always a fresh one.
                            </p>
                          )}
                          {editingInputHint && (
                            <p className={styles.numericHint}>{editingInputHint}</p>
                          )}
                          <div className={styles.editorActions}>
                            {editingFilterIdentity && (
                              <button
                                className={styles.removeFilterButton}
                                type="button"
                                onClick={() => {
                                  removeFieldFilter(editingField, editingFilterIdentity);
                                  closeFilterMenu(true);
                                }}
                              >
                                Remove
                              </button>
                            )}
                            <button
                              className={styles.applyFilterButton}
                              type="button"
                              disabled={
                                (editingNeedsValue &&
                                  !editingValue.trim() &&
                                  editingSlopeFilter === null) ||
                                editingSlopeIncomplete ||
                                editingPivotBarsIncomplete ||
                                editingMultiTimeframePeriodIncomplete ||
                                editingMultiTimeframeValueIncomplete ||
                                editingSupertrendAgeIncomplete ||
                                editingVolumeZoneIncomplete ||
                                editingVwapError !== null ||
                                editingValueError !== null ||
                                editingProScriptIncomplete ||
                                (isScannerCrossField(editingField) &&
                                  editingLength === editingLength2) ||
                                (isScannerRangeOperator(editingOperator) && !editingValueTo.trim())
                              }
                              onClick={() => applyFieldFilter()}
                            >
                              Apply
                            </button>
                          </div>
                        </>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
            <button
              className={styles.strategiesButton}
              type="button"
              aria-expanded={filterMenuOpen && strategiesOnly}
              aria-controls={FILTER_DIALOG_ID}
              aria-haspopup="dialog"
              onClick={(event) => toggleFilterList(STRATEGIES_OPENER, event.currentTarget)}
            >
              Strategies
              <ChevronDown size={13} strokeWidth={2} aria-hidden="true" />
            </button>
            <button
              className={styles.resetButton}
              type="button"
              aria-label="Reset options"
              onClick={resetFilters}
            >
              Reset
            </button>
            {activeFieldFilters.length > 0 && (
              <div className={styles.appliedFilterRow} role="group" aria-label="Applied filters">
                {activeFieldFilters.map((filter) => {
                  const filterIdentity = scannerFilterIdentity(filter);
                  const opener = `active:${filterIdentity}`;
                  const summary = filterSummary(filter);
                  // A counted chip ("Sector · 3 sectors") names what it counts on hover.
                  const title =
                    (filter.values?.length ?? 0) > 1
                      ? `${FILTER_LABELS[filter.field]}: ${filter.values?.join(', ')}`
                      : summary;
                  return (
                    <div className={styles.activeFilter} key={filterIdentity}>
                      <button
                        type="button"
                        title={title}
                        aria-expanded={filterMenuOpen && filterMenuOpener === opener}
                        aria-controls={FILTER_DIALOG_ID}
                        aria-haspopup="dialog"
                        onClick={(event) => {
                          filterMenuTriggerRef.current = event.currentTarget;
                          setFilterMenuOpen(true);
                          setFilterMenuOpener(opener);
                          openFilterEditor(filter.field, filterIdentity);
                        }}
                      >
                        {summary}
                      </button>
                      <button
                        type="button"
                        aria-label={
                          isScannerMacdDivergenceField(filter.field)
                            ? `Remove ${FILTER_LABELS[filter.field]} filter · ${summary.replace(`${FILTER_LABELS[filter.field]} `, '')}`
                            : `Remove ${FILTER_LABELS[filter.field]} filter`
                        }
                        onClick={() => {
                          if (filterMenuOpener === opener) closeFilterMenu(false);
                          removeFieldFilter(filter.field, filterIdentity);
                          window.requestAnimationFrame(() => addFilterButtonRef.current?.focus());
                        }}
                      >
                        <X size={13} />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        <ScannerNotices
          exportError={exportError}
          localSeries={localSeries}
          warnings={warnings}
        />

        <ScannerViewBar
          canExport={rows.length > 0 && !error}
          exportFormat={exportFormat}
          exportStatusMessage={exportStatusMessage}
          onChangeTableView={changeTableView}
          onExport={(format) => void requestScannerExport(format)}
          onRefresh={refreshScanner}
          tableView={tableView}
          updatedAt={updatedAt}
        />

        <ScannerResultsTable
          columns={tableColumns}
          error={error}
          filters={filters}
          hasMore={hasMore}
          localSeries={localSeries}
          loadMoreError={loadMoreError}
          loadMoreRef={loadMoreRef}
          loading={loading}
          onOpenChart={openChart}
          onRefresh={refreshScanner}
          onResetFilters={resetFilters}
          onRetryLoadMore={retryLoadMore}
          onSort={changeSort}
          rows={rows}
          total={total}
        />
      </section>
    </main>
  );
}

/**
 * The screener sits outside the free tier — a signed-out visitor gets the daily
 * chart and drawing tools on `/`, and this page behind an account wall.
 * Both render in the chart's own theme, so leaving the chart never changes polarity.
 */
export function ScannerClient() {
  const theme = useChartTheme();
  return (
    <AuthGate feature="the Screener" theme={theme}>
      <ScannerWorkspace theme={theme} />
    </AuthGate>
  );
}
