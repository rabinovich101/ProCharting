import {
  isScannerBreakLevelField,
  isScannerComparableIndicatorField,
  isScannerCrossField,
  isScannerExtremeDistanceField,
  isScannerIndicatorField,
  isScannerIndicatorTarget,
  isScannerMacdDivergenceField,
  isScannerMultiTimeframeLevelField,
  isScannerNewExtremeField,
  isScannerPriceRangeField,
  isScannerProScriptSignalField,
  isScannerSlopeField,
  isScannerSupertrendField,
  isScannerTimeframePercentField,
  isScannerTrendlineLevelField,
  isScannerVolumeLevelField,
  scannerFilterOperatorsFor,
  scannerFilterTargetsFor,
  scannerLevelSort,
  scannerSupertrendAgeColumn,
  scannerTimeframePercentColumn,
  scannerVolumeLevelStrengthSort,
  SCANNER_ASSET_GROUPS,
  SCANNER_CANDLESTICK_PATTERNS,
  SCANNER_CROSS_DIRECTIONS,
  SCANNER_CROSS_DEFAULT_SLOW_LENGTH,
  SCANNER_DEFAULT_EXTREME_PERIOD,
  SCANNER_DEFAULT_INDICATOR_TIMEFRAME,
  SCANNER_EXTREME_PERIOD_LIMITS,
  SCANNER_EXTREME_PERIODS,
  SCANNER_INDICATOR_DEFAULT_LENGTH,
  SCANNER_INDICATOR_LENGTHS,
  SCANNER_INDICATOR_LINES,
  SCANNER_INDICATOR_TIMEFRAMES,
  SCANNER_MACD_DIVERGENCE_SIGNALS,
  SCANNER_MAX_DYNAMIC_INDICATOR_COLUMNS,
  SCANNER_MAX_MULTI_TIMEFRAME_PERIOD,
  SCANNER_MAX_PIVOT_BARS,
  SCANNER_MULTI_TIMEFRAME_LEVEL_TIMEFRAMES,
  SCANNER_MULTI_TIMEFRAME_PERIOD_DEFAULT,
  SCANNER_PIVOT_BARS_DEFAULT,
  SCANNER_PROSCRIPT_SIGNALS,
  SCANNER_PROSCRIPT_SIGNAL_TIMEFRAMES,
  SCANNER_SECTORS,
  SCANNER_SORT_KEYS,
  SCANNER_TARGET_LENGTHS,
  SCANNER_TARGET_LINES,
  SCANNER_TIMEFRAME_PERCENT_FIELDS,
  type ScannerFilterField,
  type ScannerFieldFilter,
} from '@/lib/scanner';
import { SCANNER_INDEXES } from '@/lib/scannerIndexes';
import { MCP_SCANNER_FILTER_FIELDS, MCP_SCANNER_FILTER_PROPERTIES } from './scanner-schema';
import {
  MCP_SCANNER_MAX_FILTERS,
  MCP_SCANNER_MAX_ROWS,
  rejectUnknownScannerKeys,
} from './scanner-input';

export const MCP_SCANNER_CANONICAL_SORT_KEYS = Array.from(
  new Set([
    ...SCANNER_SORT_KEYS,
    ...SCANNER_TIMEFRAME_PERCENT_FIELDS.flatMap((field) =>
      SCANNER_INDICATOR_TIMEFRAMES.flatMap((timeframe) => {
        const column = scannerTimeframePercentColumn(field, timeframe);
        return column ? [column] : [];
      }),
    ),
    ...SCANNER_INDICATOR_TIMEFRAMES.map((timeframe) => scannerSupertrendAgeColumn(timeframe)),
  ]),
);
// The shared runtime guard resolves the complete identity, including custom decimal geometry.
export const MCP_SCANNER_LEVEL_SORT_PATTERN =
  '^level(?:Strength)?:[A-Za-z][A-Za-z0-9]*(?::[A-Za-z0-9.,@|_-]+)+$';
/** The Price range column of one window, `priceRange|30D`; it needs a chip on that window. */
export const MCP_SCANNER_PRICE_RANGE_SORT_PATTERN = '^priceRange\\|(?:All|[1-9][0-9]{0,3}[DWMY])$';

const scannerFieldCapabilities = (field: ScannerFilterField): Record<string, unknown> => {
  const specialValues =
    isScannerCrossField(field) || isScannerSupertrendField(field)
      ? SCANNER_CROSS_DIRECTIONS
      : isScannerMacdDivergenceField(field)
        ? SCANNER_MACD_DIVERGENCE_SIGNALS
        : isScannerProScriptSignalField(field)
          ? SCANNER_PROSCRIPT_SIGNALS
          : undefined;
  const indicator = isScannerIndicatorField(field);
  const hasTimeframe =
    indicator ||
    isScannerBreakLevelField(field) ||
    isScannerTrendlineLevelField(field) ||
    isScannerSupertrendField(field) ||
    isScannerMacdDivergenceField(field) ||
    field === 'candlestickPattern' ||
    isScannerTimeframePercentField(field);
  const timeframes = isScannerMultiTimeframeLevelField(field)
    ? SCANNER_MULTI_TIMEFRAME_LEVEL_TIMEFRAMES
    : isScannerProScriptSignalField(field)
      ? SCANNER_PROSCRIPT_SIGNAL_TIMEFRAMES
      : hasTimeframe
        ? SCANNER_INDICATOR_TIMEFRAMES
        : undefined;
  const operators = specialValues ? ['is'] : scannerFilterOperatorsFor(field);
  return {
    field,
    operators: field === 'analystRating' ? [...operators, 'missing'] : operators,
    ...(specialValues ? { values: specialValues } : {}),
    ...(timeframes ? { timeframes, defaultTimeframe: SCANNER_DEFAULT_INDICATOR_TIMEFRAME } : {}),
    ...(indicator
      ? {
          lengths: SCANNER_INDICATOR_LENGTHS[field],
          defaultLength: SCANNER_INDICATOR_DEFAULT_LENGTH[field],
          lines: SCANNER_INDICATOR_LINES[field] ?? [],
        }
      : {}),
    ...(isScannerCrossField(field)
      ? {
          lengths2: SCANNER_INDICATOR_LENGTHS[field],
          defaultLength2: SCANNER_CROSS_DEFAULT_SLOW_LENGTH,
        }
      : {}),
    ...(isScannerComparableIndicatorField(field)
      ? {
          targets: scannerFilterTargetsFor(field).map((target) => ({
            target,
            lengths: SCANNER_TARGET_LENGTHS[target] ?? [],
            lines: SCANNER_TARGET_LINES[target] ?? [],
            ...(isScannerIndicatorTarget(target)
              ? { timeframes: SCANNER_INDICATOR_TIMEFRAMES }
              : {}),
          })),
        }
      : {}),
    ...(isScannerBreakLevelField(field)
      ? {
          length: {
            minimum: 1,
            maximum: SCANNER_MAX_PIVOT_BARS,
            default: SCANNER_PIVOT_BARS_DEFAULT,
          },
          length2: {
            minimum: 1,
            maximum: SCANNER_MAX_PIVOT_BARS,
            default: SCANNER_PIVOT_BARS_DEFAULT,
          },
        }
      : {}),
    ...(isScannerMultiTimeframeLevelField(field)
      ? {
          length: {
            minimum: 1,
            maximum: SCANNER_MAX_MULTI_TIMEFRAME_PERIOD,
            default: SCANNER_MULTI_TIMEFRAME_PERIOD_DEFAULT,
          },
        }
      : {}),
    ...(isScannerNewExtremeField(field) ||
    isScannerExtremeDistanceField(field) ||
    isScannerPriceRangeField(field)
      ? {
          period: {
            parameter: isScannerNewExtremeField(field) ? 'value' : 'length',
            presets: SCANNER_EXTREME_PERIODS,
            unitMaximums: SCANNER_EXTREME_PERIOD_LIMITS,
            default: SCANNER_DEFAULT_EXTREME_PERIOD,
            format:
              'Positive whole number followed by D, W, M or Y; or All. Calendar spans, not bar timeframes.',
          },
        }
      : {}),
    ...(field === 'candlestickPattern' ? { patterns: SCANNER_CANDLESTICK_PATTERNS } : {}),
    // Not `values`: on other fields that key lists the allowed `value` strings, and a sector
    // name is also accepted in `value`, so the vocabulary gets its own key.
    ...(field === 'sector'
      ? {
          sectors: SCANNER_SECTORS,
          note: 'List several sectors in values, with operator "is" and value "", to match any of them.',
        }
      : {}),
    ...(isScannerTrendlineLevelField(field)
      ? {
          settings: { trendlineOptions: MCP_SCANNER_FILTER_PROPERTIES.trendlineOptions },
        }
      : {}),
    ...(isScannerVolumeLevelField(field)
      ? {
          settings: {
            minStrength: MCP_SCANNER_FILTER_PROPERTIES.minStrength,
            volumeZoneOptions: MCP_SCANNER_FILTER_PROPERTIES.volumeZoneOptions,
          },
          note: 'The strongest zone merges daily, weekly and monthly history. Omit timeframe; legacy timeframe values remain readable as strength floors.',
        }
      : {}),
    ...(field === 'vwap'
      ? { settings: { vwapOptions: MCP_SCANNER_FILTER_PROPERTIES.vwapOptions } }
      : {}),
    ...(isScannerSupertrendField(field)
      ? {
          settings: {
            trendAge: MCP_SCANNER_FILTER_PROPERTIES.trendAge,
            allTimeframes: MCP_SCANNER_FILTER_PROPERTIES.allTimeframes,
          },
        }
      : {}),
    ...(isScannerSlopeField(field)
      ? {
          settings: {
            slopeOperator: MCP_SCANNER_FILTER_PROPERTIES.slopeOperator,
            slopeLookback: MCP_SCANNER_FILTER_PROPERTIES.slopeLookback,
            slopeValue: MCP_SCANNER_FILTER_PROPERTIES.slopeValue,
            slopeValueTo: MCP_SCANNER_FILTER_PROPERTIES.slopeValueTo,
          },
        }
      : {}),
    ...(isScannerProScriptSignalField(field)
      ? {
          requiredParameters: ['indicatorId', 'indicatorHash'],
          note: 'Requires an existing published study and its current source fingerprint from a saved scanner filter. This MCP does not publish or list studies. Unavailable, changed, or unsupported studies fail the scan.',
        }
      : {}),
  };
};

const TRENDLINE_EXAMPLE_FILTER: ScannerFieldFilter = {
  field: 'trendlineResistanceDistance',
  operator: 'near',
  value: '2',
  timeframe: '1W',
  trendlineOptions: { minTouches: 4 },
};
const VOLUME_ZONE_EXAMPLE_FILTER: ScannerFieldFilter = {
  field: 'srVolumeSupportDistance',
  operator: 'between',
  value: '-2',
  valueTo: '2',
  minStrength: '7',
};

export const getScannerCapabilities = (args: Record<string, unknown>) => {
  rejectUnknownScannerKeys(args, new Set(['fields']), 'get_scanner_capabilities');
  const requested = args.fields;
  if (
    requested !== undefined &&
    (!Array.isArray(requested) ||
      requested.length > MCP_SCANNER_MAX_FILTERS ||
      requested.some((field) => !(MCP_SCANNER_FILTER_FIELDS as readonly unknown[]).includes(field)))
  ) {
    throw new Error(
      `fields must be an array of at most ${MCP_SCANNER_MAX_FILTERS} supported scanner field names.`,
    );
  }
  const fields =
    requested === undefined
      ? MCP_SCANNER_FILTER_FIELDS
      : Array.from(new Set(requested as ScannerFilterField[]));
  return {
    assetGroups: SCANNER_ASSET_GROUPS,
    defaults: {
      assetGroups: ['spot', 'futures'],
      sort: 'quoteVolume',
      direction: 'desc',
      limit: 25,
      offset: 0,
    },
    limits: {
      filters: MCP_SCANNER_MAX_FILTERS,
      rows: MCP_SCANNER_MAX_ROWS,
      dynamicIndicatorColumns: SCANNER_MAX_DYNAMIC_INDICATOR_COLUMNS,
    },
    indexes: SCANNER_INDEXES.map(({ id, symbol, label }) => ({ id, symbol, label })),
    fields: fields.map(scannerFieldCapabilities),
    filterParameters: MCP_SCANNER_FILTER_PROPERTIES,
    sort: {
      keys: MCP_SCANNER_CANONICAL_SORT_KEYS,
      computed: [
        'change|<timeframe>',
        'STA or STA|<timeframe>',
        'level:<filter identity>',
        'levelStrength:<filter identity>',
        'priceRange|<window>',
      ],
      requiresMatchingFilter: true,
    },
    execution: {
      completeLocalSeries: true,
      invalidFilters: 'Rejected before market data is fetched; no conditions are silently removed.',
      stocksAndIndices:
        'Require the configured scanner service and its market-data lake. Field coverage depends on venue and available history.',
      localSeries:
        'When present, candidates/evaluated/complete describe rebuilt-condition coverage. Missing history does not imply a match.',
      indexIds: 'Union of selected index memberships. Narrows the effective market to stocks.',
    },
    examples: [
      {
        assetGroups: ['stocks'],
        filters: [TRENDLINE_EXAMPLE_FILTER],
        sort: scannerLevelSort(TRENDLINE_EXAMPLE_FILTER),
        direction: 'asc',
      },
      {
        assetGroups: ['stocks'],
        filters: [VOLUME_ZONE_EXAMPLE_FILTER],
        sort: scannerVolumeLevelStrengthSort(VOLUME_ZONE_EXAMPLE_FILTER),
        direction: 'desc',
      },
      {
        assetGroups: ['stocks'],
        filters: [
          {
            field: 'sma',
            operator: 'gt',
            value: '',
            length: '50',
            timeframe: '1D',
            target: 'sma',
            targetLength: '200',
            targetTimeframe: '1W',
          },
        ],
      },
    ],
    nextStep:
      'Call scan_market with supported settings. Use appliedQuery and nextOffset to request subsequent pages; no snapshot is pinned between calls.',
  };
};
