// Shared with services/alerts, which imports this file by relative path: import only files of
// this folder by relative path (each one is copied in services/alerts/Dockerfile), never the
// app's `@/` aliases.
import {
  getChartAlertLineValueKey,
  isChartAlertLineRail,
  parseChartAlertLine,
  type ChartAlertLine,
  type ChartAlertLineRail,
} from './chart-alert-lines.ts';

export const CHART_ALERT_STORAGE_VERSION = 1 as const;
export const CHART_ALERT_MAX_ALERTS = 100;
export const CHART_ALERT_MAX_LOG_ENTRIES = 500;
export const CHART_ALERT_MAX_CONDITIONS = 10;
export const CHART_ALERT_EVERY_TIME_THROTTLE_MS = 60_000;
export const CHART_ALERT_REPEAT_THROTTLE_MS = CHART_ALERT_EVERY_TIME_THROTTLE_MS;
export const CHART_ALERT_MAX_STORAGE_LENGTH = 1_000_000;

const MAX_ID_LENGTH = 160;
const MAX_LABEL_LENGTH = 200;
const MAX_NAME_LENGTH = 240;
const MAX_MESSAGE_LENGTH = 10_000;
const MAX_WEBHOOK_URL_LENGTH = 2_048;
const MAX_SYMBOL_LENGTH = 64;
const MAX_INTERVAL_LENGTH = 32;
const MAX_DATE_TIMESTAMP = 8_640_000_000_000_000;
const SAFE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9:._/-]*$/;

const NUMBER_FORMATTER = new Intl.NumberFormat('en-US', {
  maximumFractionDigits: 10,
});

/** Stable across regenerated indicator instance IDs; changes when value-bearing inputs change. */
export const createChartAlertIndicatorSourceId = (
  definitionId: string,
  label: string,
  lineIndex: number,
): string => {
  let hash = 2_166_136_261;
  for (let index = 0; index < label.length; index += 1) {
    hash ^= label.charCodeAt(index);
    hash = Math.imul(hash, 16_777_619);
  }
  return `indicator:${definitionId}:${(hash >>> 0).toString(36)}:${lineIndex}`;
};

export type ChartAlertSourceKind = 'price' | 'volume' | 'indicator';

export interface ChartAlertSourceV1 {
  readonly id: string;
  readonly label: string;
  readonly kind: ChartAlertSourceKind;
  readonly indicatorId?: string;
  readonly lineIndex?: number;
}

export type ChartAlertSource = ChartAlertSourceV1;

export type ChartAlertComparisonOperator =
  | 'crossing'
  | 'crossing-up'
  | 'crossing-down'
  | 'greater-than'
  | 'less-than';

export type ChartAlertChannelOperator =
  | 'entering-channel'
  | 'exiting-channel'
  | 'inside-channel'
  | 'outside-channel';

export type ChartAlertMovementOperator =
  | 'moving-up'
  | 'moving-down'
  | 'moving-up-percent'
  | 'moving-down-percent';

export type ChartAlertOperator =
  | ChartAlertComparisonOperator
  | ChartAlertChannelOperator
  | ChartAlertMovementOperator;

export const CHART_ALERT_OPERATOR_OPTIONS = [
  { value: 'crossing', label: 'Crossing' },
  { value: 'crossing-up', label: 'Crossing Up' },
  { value: 'crossing-down', label: 'Crossing Down' },
  { value: 'greater-than', label: 'Greater Than' },
  { value: 'less-than', label: 'Less Than' },
  { value: 'entering-channel', label: 'Entering Channel' },
  { value: 'exiting-channel', label: 'Exiting Channel' },
  { value: 'inside-channel', label: 'Inside Channel' },
  { value: 'outside-channel', label: 'Outside Channel' },
  { value: 'moving-up', label: 'Moving Up' },
  { value: 'moving-down', label: 'Moving Down' },
  { value: 'moving-up-percent', label: 'Moving Up %' },
  { value: 'moving-down-percent', label: 'Moving Down %' },
] as const satisfies readonly { value: ChartAlertOperator; label: string }[];

export const CHART_ALERT_OPERATOR_LABELS: Readonly<Record<ChartAlertOperator, string>> = {
  crossing: 'Crossing',
  'crossing-up': 'Crossing Up',
  'crossing-down': 'Crossing Down',
  'greater-than': 'Greater Than',
  'less-than': 'Less Than',
  'entering-channel': 'Entering Channel',
  'exiting-channel': 'Exiting Channel',
  'inside-channel': 'Inside Channel',
  'outside-channel': 'Outside Channel',
  'moving-up': 'Moving Up',
  'moving-down': 'Moving Down',
  'moving-up-percent': 'Moving Up %',
  'moving-down-percent': 'Moving Down %',
};

export type ChartAlertComparatorV1 =
  | { readonly kind: 'value'; readonly value: number }
  | { readonly kind: 'source'; readonly sourceId: string }
  | {
      readonly kind: 'drawing';
      readonly drawingId: string;
      readonly rail: ChartAlertLineRail;
      /** What the condition summary calls the line, such as "Trend Line". */
      readonly label: string;
      /** The line's own points, kept current by the chart when the drawing changes. */
      readonly line: ChartAlertLine;
    };

export type ChartAlertComparator = ChartAlertComparatorV1;
export type ChartAlertDrawingComparator = Extract<ChartAlertComparatorV1, { kind: 'drawing' }>;

export interface ChartAlertComparisonConditionV1 {
  readonly kind: 'comparison';
  readonly source: ChartAlertSourceV1;
  readonly operator: ChartAlertComparisonOperator;
  readonly comparator: ChartAlertComparatorV1;
}

export interface ChartAlertChannelConditionV1 {
  readonly kind: 'channel';
  readonly source: ChartAlertSourceV1;
  readonly operator: ChartAlertChannelOperator;
  readonly lower: ChartAlertComparatorV1;
  readonly upper: ChartAlertComparatorV1;
}

export interface ChartAlertMovementConditionV1 {
  readonly kind: 'movement';
  readonly source: ChartAlertSourceV1;
  readonly operator: ChartAlertMovementOperator;
  readonly amount: number;
}

export type ChartAlertConditionV1 =
  | ChartAlertComparisonConditionV1
  | ChartAlertChannelConditionV1
  | ChartAlertMovementConditionV1;

export type ChartAlertCondition = ChartAlertConditionV1;
export type ChartAlertTrigger = 'once' | 'every-time';
export type ChartAlertExpirationPreset =
  | 'open-ended'
  | 'end-of-day'
  | 'one-week'
  | 'one-month'
  | 'custom';
export type ChartAlertWeekday = 0 | 1 | 2 | 3 | 4 | 5 | 6;

export type ChartAlertScheduleV1 =
  | { readonly kind: 'always' }
  | {
      readonly kind: 'weekly';
      readonly days: readonly ChartAlertWeekday[];
      /** Inclusive browser-local minute from midnight, from 0 through 1439. */
      readonly startMinute: number;
      /** Exclusive browser-local minute from midnight, from 0 through 1439. */
      readonly endMinute: number;
    };

export type ChartAlertSchedule = ChartAlertScheduleV1;
export type ChartAlertSoundCadence = 'once' | 'every-trigger' | 'every-minute';

export interface ChartAlertNotificationsV1 {
  readonly browser: boolean;
  readonly inApp: boolean;
  readonly sound: {
    readonly enabled: boolean;
    readonly cadence: ChartAlertSoundCadence;
  };
  /** The delivery layer only sends HTTPS webhooks. */
  readonly webhookUrl: string | null;
  /** Present for an honest unavailable UI state; the client does not deliver email. */
  readonly email: boolean;
  /** Present for an honest unavailable UI state; the client does not verify recipients. */
  readonly alternativeEmail: boolean;
}

export type ChartAlertNotifications = ChartAlertNotificationsV1;

export interface ChartAlertDraftV1 {
  readonly version: typeof CHART_ALERT_STORAGE_VERSION;
  readonly symbol: string;
  readonly exchange: string;
  readonly interval: string;
  readonly currency: string;
  readonly conditions: readonly ChartAlertConditionV1[];
  readonly trigger: ChartAlertTrigger;
  readonly expiration: ChartAlertExpirationPreset;
  readonly expiresAt: number | null;
  readonly schedule: ChartAlertScheduleV1;
  readonly notifications: ChartAlertNotificationsV1;
  readonly name: string;
  readonly message: string;
}

export type ChartAlertDraft = ChartAlertDraftV1;

export interface ChartAlertV1 extends ChartAlertDraftV1 {
  readonly id: string;
  readonly paused: boolean;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly lastTriggeredAt?: number;
  readonly triggerCount: number;
  readonly lastConditionMet?: boolean;
}

export type ChartAlert = ChartAlertV1;

export interface ChartAlertLogEntryV1 {
  readonly version: typeof CHART_ALERT_STORAGE_VERSION;
  readonly id: string;
  readonly alertId: string;
  readonly alertName: string;
  readonly symbol: string;
  readonly triggeredAt: number;
  readonly conditionSummary: string;
  readonly message: string;
}

export type ChartAlertLogEntry = ChartAlertLogEntryV1;

export interface ChartAlertsStorageV1 {
  readonly version: typeof CHART_ALERT_STORAGE_VERSION;
  readonly alerts: readonly ChartAlertV1[];
  readonly logs: readonly ChartAlertLogEntryV1[];
}

export interface ChartAlertSourceValues {
  readonly [sourceId: string]: number | null | undefined;
}

export interface ChartAlertEvaluationFrame {
  readonly current: ChartAlertSourceValues;
  readonly previous: ChartAlertSourceValues;
}

export interface ChartAlertConditionEvaluation {
  readonly matches: boolean;
  readonly transitioned: boolean;
}

const COMPARISON_OPERATORS = new Set<ChartAlertComparisonOperator>([
  'crossing',
  'crossing-up',
  'crossing-down',
  'greater-than',
  'less-than',
]);
const CHANNEL_OPERATORS = new Set<ChartAlertChannelOperator>([
  'entering-channel',
  'exiting-channel',
  'inside-channel',
  'outside-channel',
]);
const MOVEMENT_OPERATORS = new Set<ChartAlertMovementOperator>([
  'moving-up',
  'moving-down',
  'moving-up-percent',
  'moving-down-percent',
]);
const TRIGGERS = new Set<ChartAlertTrigger>(['once', 'every-time']);
const EXPIRATION_PRESETS = new Set<ChartAlertExpirationPreset>([
  'open-ended',
  'end-of-day',
  'one-week',
  'one-month',
  'custom',
]);
const SOUND_CADENCES = new Set<ChartAlertSoundCadence>(['once', 'every-trigger', 'every-minute']);

const isFiniteNumber = (value: unknown): value is number =>
  typeof value === 'number' && Number.isFinite(value);

const isTimestamp = (value: unknown): value is number =>
  isFiniteNumber(value) && value >= 0 && value <= MAX_DATE_TIMESTAMP;

const isSafeIntegerInRange = (value: unknown, minimum: number, maximum: number): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value >= minimum && value <= maximum;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const hasOnlyKeys = (value: Record<string, unknown>, allowedKeys: readonly string[]): boolean => {
  const allowed = new Set(allowedKeys);
  return Object.keys(value).every((key) => allowed.has(key));
};

const isBoundedString = (
  value: unknown,
  maximumLength: number,
  { allowEmpty = false }: { allowEmpty?: boolean } = {},
): value is string =>
  typeof value === 'string' &&
  value.length <= maximumLength &&
  (allowEmpty || value.trim().length > 0);

const isSafeId = (value: unknown): value is string =>
  isBoundedString(value, MAX_ID_LENGTH) && SAFE_ID_PATTERN.test(value);

const isHttpsWebhookUrl = (value: string): boolean => {
  if (value.length > MAX_WEBHOOK_URL_LENGTH) return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.username === '' && url.password === '';
  } catch {
    return false;
  }
};

const parseSource = (value: unknown): ChartAlertSourceV1 | null => {
  if (
    !isRecord(value) ||
    !hasOnlyKeys(value, ['id', 'label', 'kind', 'indicatorId', 'lineIndex']) ||
    !isSafeId(value.id) ||
    !isBoundedString(value.label, MAX_LABEL_LENGTH) ||
    (value.kind !== 'price' && value.kind !== 'volume' && value.kind !== 'indicator')
  ) {
    return null;
  }

  if (value.kind !== 'indicator') {
    if (value.indicatorId !== undefined || value.lineIndex !== undefined) return null;
    return { id: value.id, label: value.label, kind: value.kind };
  }

  if (!isSafeId(value.indicatorId)) return null;
  if (
    value.lineIndex !== undefined &&
    !isSafeIntegerInRange(value.lineIndex, 0, Number.MAX_SAFE_INTEGER)
  ) {
    return null;
  }

  return {
    id: value.id,
    label: value.label,
    kind: value.kind,
    indicatorId: value.indicatorId,
    ...(value.lineIndex === undefined ? {} : { lineIndex: value.lineIndex }),
  };
};

const parseComparator = (value: unknown): ChartAlertComparatorV1 | null => {
  if (!isRecord(value)) return null;
  if (
    value.kind === 'value' &&
    hasOnlyKeys(value, ['kind', 'value']) &&
    isFiniteNumber(value.value)
  ) {
    return { kind: 'value', value: value.value };
  }
  if (
    value.kind === 'source' &&
    hasOnlyKeys(value, ['kind', 'sourceId']) &&
    isSafeId(value.sourceId)
  ) {
    return { kind: 'source', sourceId: value.sourceId };
  }
  if (
    value.kind === 'drawing' &&
    hasOnlyKeys(value, ['kind', 'drawingId', 'rail', 'label', 'line']) &&
    isSafeId(value.drawingId) &&
    isChartAlertLineRail(value.rail) &&
    isBoundedString(value.label, MAX_LABEL_LENGTH)
  ) {
    const line = parseChartAlertLine(value.line);
    return line
      ? { kind: 'drawing', drawingId: value.drawingId, rail: value.rail, label: value.label, line }
      : null;
  }
  return null;
};

const parseCondition = (value: unknown): ChartAlertConditionV1 | null => {
  if (!isRecord(value)) return null;
  const source = parseSource(value.source);
  if (!source) return null;

  if (
    value.kind === 'comparison' &&
    hasOnlyKeys(value, ['kind', 'source', 'operator', 'comparator']) &&
    typeof value.operator === 'string' &&
    COMPARISON_OPERATORS.has(value.operator as ChartAlertComparisonOperator)
  ) {
    const comparator = parseComparator(value.comparator);
    return comparator
      ? {
          kind: 'comparison',
          source,
          operator: value.operator as ChartAlertComparisonOperator,
          comparator,
        }
      : null;
  }

  if (
    value.kind === 'channel' &&
    hasOnlyKeys(value, ['kind', 'source', 'operator', 'lower', 'upper']) &&
    typeof value.operator === 'string' &&
    CHANNEL_OPERATORS.has(value.operator as ChartAlertChannelOperator)
  ) {
    const lower = parseComparator(value.lower);
    const upper = parseComparator(value.upper);
    return lower && upper
      ? {
          kind: 'channel',
          source,
          operator: value.operator as ChartAlertChannelOperator,
          lower,
          upper,
        }
      : null;
  }

  if (
    value.kind === 'movement' &&
    hasOnlyKeys(value, ['kind', 'source', 'operator', 'amount']) &&
    typeof value.operator === 'string' &&
    MOVEMENT_OPERATORS.has(value.operator as ChartAlertMovementOperator) &&
    isFiniteNumber(value.amount) &&
    value.amount > 0
  ) {
    return {
      kind: 'movement',
      source,
      operator: value.operator as ChartAlertMovementOperator,
      amount: value.amount,
    };
  }

  return null;
};

const parseSchedule = (value: unknown): ChartAlertScheduleV1 | null => {
  if (!isRecord(value) || (value.kind !== 'always' && value.kind !== 'weekly')) return null;
  if (value.kind === 'always') {
    return hasOnlyKeys(value, ['kind']) ? { kind: 'always' } : null;
  }
  if (
    !hasOnlyKeys(value, ['kind', 'days', 'startMinute', 'endMinute']) ||
    !Array.isArray(value.days) ||
    value.days.length === 0 ||
    value.days.length > 7 ||
    !isSafeIntegerInRange(value.startMinute, 0, 1_439) ||
    !isSafeIntegerInRange(value.endMinute, 0, 1_439)
  ) {
    return null;
  }

  const days = value.days.filter((day): day is ChartAlertWeekday =>
    isSafeIntegerInRange(day, 0, 6),
  );
  if (days.length !== value.days.length || new Set(days).size !== days.length) return null;

  return {
    kind: 'weekly',
    days,
    startMinute: value.startMinute,
    endMinute: value.endMinute,
  };
};

const parseNotifications = (value: unknown): ChartAlertNotificationsV1 | null => {
  if (
    !isRecord(value) ||
    !hasOnlyKeys(value, ['browser', 'inApp', 'sound', 'webhookUrl', 'email', 'alternativeEmail']) ||
    typeof value.browser !== 'boolean' ||
    typeof value.inApp !== 'boolean' ||
    typeof value.email !== 'boolean' ||
    typeof value.alternativeEmail !== 'boolean' ||
    !isRecord(value.sound) ||
    !hasOnlyKeys(value.sound, ['enabled', 'cadence']) ||
    typeof value.sound.enabled !== 'boolean' ||
    typeof value.sound.cadence !== 'string' ||
    !SOUND_CADENCES.has(value.sound.cadence as ChartAlertSoundCadence) ||
    (value.webhookUrl !== null &&
      (typeof value.webhookUrl !== 'string' || !isHttpsWebhookUrl(value.webhookUrl)))
  ) {
    return null;
  }

  return {
    browser: value.browser,
    inApp: value.inApp,
    sound: {
      enabled: value.sound.enabled,
      cadence: value.sound.cadence as ChartAlertSoundCadence,
    },
    webhookUrl: value.webhookUrl,
    email: value.email,
    alternativeEmail: value.alternativeEmail,
  };
};

const parseAlert = (value: unknown): ChartAlertV1 | null => {
  if (
    !isRecord(value) ||
    !hasOnlyKeys(value, [
      'version',
      'id',
      'symbol',
      'exchange',
      'interval',
      'currency',
      'conditions',
      'trigger',
      'expiration',
      'expiresAt',
      'schedule',
      'notifications',
      'name',
      'message',
      'paused',
      'createdAt',
      'updatedAt',
      'lastTriggeredAt',
      'triggerCount',
      'lastConditionMet',
    ]) ||
    value.version !== CHART_ALERT_STORAGE_VERSION ||
    !isSafeId(value.id) ||
    !isBoundedString(value.symbol, MAX_SYMBOL_LENGTH) ||
    !isBoundedString(value.exchange, MAX_SYMBOL_LENGTH, { allowEmpty: true }) ||
    !isBoundedString(value.interval, MAX_INTERVAL_LENGTH) ||
    !isBoundedString(value.currency, MAX_SYMBOL_LENGTH, { allowEmpty: true }) ||
    !Array.isArray(value.conditions) ||
    value.conditions.length === 0 ||
    value.conditions.length > CHART_ALERT_MAX_CONDITIONS ||
    typeof value.trigger !== 'string' ||
    !TRIGGERS.has(value.trigger as ChartAlertTrigger) ||
    typeof value.expiration !== 'string' ||
    !EXPIRATION_PRESETS.has(value.expiration as ChartAlertExpirationPreset) ||
    (value.expiresAt !== null && !isTimestamp(value.expiresAt)) ||
    typeof value.paused !== 'boolean' ||
    !isTimestamp(value.createdAt) ||
    !isTimestamp(value.updatedAt) ||
    value.updatedAt < value.createdAt ||
    (value.lastTriggeredAt !== undefined && !isTimestamp(value.lastTriggeredAt)) ||
    !isSafeIntegerInRange(value.triggerCount, 0, Number.MAX_SAFE_INTEGER) ||
    (value.lastConditionMet !== undefined && typeof value.lastConditionMet !== 'boolean') ||
    !isBoundedString(value.name, MAX_NAME_LENGTH) ||
    !isBoundedString(value.message, MAX_MESSAGE_LENGTH, { allowEmpty: true })
  ) {
    return null;
  }

  if (
    (value.expiration === 'open-ended' && value.expiresAt !== null) ||
    (value.expiration !== 'open-ended' && value.expiresAt === null)
  ) {
    return null;
  }

  const conditions = value.conditions.map(parseCondition);
  const schedule = parseSchedule(value.schedule);
  const notifications = parseNotifications(value.notifications);
  if (conditions.some((condition) => condition === null) || !schedule || !notifications) {
    return null;
  }

  return {
    version: CHART_ALERT_STORAGE_VERSION,
    id: value.id,
    symbol: value.symbol,
    exchange: value.exchange,
    interval: value.interval,
    currency: value.currency,
    conditions: conditions as ChartAlertConditionV1[],
    trigger: value.trigger as ChartAlertTrigger,
    expiration: value.expiration as ChartAlertExpirationPreset,
    expiresAt: value.expiresAt,
    schedule,
    notifications,
    name: value.name,
    message: value.message,
    paused: value.paused,
    createdAt: value.createdAt,
    updatedAt: value.updatedAt,
    ...(value.lastTriggeredAt === undefined ? {} : { lastTriggeredAt: value.lastTriggeredAt }),
    triggerCount: value.triggerCount,
    ...(value.lastConditionMet === undefined ? {} : { lastConditionMet: value.lastConditionMet }),
  };
};

const parseLogEntry = (value: unknown): ChartAlertLogEntryV1 | null => {
  if (
    !isRecord(value) ||
    !hasOnlyKeys(value, [
      'version',
      'id',
      'alertId',
      'alertName',
      'symbol',
      'triggeredAt',
      'conditionSummary',
      'message',
    ]) ||
    value.version !== CHART_ALERT_STORAGE_VERSION ||
    !isSafeId(value.id) ||
    !isSafeId(value.alertId) ||
    !isBoundedString(value.alertName, MAX_NAME_LENGTH) ||
    !isBoundedString(value.symbol, MAX_SYMBOL_LENGTH) ||
    !isTimestamp(value.triggeredAt) ||
    !isBoundedString(value.conditionSummary, MAX_MESSAGE_LENGTH) ||
    !isBoundedString(value.message, MAX_MESSAGE_LENGTH, { allowEmpty: true })
  ) {
    return null;
  }

  return {
    version: CHART_ALERT_STORAGE_VERSION,
    id: value.id,
    alertId: value.alertId,
    alertName: value.alertName,
    symbol: value.symbol,
    triggeredAt: value.triggeredAt,
    conditionSummary: value.conditionSummary,
    message: value.message,
  };
};

export const createEmptyChartAlertsStorage = (): ChartAlertsStorageV1 => ({
  version: CHART_ALERT_STORAGE_VERSION,
  alerts: [],
  logs: [],
});

/**
 * Parses an untrusted localStorage value. Any malformed v1 member rejects the whole payload;
 * valid oversized collections retain their first (newest) bounded entries.
 */
export const parseChartAlertsStorage = (raw: string | null): ChartAlertsStorageV1 | null => {
  if (raw === null || raw.length === 0 || raw.length > CHART_ALERT_MAX_STORAGE_LENGTH) return null;

  let value: unknown;
  try {
    value = JSON.parse(raw) as unknown;
  } catch {
    return null;
  }

  if (
    !isRecord(value) ||
    !hasOnlyKeys(value, ['version', 'alerts', 'logs']) ||
    value.version !== CHART_ALERT_STORAGE_VERSION ||
    !Array.isArray(value.alerts) ||
    !Array.isArray(value.logs)
  ) {
    return null;
  }

  const alerts = value.alerts.map(parseAlert);
  const logs = value.logs.map(parseLogEntry);
  if (alerts.some((alert) => alert === null) || logs.some((log) => log === null)) return null;

  return {
    version: CHART_ALERT_STORAGE_VERSION,
    alerts: (alerts as ChartAlertV1[]).slice(0, CHART_ALERT_MAX_ALERTS),
    logs: (logs as ChartAlertLogEntryV1[]).slice(0, CHART_ALERT_MAX_LOG_ENTRIES),
  };
};

export const compactChartAlertsStorage = (storage: ChartAlertsStorageV1): ChartAlertsStorageV1 => {
  const alerts = storage.alerts.slice(0, CHART_ALERT_MAX_ALERTS);
  const logs = storage.logs.slice(0, CHART_ALERT_MAX_LOG_ENTRIES);
  const withoutLogs = {
    version: CHART_ALERT_STORAGE_VERSION,
    alerts,
    logs: [],
  } satisfies ChartAlertsStorageV1;

  if (JSON.stringify(withoutLogs).length > CHART_ALERT_MAX_STORAGE_LENGTH) {
    throw new RangeError('Chart alert records exceed the local storage limit.');
  }

  let minimum = 0;
  let maximum = logs.length;
  while (minimum < maximum) {
    const candidateCount = Math.ceil((minimum + maximum) / 2);
    const candidate = JSON.stringify({
      version: CHART_ALERT_STORAGE_VERSION,
      alerts,
      logs: logs.slice(0, candidateCount),
    } satisfies ChartAlertsStorageV1);
    if (candidate.length <= CHART_ALERT_MAX_STORAGE_LENGTH) minimum = candidateCount;
    else maximum = candidateCount - 1;
  }

  return {
    version: CHART_ALERT_STORAGE_VERSION,
    alerts,
    logs: logs.slice(0, minimum),
  };
};

export const serializeChartAlertsStorage = (storage: ChartAlertsStorageV1): string =>
  JSON.stringify(compactChartAlertsStorage(storage));

const readSourceValue = (values: ChartAlertSourceValues, sourceId: string): number | undefined => {
  if (!Object.prototype.hasOwnProperty.call(values, sourceId)) return undefined;
  const value = values[sourceId];
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
};

const readComparatorValue = (
  comparator: ChartAlertComparatorV1,
  values: ChartAlertSourceValues,
): number | undefined =>
  comparator.kind === 'value'
    ? comparator.value
    : readSourceValue(
        values,
        comparator.kind === 'source'
          ? comparator.sourceId
          : getChartAlertLineValueKey(comparator.drawingId, comparator.rail),
      );

const isInsideChannel = (value: number, lower: number, upper: number): boolean => {
  const minimum = Math.min(lower, upper);
  const maximum = Math.max(lower, upper);
  return value >= minimum && value <= maximum;
};

const evaluateComparisonCondition = (
  condition: ChartAlertComparisonConditionV1,
  frame: ChartAlertEvaluationFrame,
): ChartAlertConditionEvaluation => {
  const currentSource = readSourceValue(frame.current, condition.source.id);
  const currentComparator = readComparatorValue(condition.comparator, frame.current);
  if (currentSource === undefined || currentComparator === undefined) {
    return { matches: false, transitioned: false };
  }

  const previousSource = readSourceValue(frame.previous, condition.source.id);
  const previousComparator = readComparatorValue(condition.comparator, frame.previous);

  if (condition.operator === 'greater-than' || condition.operator === 'less-than') {
    const matches =
      condition.operator === 'greater-than'
        ? currentSource > currentComparator
        : currentSource < currentComparator;
    const previouslyMatched =
      previousSource !== undefined &&
      previousComparator !== undefined &&
      (condition.operator === 'greater-than'
        ? previousSource > previousComparator
        : previousSource < previousComparator);
    return { matches, transitioned: matches && !previouslyMatched };
  }

  if (previousSource === undefined || previousComparator === undefined) {
    return { matches: false, transitioned: false };
  }

  // TradingView crossover/crossunder semantics are strict on the current bar and inclusive on
  // the previous bar, so touching the comparator is not itself a crossing.
  const crossedUp = currentSource > currentComparator && previousSource <= previousComparator;
  const crossedDown = currentSource < currentComparator && previousSource >= previousComparator;
  const matches =
    condition.operator === 'crossing-up'
      ? crossedUp
      : condition.operator === 'crossing-down'
        ? crossedDown
        : crossedUp || crossedDown;
  return { matches, transitioned: matches };
};

const evaluateChannelCondition = (
  condition: ChartAlertChannelConditionV1,
  frame: ChartAlertEvaluationFrame,
): ChartAlertConditionEvaluation => {
  const currentSource = readSourceValue(frame.current, condition.source.id);
  const currentLower = readComparatorValue(condition.lower, frame.current);
  const currentUpper = readComparatorValue(condition.upper, frame.current);
  if (currentSource === undefined || currentLower === undefined || currentUpper === undefined) {
    return { matches: false, transitioned: false };
  }

  const currentInside = isInsideChannel(currentSource, currentLower, currentUpper);
  const previousSource = readSourceValue(frame.previous, condition.source.id);
  const previousLower = readComparatorValue(condition.lower, frame.previous);
  const previousUpper = readComparatorValue(condition.upper, frame.previous);
  const hasPrevious =
    previousSource !== undefined && previousLower !== undefined && previousUpper !== undefined;
  const previousInside =
    hasPrevious && isInsideChannel(previousSource, previousLower, previousUpper);

  if (condition.operator === 'inside-channel') {
    return { matches: currentInside, transitioned: currentInside && !previousInside };
  }
  if (condition.operator === 'outside-channel') {
    const matches = !currentInside;
    const previouslyMatched = hasPrevious && !previousInside;
    return { matches, transitioned: matches && !previouslyMatched };
  }
  if (!hasPrevious) return { matches: false, transitioned: false };

  const matches =
    condition.operator === 'entering-channel'
      ? !previousInside && currentInside
      : previousInside && !currentInside;
  return { matches, transitioned: matches };
};

const evaluateMovementCondition = (
  condition: ChartAlertMovementConditionV1,
  frame: ChartAlertEvaluationFrame,
): ChartAlertConditionEvaluation => {
  const current = readSourceValue(frame.current, condition.source.id);
  const previous = readSourceValue(frame.previous, condition.source.id);
  if (current === undefined || previous === undefined || condition.amount <= 0) {
    return { matches: false, transitioned: false };
  }

  let matches = false;
  if (condition.operator === 'moving-up') matches = current - previous >= condition.amount;
  if (condition.operator === 'moving-down') matches = previous - current >= condition.amount;

  if (condition.operator === 'moving-up-percent' || condition.operator === 'moving-down-percent') {
    if (previous === 0) return { matches: false, transitioned: false };
    const percentChange = ((current - previous) / Math.abs(previous)) * 100;
    matches =
      condition.operator === 'moving-up-percent'
        ? percentChange >= condition.amount
        : percentChange <= -condition.amount;
  }

  return { matches, transitioned: matches };
};

export const evaluateChartAlertCondition = (
  condition: ChartAlertConditionV1,
  frame: ChartAlertEvaluationFrame,
): ChartAlertConditionEvaluation => {
  if (condition.kind === 'comparison') return evaluateComparisonCondition(condition, frame);
  if (condition.kind === 'channel') return evaluateChannelCondition(condition, frame);
  return evaluateMovementCondition(condition, frame);
};

/** All conditions are ANDed; the group transitions when its final unmet member becomes true. */
export const evaluateChartAlertConditions = (
  conditions: readonly ChartAlertConditionV1[],
  frame: ChartAlertEvaluationFrame,
): ChartAlertConditionEvaluation => {
  if (conditions.length === 0) return { matches: false, transitioned: false };

  const evaluations = conditions.map((condition) => evaluateChartAlertCondition(condition, frame));
  const matches = evaluations.every((evaluation) => evaluation.matches);
  return {
    matches,
    transitioned: matches && evaluations.some((evaluation) => evaluation.transitioned),
  };
};

export const evaluateChartAlert = (
  alert: Pick<ChartAlertV1, 'conditions'>,
  frame: ChartAlertEvaluationFrame,
): ChartAlertConditionEvaluation => evaluateChartAlertConditions(alert.conditions, frame);

export const didChartAlertTransition = (
  matches: boolean,
  lastConditionMet: boolean | undefined,
): boolean => matches && lastConditionMet !== true;

export const isChartAlertExpired = (expiresAt: number | null, now = Date.now()): boolean =>
  expiresAt !== null && (!Number.isFinite(expiresAt) || now >= expiresAt);

const addCalendarMonth = (now: number): number => {
  const result = new Date(now);
  const originalDay = result.getDate();
  result.setDate(1);
  result.setMonth(result.getMonth() + 1);
  const lastDayOfTargetMonth = new Date(result.getFullYear(), result.getMonth() + 1, 0).getDate();
  result.setDate(Math.min(originalDay, lastDayOfTargetMonth));
  return result.getTime();
};

export const resolveChartAlertExpiry = (
  preset: ChartAlertExpirationPreset,
  now = Date.now(),
  customExpiresAt?: number,
): number | null => {
  if (!Number.isFinite(now)) throw new RangeError('Alert expiry requires a finite current time.');
  if (preset === 'open-ended') return null;
  if (preset === 'end-of-day') {
    const endOfDay = new Date(now);
    endOfDay.setHours(23, 59, 59, 999);
    return endOfDay.getTime();
  }
  if (preset === 'one-week') return now + 7 * 24 * 60 * 60 * 1_000;
  if (preset === 'one-month') return addCalendarMonth(now);
  if (!isFiniteNumber(customExpiresAt) || customExpiresAt <= now) {
    throw new RangeError('Custom alert expiry must be a finite time after the current time.');
  }
  return customExpiresAt;
};

const previousWeekday = (weekday: number): ChartAlertWeekday =>
  ((weekday + 6) % 7) as ChartAlertWeekday;

const WEEKDAY_BY_SHORT_NAME: Readonly<Record<string, ChartAlertWeekday>> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

/** Weekday and minute of the day in an IANA zone; null for an unknown zone. */
const readZonedWeekdayMinute = (
  date: Date,
  timeZone: string,
): { weekday: ChartAlertWeekday; minute: number } | null => {
  let parts: Intl.DateTimeFormatPart[];
  try {
    parts = new Intl.DateTimeFormat('en-US', {
      timeZone,
      weekday: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hourCycle: 'h23',
    }).formatToParts(date);
  } catch {
    return null;
  }
  const read = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value;
  const weekday = WEEKDAY_BY_SHORT_NAME[read('weekday') ?? ''];
  const hour = Number(read('hour'));
  const minute = Number(read('minute'));
  if (weekday === undefined || !Number.isInteger(hour) || !Number.isInteger(minute)) return null;
  return { weekday, minute: hour * 60 + minute };
};

/**
 * Weekly schedules are local weekday/time with an exclusive end minute: the browser's own
 * zone, or `timeZone` (the zone the account stored with the alert) where the code does not
 * run in the user's browser.
 */
export const isWithinChartAlertSchedule = (
  schedule: ChartAlertScheduleV1,
  now = Date.now(),
  timeZone?: string,
): boolean => {
  if (schedule.kind === 'always') return true;
  if (!Number.isFinite(now)) return false;

  const date = new Date(now);
  if (!Number.isFinite(date.getTime())) return false;
  const zoned = timeZone === undefined ? null : readZonedWeekdayMinute(date, timeZone);
  if (timeZone !== undefined && !zoned) return false;
  const weekday = zoned ? zoned.weekday : (date.getDay() as ChartAlertWeekday);
  const minute = zoned ? zoned.minute : date.getHours() * 60 + date.getMinutes();
  const selectedDays = new Set(schedule.days);

  if (schedule.startMinute === schedule.endMinute) return selectedDays.has(weekday);
  if (schedule.startMinute < schedule.endMinute) {
    return (
      selectedDays.has(weekday) && minute >= schedule.startMinute && minute < schedule.endMinute
    );
  }

  return minute >= schedule.startMinute
    ? selectedDays.has(weekday)
    : minute < schedule.endMinute && selectedDays.has(previousWeekday(weekday));
};

export const shouldTriggerChartAlert = (
  alert: Pick<
    ChartAlertV1,
    'paused' | 'expiresAt' | 'schedule' | 'trigger' | 'triggerCount' | 'lastTriggeredAt'
  >,
  evaluation: ChartAlertConditionEvaluation,
  now = Date.now(),
  timeZone?: string,
): boolean => {
  if (
    !Number.isFinite(now) ||
    alert.paused ||
    !evaluation.matches ||
    isChartAlertExpired(alert.expiresAt, now) ||
    !isWithinChartAlertSchedule(alert.schedule, now, timeZone)
  ) {
    return false;
  }
  if (alert.trigger === 'once') return alert.triggerCount === 0;
  if (alert.lastTriggeredAt === undefined) return true;
  return now - alert.lastTriggeredAt >= CHART_ALERT_EVERY_TIME_THROTTLE_MS;
};

export const formatChartAlertNumber = (value: number): string => {
  if (!Number.isFinite(value)) return '—';
  return NUMBER_FORMATTER.format(Object.is(value, -0) ? 0 : value);
};

const findSourceLabel = (sourceId: string, sources: readonly ChartAlertSourceV1[]): string =>
  sources.find((source) => source.id === sourceId)?.label ?? sourceId;

const formatComparator = (
  comparator: ChartAlertComparatorV1,
  sources: readonly ChartAlertSourceV1[],
): string =>
  comparator.kind === 'value'
    ? formatChartAlertNumber(comparator.value)
    : comparator.kind === 'drawing'
      ? comparator.label
      : findSourceLabel(comparator.sourceId, sources);

export const formatChartAlertCondition = (
  condition: ChartAlertConditionV1,
  sources: readonly ChartAlertSourceV1[] = [],
): string => {
  const operator = CHART_ALERT_OPERATOR_LABELS[condition.operator];
  if (condition.kind === 'comparison') {
    return `${condition.source.label} ${operator} ${formatComparator(condition.comparator, sources)}`;
  }
  if (condition.kind === 'channel') {
    return `${condition.source.label} ${operator} ${formatComparator(condition.lower, sources)} – ${formatComparator(condition.upper, sources)}`;
  }
  const suffix = condition.operator.endsWith('-percent') ? '%' : '';
  const readableOperator = suffix ? operator.slice(0, -2) : operator;
  return `${condition.source.label} ${readableOperator} ${formatChartAlertNumber(condition.amount)}${suffix}`;
};

export const formatChartAlertConditions = (
  conditions: readonly ChartAlertConditionV1[],
  sources: readonly ChartAlertSourceV1[] = [],
): string =>
  conditions.map((condition) => formatChartAlertCondition(condition, sources)).join(' AND ');

export const buildDefaultChartAlertName = (
  alert: Pick<ChartAlertDraftV1, 'symbol' | 'conditions'>,
  sources: readonly ChartAlertSourceV1[] = [],
): string => {
  const conditions = formatChartAlertConditions(alert.conditions, sources);
  return conditions.length > 0 ? `${alert.symbol} ${conditions}` : `${alert.symbol} alert`;
};

export const formatChartAlertName = (
  alert: Pick<ChartAlertDraftV1, 'name' | 'symbol' | 'conditions'>,
  sources: readonly ChartAlertSourceV1[] = [],
): string => alert.name.trim() || buildDefaultChartAlertName(alert, sources);

/** The chart's ids for a pane's own price and volume, the only values a server can know. */
export const CHART_ALERT_PRICE_SOURCE_ID = 'price.close';
export const CHART_ALERT_VOLUME_SOURCE_ID = 'volume';
const EMAIL_SOURCE_IDS: ReadonlySet<string> = new Set([
  CHART_ALERT_PRICE_SOURCE_ID,
  CHART_ALERT_VOLUME_SOURCE_ID,
]);

/**
 * Whether email can be sent for these conditions. Emails come from services/alerts, which reads a
 * bar's price and volume only: an indicator line is computed in the browser from inputs the
 * account does not store. One condition or comparator that reads an indicator rules email out,
 * because the server never evaluates part of an alert.
 */
export const canEmailChartAlertConditions = (
  conditions: readonly ChartAlertConditionV1[],
): boolean =>
  conditions.length > 0 &&
  conditions.every((condition) => {
    if (condition.source.kind === 'indicator' || !EMAIL_SOURCE_IDS.has(condition.source.id)) {
      return false;
    }
    const comparators =
      condition.kind === 'comparison'
        ? [condition.comparator]
        : condition.kind === 'channel'
          ? [condition.lower, condition.upper]
          : [];
    // A drawn line carries its own points, which the service evaluates on the series' bars.
    return comparators.every(
      (comparator) =>
        comparator.kind === 'value' ||
        comparator.kind === 'drawing' ||
        EMAIL_SOURCE_IDS.has(comparator.sourceId),
    );
  });

export const formatChartAlertNotificationSummary = (
  notifications: ChartAlertNotificationsV1,
): string => {
  const enabled: string[] = [];
  if (notifications.browser) enabled.push('Browser');
  if (notifications.inApp) enabled.push('Toast');
  if (notifications.sound.enabled) enabled.push('Sound');
  if (notifications.webhookUrl) enabled.push('Webhook');
  if (notifications.email) enabled.push('Email');
  if (notifications.alternativeEmail) enabled.push('Alternative email unavailable');
  return enabled.length > 0 ? enabled.join(', ') : 'None';
};

export interface ChartAlertPlaceholderContext {
  readonly ticker?: string;
  readonly exchange?: string;
  readonly interval?: string;
  readonly currency?: string;
  readonly time?: number | string | Date;
  /** A bar's prices; the chart's `Candle` fits it. */
  readonly candle?: {
    readonly time: number;
    readonly open: number;
    readonly high: number;
    readonly low: number;
    readonly close: number;
    readonly volume: number;
  };
}

const formatPlaceholderTime = (value: number | string | Date | undefined): string => {
  if (typeof value === 'string') return value;
  const date = value instanceof Date ? value : typeof value === 'number' ? new Date(value) : null;
  return date && Number.isFinite(date.getTime()) ? date.toISOString() : '';
};

const PLACEHOLDER_PATTERN =
  /\{\{(ticker|exchange|interval|time|open|high|low|close|volume|currency)\}\}/g;

/** Resolves only the documented placeholders in one pass; unknown tokens remain untouched. */
export const resolveChartAlertPlaceholders = (
  template: string,
  context: ChartAlertPlaceholderContext,
): string => {
  const candle = context.candle;
  const replacements: Readonly<Record<string, string>> = {
    ticker: context.ticker ?? '',
    exchange: context.exchange ?? '',
    interval: context.interval ?? '',
    time: formatPlaceholderTime(context.time ?? candle?.time),
    open: candle ? formatChartAlertNumber(candle.open) : '',
    high: candle ? formatChartAlertNumber(candle.high) : '',
    low: candle ? formatChartAlertNumber(candle.low) : '',
    close: candle ? formatChartAlertNumber(candle.close) : '',
    volume: candle ? formatChartAlertNumber(candle.volume) : '',
    currency: context.currency ?? '',
  };

  return template.replace(PLACEHOLDER_PATTERN, (_match, key: string) => replacements[key] ?? '');
};

export interface CreateDefaultChartAlertDraftOptions {
  readonly source: ChartAlertSourceV1;
  readonly currentValue?: number;
  readonly symbol?: string;
  readonly exchange?: string;
  readonly interval?: string;
  readonly currency?: string;
  readonly now?: number;
}

export const createDefaultChartAlertDraft = ({
  source,
  currentValue = 0,
  symbol = '',
  exchange = '',
  interval = '1D',
  currency = '',
  now = Date.now(),
}: CreateDefaultChartAlertDraftOptions): ChartAlertDraftV1 => {
  const normalizedValue = Number.isFinite(currentValue) ? currentValue : 0;
  const condition: ChartAlertComparisonConditionV1 = {
    kind: 'comparison',
    source,
    operator: 'crossing',
    comparator: {
      kind: 'value',
      value: normalizedValue,
    },
  };
  const base = {
    version: CHART_ALERT_STORAGE_VERSION,
    symbol,
    exchange,
    interval,
    currency,
    conditions: [condition],
    trigger: 'once' as const,
    expiration: 'one-month' as const,
    expiresAt: resolveChartAlertExpiry('one-month', now),
    schedule: { kind: 'always' } as const,
    notifications: {
      browser: false,
      inApp: true,
      sound: { enabled: true, cadence: 'once' as const },
      webhookUrl: null,
      email: false,
      alternativeEmail: false,
    },
    message: '{{ticker}} Crossing ' + formatChartAlertNumber(normalizedValue),
  };

  return {
    ...base,
    name: buildDefaultChartAlertName(base),
  };
};
