import {
  SCANNER_CANDLESTICK_PATTERNS,
  SCANNER_FILTER_FIELDS,
  SCANNER_FILTER_OPERATORS,
  SCANNER_FILTER_TARGETS,
  SCANNER_INDICATOR_LINE_VALUES,
  SCANNER_INDICATOR_TIMEFRAMES,
  SCANNER_MAX_PIVOT_BARS,
  SCANNER_MAX_SLOPE_LOOKBACK,
  SCANNER_MAX_SUPERTREND_AGE,
  SCANNER_PIVOT_BARS_DEFAULT,
  SCANNER_PROSCRIPT_WITHIN_DAYS_MAX,
  SCANNER_SECTORS,
  SCANNER_SLOPE_OPERATORS,
  SCANNER_VOLUME_LEVEL_STRENGTHS,
  SCANNER_VWAP_ANCHORS,
} from '@/lib/scanner';
import {
  AUTOMATIC_TREND_LINE_DEFAULT_OPTIONS,
  AUTOMATIC_TREND_LINE_INPUT_LIMITS,
  VOLUME_SUPPORT_RESISTANCE_DEFAULTS,
  VOLUME_ZONE_INPUT_LIMITS,
} from '../../../../packages/scanner-core/src/indicators';

const settingsSchema = (
  limits: Record<string, { min: number; max: number }>,
  defaults: object,
  fractionalKeys: readonly string[],
) => ({
  type: 'object',
  additionalProperties: false,
  properties: Object.fromEntries(
    Object.entries(limits).map(([key, range]) => [
      key,
      {
        type: fractionalKeys.includes(key) ? 'number' : 'integer',
        minimum: range.min,
        maximum: range.max,
        default: defaults[key as keyof typeof defaults],
      },
    ]),
  ),
});

/**
 * The scanner fields the MCP tools offer. Listing type stays on screen: it is derived from the
 * data provider's listing table, which is licensed for display, not for machine-driven use.
 */
export const MCP_SCANNER_FILTER_FIELDS = SCANNER_FILTER_FIELDS.filter(
  (field) => field !== 'listingType',
);

export const MCP_SCANNER_FILTER_PROPERTIES = {
  field: { type: 'string', enum: [...MCP_SCANNER_FILTER_FIELDS] },
  operator: { type: 'string', enum: [...SCANNER_FILTER_OPERATORS] },
  value: { type: 'string', maxLength: 80 },
  patterns: {
    type: 'array',
    items: { type: 'string', enum: SCANNER_CANDLESTICK_PATTERNS.map(({ id }) => id) },
    maxItems: SCANNER_CANDLESTICK_PATTERNS.length,
    uniqueItems: true,
    description:
      'For candlestickPattern only: match any selected pattern on the latest bar. Use operator "is", value "", and optional timeframe (default 1D). Stocks and indices only.',
  },
  values: {
    type: 'array',
    items: { type: 'string', enum: [...SCANNER_SECTORS] },
    minItems: 1,
    maxItems: SCANNER_SECTORS.length,
    uniqueItems: true,
    description:
      'For sector only: match any listed sector. Use the names exactly as get_scanner_capabilities lists them in sectors, operator "is", value "", and no other settings. Include stocks in assetGroups; rows without a sector, such as crypto, never match.',
  },
  valueTo: {
    type: 'string',
    description:
      'Second bound, for "between"/"outside" and for the upper end of a percentage band.',
  },
  length: {
    type: 'string',
    description:
      'Optional supported calculation length, fast length for SMA/EMA Cross, SNR lookback (1-500, default 34), pivot ' +
      `Left Bars for srResistanceDistance/srSupportDistance (1-${SCANNER_MAX_PIVOT_BARS}, default ${SCANNER_PIVOT_BARS_DEFAULT}), ` +
      'or the calendar window of a price-distance field or priceRangePercent (52W, 1M, 3M, 6M, All, or a count with D/W/M/Y such as 30D; default 52W).',
  },
  length2: {
    type: 'string',
    description:
      'Optional slow length for SMA/EMA Cross, or pivot Right Bars for ' +
      `srResistanceDistance/srSupportDistance (1-${SCANNER_MAX_PIVOT_BARS}, default ${SCANNER_PIVOT_BARS_DEFAULT}).`,
  },
  timeframe: {
    type: 'string',
    enum: [...SCANNER_INDICATOR_TIMEFRAMES],
    description:
      'Optional indicator timeframe, and the bars the S/R Breaks or Auto Trend Line levels are rebuilt on. Defaults to 1D. Omit for S/R Vol, which merges daily, weekly and monthly history.',
  },
  line: {
    type: 'string',
    enum: [...SCANNER_INDICATOR_LINE_VALUES],
    description:
      'Source plot of a multi-line indicator: upper/basis/lower, upper/middle/lower, conversion/base/lead1/lead2, or vwap/upper/lower for vwap.',
  },
  vwapOptions: {
    type: 'object',
    additionalProperties: false,
    properties: {
      anchor: {
        type: 'string',
        enum: [...SCANNER_VWAP_ANCHORS],
        description: 'Where the VWAP restarts. Defaults to session.',
      },
      bandsMode: {
        type: 'string',
        enum: ['stdev', 'percent'],
        description:
          'Band width unit: standard deviations of (H + L + C)/3, or percent of the VWAP. Defaults to stdev.',
      },
      bandMultiplier: {
        type: 'number',
        minimum: 0,
        description: 'Band width in that unit, any number from 0. Defaults to 1.',
      },
    },
    description:
      "For vwap only: the anchor and band settings of the chart's VWAP study. Omit for the Session VWAP.",
  },
  minStrength: {
    type: 'string',
    enum: SCANNER_VOLUME_LEVEL_STRENGTHS.map(String),
    description:
      'For S/R Vol only: minimum strength of the strongest merged zone, 1-10. Defaults to 1.',
  },
  trendlineOptions: {
    ...settingsSchema(AUTOMATIC_TREND_LINE_INPUT_LIMITS, AUTOMATIC_TREND_LINE_DEFAULT_OPTIONS, [
      'atrTolerance',
    ]),
    description:
      'For Auto Trend Lines only: shared chart geometry. Values must satisfy the shared lookback and length constraints.',
  },
  volumeZoneOptions: {
    ...settingsSchema(VOLUME_ZONE_INPUT_LIMITS, VOLUME_SUPPORT_RESISTANCE_DEFAULTS, [
      'fibWeightPercent',
      'mergePercent',
    ]),
    description:
      'For S/R Vol only: shared chart geometry. Fractional settings allow two decimal places. Zones merge daily, weekly and monthly history.',
  },
  targetTimeframe: {
    type: 'string',
    enum: [...SCANNER_INDICATOR_TIMEFRAMES],
    description:
      'Independent interval of an indicator target. Defaults to the source timeframe; cannot be used with a price or numeric target.',
  },
  indicatorId: {
    type: 'string',
    description:
      'For proscriptSignal only: published study UUID. Use the saved scanner filter identity.',
  },
  indicatorHash: {
    type: 'string',
    pattern: '^[a-f0-9]{12}$',
    description:
      'For proscriptSignal only: current published study source fingerprint. Stale or unavailable studies fail.',
  },
  withinDays: {
    type: 'string',
    description: `For proscriptSignal only: calendar days since a buy/sell marker, 1-${SCANNER_PROSCRIPT_WITHIN_DAYS_MAX}; default 30.`,
  },
  target: {
    type: 'string',
    enum: [...SCANNER_FILTER_TARGETS],
    description:
      'Series a comparable indicator is measured against. Defaults to "value" (the typed number).',
  },
  targetLength: {
    type: 'string',
    description: 'Length of the target, when the target is sma, ema, hma or bollingerBands.',
  },
  targetLine: {
    type: 'string',
    enum: [...SCANNER_INDICATOR_LINE_VALUES],
    description:
      'Line of a multi-line target: upper/basis/lower, upper/middle/lower, or conversion/base/lead1/lead2.',
  },
  slopeOperator: {
    type: 'string',
    enum: [...SCANNER_SLOPE_OPERATORS],
    description:
      "Extra condition on the average's own past, for sma/ema on the 1D timeframe: " +
      'gt/lt for higher/lower than it was, abovePercent/belowPercent for a rise/fall band.',
  },
  slopeLookback: {
    type: 'string',
    description: `How many daily bars back the slope reads, 1-${SCANNER_MAX_SLOPE_LOOKBACK}. Required by slopeOperator.`,
  },
  slopeValue: {
    type: 'string',
    description: 'Lower percentage bound of the move, for slope abovePercent/belowPercent.',
  },
  slopeValueTo: {
    type: 'string',
    description: 'Optional upper percentage bound of the move. Empty leaves the band open-ended.',
  },
  trendAge: {
    type: 'string',
    description: `For supertrend only, the exact candle count since the latest direction flip (1-${SCANNER_MAX_SUPERTREND_AGE}); "1" is the first candle.`,
  },
  allTimeframes: {
    type: 'boolean',
    enum: [true],
    description:
      'For supertrend only, require the selected direction on all scanner timeframes. Any supplied timeframe is ignored; cannot be combined with trendAge.',
  },
};
