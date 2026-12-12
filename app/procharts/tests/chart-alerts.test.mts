import assert from 'node:assert/strict';
import test from 'node:test';
import {
  CHART_ALERT_EVERY_TIME_THROTTLE_MS,
  CHART_ALERT_MAX_ALERTS,
  CHART_ALERT_MAX_LOG_ENTRIES,
  CHART_ALERT_MAX_STORAGE_LENGTH,
  CHART_ALERT_OPERATOR_OPTIONS,
  CHART_ALERT_STORAGE_VERSION,
  buildDefaultChartAlertName,
  compactChartAlertsStorage,
  createChartAlertIndicatorSourceId,
  createDefaultChartAlertDraft,
  createEmptyChartAlertsStorage,
  didChartAlertTransition,
  evaluateChartAlert,
  evaluateChartAlertCondition,
  evaluateChartAlertConditions,
  formatChartAlertCondition,
  formatChartAlertConditions,
  formatChartAlertName,
  formatChartAlertNotificationSummary,
  isChartAlertExpired,
  isWithinChartAlertSchedule,
  parseChartAlertsStorage,
  resolveChartAlertExpiry,
  resolveChartAlertPlaceholders,
  serializeChartAlertsStorage,
  shouldTriggerChartAlert,
  type ChartAlertConditionV1,
  type ChartAlertEvaluationFrame,
  type ChartAlertLogEntryV1,
  type ChartAlertNotificationsV1,
  type ChartAlertOperator,
  type ChartAlertScheduleV1,
  type ChartAlertSourceV1,
  type ChartAlertV1,
} from '../features/chart/lib/chart-alerts.ts';
import {
  getChartAlertEmailUnavailableReason,
  isEvaluatedByAlertsService,
} from '../features/chart/lib/chart-alert-email.ts';
import {
  CHART_ALERTS_STORAGE_KEY,
  areChartAlertSourcesCompatible,
  createLiveChartAlertEvaluationFrame,
  getChartAlertsStorageKey,
  isChartAlertsHydratedForUser,
  mergeChartAlertRuntimeSnapshots,
  resolveChartAlertRuntimeSnapshot,
  type ChartAlertRuntimeSnapshot,
} from '../features/chart/lib/use-chart-alerts.ts';

const priceSource: ChartAlertSourceV1 = {
  id: 'price',
  label: 'Price',
  kind: 'price',
};

const volumeSource: ChartAlertSourceV1 = {
  id: 'volume',
  label: 'Volume',
  kind: 'volume',
};

const indicatorSource: ChartAlertSourceV1 = {
  id: 'indicator:rsi:0',
  label: 'RSI',
  kind: 'indicator',
  indicatorId: 'rsi',
  lineIndex: 0,
};

const valueComparator = (value: number) => ({ kind: 'value' as const, value });

const comparisonCondition = (
  operator: Extract<
    ChartAlertOperator,
    'crossing' | 'crossing-up' | 'crossing-down' | 'greater-than' | 'less-than'
  >,
  value = 100,
): ChartAlertConditionV1 => ({
  kind: 'comparison',
  source: priceSource,
  operator,
  comparator: valueComparator(value),
});

const channelCondition = (
  operator: Extract<
    ChartAlertOperator,
    'entering-channel' | 'exiting-channel' | 'inside-channel' | 'outside-channel'
  >,
): ChartAlertConditionV1 => ({
  kind: 'channel',
  source: priceSource,
  operator,
  lower: valueComparator(10),
  upper: valueComparator(20),
});

const movementCondition = (
  operator: Extract<
    ChartAlertOperator,
    'moving-up' | 'moving-down' | 'moving-up-percent' | 'moving-down-percent'
  >,
  amount = 5,
): ChartAlertConditionV1 => ({
  kind: 'movement',
  source: priceSource,
  operator,
  amount,
});

const frame = (previous: number, current: number): ChartAlertEvaluationFrame => ({
  previous: { price: previous },
  current: { price: current },
});

const notifications: ChartAlertNotificationsV1 = {
  browser: true,
  inApp: true,
  sound: { enabled: true, cadence: 'once' },
  webhookUrl: null,
  email: false,
  alternativeEmail: false,
};

const NOW = 1_800_000_000_000;

test('builds stable indicator source IDs from the value-bearing definition', () => {
  const sourceId = createChartAlertIndicatorSourceId('sma', 'SMA 20 close · SMA', 0);

  assert.equal(createChartAlertIndicatorSourceId('sma', 'SMA 20 close · SMA', 0), sourceId);
  assert.notEqual(createChartAlertIndicatorSourceId('sma', 'SMA 50 close · SMA', 0), sourceId);
  assert.notEqual(createChartAlertIndicatorSourceId('ema', 'SMA 20 close · SMA', 0), sourceId);
  assert.notEqual(createChartAlertIndicatorSourceId('sma', 'SMA 20 close · SMA', 1), sourceId);
  assert.match(sourceId, /^indicator:sma:[a-z0-9]+:0$/);
});

const createAlert = (overrides: Partial<ChartAlertV1> = {}): ChartAlertV1 => ({
  version: CHART_ALERT_STORAGE_VERSION,
  id: 'alert-1',
  symbol: 'AAPL',
  exchange: 'NASDAQ',
  interval: '1D',
  currency: 'USD',
  conditions: [comparisonCondition('greater-than')],
  trigger: 'once',
  expiration: 'open-ended',
  expiresAt: null,
  schedule: { kind: 'always' },
  notifications,
  name: 'AAPL price alert',
  message: '{{ticker}} is {{close}}',
  paused: false,
  createdAt: NOW - 10_000,
  updatedAt: NOW - 10_000,
  triggerCount: 0,
  lastConditionMet: false,
  ...overrides,
});

const createLog = (index = 1): ChartAlertLogEntryV1 => ({
  version: CHART_ALERT_STORAGE_VERSION,
  id: `log-${index}`,
  alertId: 'alert-1',
  alertName: 'AAPL price alert',
  symbol: 'AAPL',
  triggeredAt: NOW + index,
  conditionSummary: 'Price Greater Than 100',
  message: 'AAPL is 101',
});

test('exposes every TradingView-style operator with its readable label', () => {
  assert.deepEqual(
    CHART_ALERT_OPERATOR_OPTIONS.map((option) => option.value),
    [
      'crossing',
      'crossing-up',
      'crossing-down',
      'greater-than',
      'less-than',
      'entering-channel',
      'exiting-channel',
      'inside-channel',
      'outside-channel',
      'moving-up',
      'moving-down',
      'moving-up-percent',
      'moving-down-percent',
    ],
  );
  assert.equal(new Set(CHART_ALERT_OPERATOR_OPTIONS.map((option) => option.label)).size, 13);
});

test('evaluates every comparison, channel, and movement operator', () => {
  const cases: readonly [ChartAlertConditionV1, ChartAlertEvaluationFrame][] = [
    [comparisonCondition('crossing'), frame(105, 95)],
    [comparisonCondition('crossing-up'), frame(100, 101)],
    [comparisonCondition('crossing-down'), frame(100, 99)],
    [comparisonCondition('greater-than'), frame(99, 101)],
    [comparisonCondition('less-than'), frame(101, 99)],
    [channelCondition('entering-channel'), frame(5, 15)],
    [channelCondition('exiting-channel'), frame(15, 25)],
    [channelCondition('inside-channel'), frame(5, 15)],
    [channelCondition('outside-channel'), frame(15, 25)],
    [movementCondition('moving-up'), frame(100, 105)],
    [movementCondition('moving-down'), frame(100, 95)],
    [movementCondition('moving-up-percent'), frame(100, 105)],
    [movementCondition('moving-down-percent'), frame(100, 95)],
  ];

  for (const [condition, evaluationFrame] of cases) {
    assert.deepEqual(
      evaluateChartAlertCondition(condition, evaluationFrame),
      { matches: true, transitioned: true },
      condition.operator,
    );
  }
});

test('uses strict TradingView crossing semantics and live source comparators', () => {
  const crossingUp = comparisonCondition('crossing-up');
  assert.deepEqual(evaluateChartAlertCondition(crossingUp, frame(99, 100)), {
    matches: false,
    transitioned: false,
  });
  assert.deepEqual(evaluateChartAlertCondition(crossingUp, frame(100, 101)), {
    matches: true,
    transitioned: true,
  });
  assert.deepEqual(evaluateChartAlertCondition(crossingUp, frame(101, 102)), {
    matches: false,
    transitioned: false,
  });

  const sourceComparison: ChartAlertConditionV1 = {
    kind: 'comparison',
    source: priceSource,
    operator: 'crossing-down',
    comparator: { kind: 'source', sourceId: indicatorSource.id },
  };
  assert.equal(
    evaluateChartAlertCondition(sourceComparison, {
      previous: { price: 51, [indicatorSource.id]: 50 },
      current: { price: 48, [indicatorSource.id]: 49 },
    }).matches,
    true,
  );
  assert.equal(
    evaluateChartAlertCondition(sourceComparison, {
      previous: { price: 51 },
      current: { price: 48, [indicatorSource.id]: 49 },
    }).matches,
    false,
  );
});

test('distinguishes persistent state matches from transitions', () => {
  assert.deepEqual(
    evaluateChartAlertCondition(comparisonCondition('greater-than'), frame(99, 101)),
    {
      matches: true,
      transitioned: true,
    },
  );
  assert.deepEqual(
    evaluateChartAlertCondition(comparisonCondition('greater-than'), frame(101, 102)),
    { matches: true, transitioned: false },
  );
  assert.deepEqual(evaluateChartAlertCondition(channelCondition('inside-channel'), frame(15, 16)), {
    matches: true,
    transitioned: false,
  });
  assert.deepEqual(
    evaluateChartAlertCondition(channelCondition('outside-channel'), frame(25, 26)),
    {
      matches: true,
      transitioned: false,
    },
  );
  assert.equal(didChartAlertTransition(true, false), true);
  assert.equal(didChartAlertTransition(true, true), false);
  assert.equal(didChartAlertTransition(false, false), false);
});

test('ANDs conditions and transitions when the final member becomes true', () => {
  const conditions: ChartAlertConditionV1[] = [
    comparisonCondition('greater-than'),
    {
      kind: 'comparison',
      source: volumeSource,
      operator: 'less-than',
      comparator: valueComparator(500),
    },
  ];
  const transitionFrame = {
    previous: { price: 99, volume: 400 },
    current: { price: 101, volume: 400 },
  };

  assert.deepEqual(evaluateChartAlertConditions(conditions, transitionFrame), {
    matches: true,
    transitioned: true,
  });
  assert.deepEqual(
    evaluateChartAlertConditions(conditions, {
      previous: { price: 101, volume: 400 },
      current: { price: 102, volume: 450 },
    }),
    { matches: true, transitioned: false },
  );
  assert.deepEqual(
    evaluateChartAlertConditions(conditions, {
      previous: { price: 99, volume: 400 },
      current: { price: 101, volume: 600 },
    }),
    { matches: false, transitioned: false },
  );
  assert.deepEqual(evaluateChartAlertConditions([], transitionFrame), {
    matches: false,
    transitioned: false,
  });
  assert.deepEqual(evaluateChartAlert(createAlert({ conditions }), transitionFrame), {
    matches: true,
    transitioned: true,
  });
});

test('handles reversed channels, exact movement thresholds, and unsafe numeric inputs', () => {
  const reversed: ChartAlertConditionV1 = {
    ...channelCondition('inside-channel'),
    lower: valueComparator(20),
    upper: valueComparator(10),
  };
  assert.equal(evaluateChartAlertCondition(reversed, frame(5, 15)).matches, true);
  assert.equal(
    evaluateChartAlertCondition(movementCondition('moving-up'), frame(100, 104.99)).matches,
    false,
  );
  assert.equal(
    evaluateChartAlertCondition(movementCondition('moving-down-percent'), frame(0, -100)).matches,
    false,
  );
  assert.equal(
    evaluateChartAlertCondition(comparisonCondition('greater-than'), {
      previous: { price: 99 },
      current: { price: Number.NaN },
    }).matches,
    false,
  );
});

test('enforces once-only and every-time trigger state with a sixty-second throttle', () => {
  const matching = { matches: true, transitioned: true };
  const persistent = { matches: true, transitioned: false };

  assert.equal(shouldTriggerChartAlert(createAlert(), matching, NOW), true);
  assert.equal(shouldTriggerChartAlert(createAlert({ triggerCount: 1 }), matching, NOW), false);
  assert.equal(
    shouldTriggerChartAlert(
      createAlert({
        trigger: 'every-time',
        triggerCount: 1,
        lastTriggeredAt: NOW - CHART_ALERT_EVERY_TIME_THROTTLE_MS + 1,
      }),
      persistent,
      NOW,
    ),
    false,
  );
  assert.equal(
    shouldTriggerChartAlert(
      createAlert({
        trigger: 'every-time',
        triggerCount: 1,
        lastTriggeredAt: NOW - CHART_ALERT_EVERY_TIME_THROTTLE_MS,
      }),
      persistent,
      NOW,
    ),
    true,
  );
  assert.equal(
    shouldTriggerChartAlert(createAlert({ trigger: 'every-time' }), persistent, NOW),
    true,
  );
  assert.equal(
    shouldTriggerChartAlert(
      createAlert({ trigger: 'every-time' }),
      {
        matches: false,
        transitioned: false,
      },
      NOW,
    ),
    false,
  );
  assert.equal(shouldTriggerChartAlert(createAlert({ paused: true }), matching, NOW), false);
  assert.equal(shouldTriggerChartAlert(createAlert(), matching, Number.NaN), false);
  assert.equal(
    shouldTriggerChartAlert(createAlert({ expiration: 'custom', expiresAt: NOW }), matching, NOW),
    false,
  );
});

test('resolves expiry presets and treats the boundary as expired', () => {
  assert.equal(isChartAlertExpired(null, NOW), false);
  assert.equal(isChartAlertExpired(NOW + 1, NOW), false);
  assert.equal(isChartAlertExpired(NOW, NOW), true);
  assert.equal(resolveChartAlertExpiry('open-ended', NOW), null);
  assert.equal(resolveChartAlertExpiry('one-week', NOW), NOW + 7 * 24 * 60 * 60 * 1_000);
  assert.equal(resolveChartAlertExpiry('custom', NOW, NOW + 123), NOW + 123);
  assert.throws(() => resolveChartAlertExpiry('custom', NOW, NOW), /after the current time/);

  const lateMorning = new Date(2026, 7, 22, 10, 30, 45, 100).getTime();
  const endOfDay = new Date(resolveChartAlertExpiry('end-of-day', lateMorning) ?? 0);
  assert.deepEqual(
    [endOfDay.getHours(), endOfDay.getMinutes(), endOfDay.getSeconds(), endOfDay.getMilliseconds()],
    [23, 59, 59, 999],
  );

  const january31 = new Date(2026, 0, 31, 12, 0, 0, 0).getTime();
  const oneMonth = new Date(resolveChartAlertExpiry('one-month', january31) ?? 0);
  assert.deepEqual(
    [oneMonth.getFullYear(), oneMonth.getMonth(), oneMonth.getDate(), oneMonth.getHours()],
    [2026, 1, 28, 12],
  );
});

test('evaluates weekly local schedules, exact boundaries, and overnight windows', () => {
  const monday = new Date(2026, 7, 24, 9, 30, 0, 0);
  assert.equal(monday.getDay(), 1);
  const daytime: ChartAlertScheduleV1 = {
    kind: 'weekly',
    days: [1],
    startMinute: 9 * 60 + 30,
    endMinute: 16 * 60,
  };
  assert.equal(isWithinChartAlertSchedule(daytime, monday.getTime()), true);
  assert.equal(isWithinChartAlertSchedule(daytime, new Date(2026, 7, 24, 15, 59).getTime()), true);
  assert.equal(isWithinChartAlertSchedule(daytime, new Date(2026, 7, 24, 16, 0).getTime()), false);
  assert.equal(isWithinChartAlertSchedule(daytime, new Date(2026, 7, 25, 10, 0).getTime()), false);

  const overnight: ChartAlertScheduleV1 = {
    kind: 'weekly',
    days: [1],
    startMinute: 22 * 60,
    endMinute: 2 * 60,
  };
  assert.equal(isWithinChartAlertSchedule(overnight, new Date(2026, 7, 24, 23, 0).getTime()), true);
  assert.equal(isWithinChartAlertSchedule(overnight, new Date(2026, 7, 25, 1, 59).getTime()), true);
  assert.equal(isWithinChartAlertSchedule(overnight, new Date(2026, 7, 25, 2, 0).getTime()), false);

  const allMonday: ChartAlertScheduleV1 = {
    kind: 'weekly',
    days: [1],
    startMinute: 0,
    endMinute: 0,
  };
  assert.equal(isWithinChartAlertSchedule(allMonday, monday.getTime()), true);
  assert.equal(isWithinChartAlertSchedule(allMonday, new Date(2026, 7, 25, 1).getTime()), false);
  assert.equal(isWithinChartAlertSchedule({ kind: 'always' }, Number.NaN), true);
});

test('formats readable condition, name, and notification summaries', () => {
  const sourceComparison: ChartAlertConditionV1 = {
    kind: 'comparison',
    source: priceSource,
    operator: 'greater-than',
    comparator: { kind: 'source', sourceId: indicatorSource.id },
  };
  const percent = movementCondition('moving-up-percent', 2.5);
  assert.equal(
    formatChartAlertCondition(sourceComparison, [indicatorSource]),
    'Price Greater Than RSI',
  );
  assert.equal(
    formatChartAlertCondition(channelCondition('inside-channel')),
    'Price Inside Channel 10 – 20',
  );
  assert.equal(formatChartAlertCondition(percent), 'Price Moving Up 2.5%');
  assert.equal(
    formatChartAlertConditions([sourceComparison, percent], [indicatorSource]),
    'Price Greater Than RSI AND Price Moving Up 2.5%',
  );
  assert.equal(
    buildDefaultChartAlertName({ symbol: 'AAPL', conditions: [sourceComparison] }, [
      indicatorSource,
    ]),
    'AAPL Price Greater Than RSI',
  );
  assert.equal(
    formatChartAlertName({ name: '  ', symbol: 'AAPL', conditions: [sourceComparison] }, [
      indicatorSource,
    ]),
    'AAPL Price Greater Than RSI',
  );
  assert.equal(
    formatChartAlertName({ name: 'Breakout', symbol: 'AAPL', conditions: [] }),
    'Breakout',
  );
  assert.equal(formatChartAlertNotificationSummary(notifications), 'Browser, Toast, Sound');
  assert.equal(
    formatChartAlertNotificationSummary({
      ...notifications,
      browser: false,
      inApp: false,
      sound: { enabled: false, cadence: 'once' },
    }),
    'None',
  );
  assert.equal(
    formatChartAlertNotificationSummary({
      ...notifications,
      webhookUrl: 'https://example.com/alert',
      email: true,
      alternativeEmail: true,
    }),
    'Browser, Toast, Sound, Webhook, Email, Alternative email unavailable',
  );
});

test('resolves the documented placeholders once and leaves unknown placeholders intact', () => {
  const time = Date.parse('2026-08-22T12:34:56.000Z');
  const template =
    '{{ticker}}|{{exchange}}|{{interval}}|{{time}}|{{open}}|{{high}}|{{low}}|{{close}}|{{volume}}|{{currency}}|{{unknown}}';
  assert.equal(
    resolveChartAlertPlaceholders(template, {
      ticker: 'AAPL',
      exchange: 'NASDAQ',
      interval: '1D',
      currency: 'USD',
      time,
      candle: {
        time,
        open: 123.4,
        high: 130,
        low: 120,
        close: 128.5,
        volume: 1_000,
      },
    }),
    'AAPL|NASDAQ|1D|2026-08-22T12:34:56.000Z|123.4|130|120|128.5|1,000|USD|{{unknown}}',
  );
  assert.equal(
    resolveChartAlertPlaceholders('{{ticker}} {{close}}', { ticker: '{{close}}' }),
    '{{close}} ',
  );
});

test('creates a coherent one-month default draft', () => {
  const draft = createDefaultChartAlertDraft({
    source: priceSource,
    currentValue: 123.45,
    symbol: 'AAPL',
    exchange: 'NASDAQ',
    interval: '1D',
    currency: 'USD',
    now: NOW,
  });
  assert.equal(draft.version, 1);
  assert.equal(draft.trigger, 'once');
  assert.equal(draft.expiration, 'one-month');
  assert.ok(draft.expiresAt !== null && draft.expiresAt > NOW);
  assert.equal(draft.conditions[0]?.kind, 'comparison');
  assert.equal(draft.name, 'AAPL Price Crossing 123.45');
  assert.equal(draft.message, '{{ticker}} Crossing 123.45');
  assert.equal(draft.notifications.inApp, true);
});

test('strictly parses a valid v1 storage payload without retaining object aliases', () => {
  const alert = createAlert();
  const log = createLog();
  const raw = JSON.stringify({ version: 1, alerts: [alert], logs: [log] });
  const parsed = parseChartAlertsStorage(raw);

  assert.deepEqual(parsed, { version: 1, alerts: [alert], logs: [log] });
  assert.notStrictEqual(parsed?.alerts[0], alert);
  assert.notStrictEqual(parsed?.alerts[0]?.conditions[0], alert.conditions[0]);
  assert.deepEqual(createEmptyChartAlertsStorage(), { version: 1, alerts: [], logs: [] });
});

test('rejects malformed, wrong-version, unsafe, or partially invalid persisted payloads', () => {
  const alert = createAlert();
  const valid = { version: 1, alerts: [alert], logs: [createLog()] };
  const cases: unknown[] = [
    null,
    '',
    '{',
    JSON.stringify({ version: 2, alerts: [], logs: [] }),
    JSON.stringify({ ...valid, extra: true }),
    JSON.stringify({ ...valid, alerts: [{ ...alert, name: '' }] }),
    JSON.stringify({
      ...valid,
      alerts: [
        alert,
        {
          ...alert,
          id: 'alert-2',
          conditions: [{ ...comparisonCondition('greater-than'), operator: 'not-an-operator' }],
        },
      ],
    }),
    JSON.stringify({
      ...valid,
      alerts: [
        {
          ...alert,
          notifications: { ...notifications, webhookUrl: 'http://example.com/insecure' },
        },
      ],
    }),
    JSON.stringify({
      ...valid,
      alerts: [{ ...alert, createdAt: NOW, updatedAt: NOW - 1 }],
    }),
    JSON.stringify({
      ...valid,
      alerts: [{ ...alert, expiration: 'open-ended', expiresAt: NOW + 1 }],
    }),
  ];

  for (const candidate of cases) {
    assert.equal(parseChartAlertsStorage(typeof candidate === 'string' ? candidate : null), null);
  }
  assert.equal(parseChartAlertsStorage(' '.repeat(CHART_ALERT_MAX_STORAGE_LENGTH + 1)), null);
});

test('bounds valid alert and log collections during parsing and serialization', () => {
  const alerts = Array.from({ length: CHART_ALERT_MAX_ALERTS + 2 }, (_, index) =>
    createAlert({ id: `alert-${index}` }),
  );
  const logs = Array.from({ length: CHART_ALERT_MAX_LOG_ENTRIES + 2 }, (_, index) =>
    createLog(index),
  );
  const parsed = parseChartAlertsStorage(JSON.stringify({ version: 1, alerts, logs }));

  assert.equal(parsed?.alerts.length, CHART_ALERT_MAX_ALERTS);
  assert.equal(parsed?.logs.length, CHART_ALERT_MAX_LOG_ENTRIES);
  assert.equal(parsed?.alerts.at(-1)?.id, `alert-${CHART_ALERT_MAX_ALERTS - 1}`);
  assert.equal(parsed?.logs.at(-1)?.id, `log-${CHART_ALERT_MAX_LOG_ENTRIES - 1}`);

  const serialized = JSON.parse(serializeChartAlertsStorage({ version: 1, alerts, logs })) as {
    alerts: unknown[];
    logs: unknown[];
  };
  assert.equal(serialized.alerts.length, CHART_ALERT_MAX_ALERTS);
  assert.equal(serialized.logs.length, CHART_ALERT_MAX_LOG_ENTRIES);
});

test('scopes storage and hydration readiness to the exact authenticated user', () => {
  const firstKey = getChartAlertsStorageKey('account/a:b@example.com');
  const secondKey = getChartAlertsStorageKey('account/a:b@example.net');

  assert.notEqual(firstKey, secondKey);
  assert.notEqual(firstKey, CHART_ALERTS_STORAGE_KEY);
  assert.match(firstKey, /:user:account%2Fa%3Ab%40example\.com$/);
  assert.equal(isChartAlertsHydratedForUser('account-a', 'account-a', true), true);
  assert.equal(isChartAlertsHydratedForUser('account-b', 'account-a', true), false);
  assert.equal(isChartAlertsHydratedForUser(null, null, true), false);
  assert.equal(isChartAlertsHydratedForUser('account-a', 'account-a', false), false);
});

test('merges duplicate symbol and interval snapshots without dropping pane sources', () => {
  const runtimeIndicator: ChartAlertSourceV1 = {
    id: 'indicator:runtime-rsi:0',
    label: 'RSI · RSI',
    kind: 'indicator',
    indicatorId: 'runtime-rsi',
    lineIndex: 0,
  };
  const snapshots: ChartAlertRuntimeSnapshot[] = [
    {
      symbol: 'AAPL',
      interval: '1D',
      current: { price: 101 },
      previous: { price: 100 },
      ticker: 'AAPL',
      sources: [priceSource],
    },
    {
      symbol: 'AAPL',
      interval: '1D',
      current: { [runtimeIndicator.id]: 55 },
      previous: { [runtimeIndicator.id]: 54 },
      time: 0,
      sources: [runtimeIndicator],
    },
  ];

  const merged = Array.from(mergeChartAlertRuntimeSnapshots(snapshots).values());
  assert.equal(merged.length, 1);
  assert.deepEqual(merged[0]?.current, { price: 101, [runtimeIndicator.id]: 55 });
  assert.deepEqual(merged[0]?.previous, { price: 100, [runtimeIndicator.id]: 54 });
  assert.equal(merged[0]?.ticker, 'AAPL');
  assert.equal(merged[0]?.time, 0);
  assert.deepEqual(
    merged[0]?.sources?.map((source) => source.id),
    ['price', runtimeIndicator.id],
  );
});

test('resolves restored indicators by compatible metadata and rejects stale exact IDs', () => {
  const persistedIndicator: ChartAlertSourceV1 = {
    id: 'indicator:saved-rsi:0',
    label: 'RSI · RSI',
    kind: 'indicator',
    indicatorId: 'saved-rsi',
    lineIndex: 0,
  };
  const restoredIndicator: ChartAlertSourceV1 = {
    ...persistedIndicator,
    id: 'indicator:restored-rsi:0',
    indicatorId: 'restored-rsi',
  };
  const indicatorAlert = createAlert({
    conditions: [
      {
        kind: 'comparison',
        source: persistedIndicator,
        operator: 'greater-than',
        comparator: valueComparator(50),
      },
    ],
  });
  const restored = resolveChartAlertRuntimeSnapshot(indicatorAlert, {
    symbol: 'AAPL',
    interval: '1D',
    current: { [restoredIndicator.id]: 55 },
    previous: { [restoredIndicator.id]: 54 },
    sources: [restoredIndicator],
  });

  assert.equal(areChartAlertSourcesCompatible(persistedIndicator, restoredIndicator), true);
  assert.equal(restored?.current[persistedIndicator.id], 55);
  assert.equal(restored?.previous[persistedIndicator.id], 54);
  assert.equal(restored?.sources?.[0]?.id, persistedIndicator.id);

  const changedIndicator = { ...persistedIndicator, label: 'RSI (20) · RSI' };
  assert.equal(areChartAlertSourcesCompatible(persistedIndicator, changedIndicator), false);
  assert.equal(
    resolveChartAlertRuntimeSnapshot(indicatorAlert, {
      symbol: 'AAPL',
      interval: '1D',
      current: { [persistedIndicator.id]: 55 },
      previous: { [persistedIndicator.id]: 54 },
      sources: [changedIndicator],
    }),
    null,
  );
});

test('seeds transition operators from the first live observation', () => {
  const firstObservation = createLiveChartAlertEvaluationFrame({ price: 105 });
  assert.equal(
    evaluateChartAlertCondition(comparisonCondition('crossing-up'), firstObservation).matches,
    false,
  );
  assert.equal(
    evaluateChartAlertCondition(channelCondition('entering-channel'), firstObservation).matches,
    false,
  );
  assert.equal(
    evaluateChartAlertCondition(movementCondition('moving-up'), firstObservation).matches,
    false,
  );
  assert.equal(
    evaluateChartAlertCondition(comparisonCondition('greater-than'), firstObservation).matches,
    true,
  );

  const nextObservation = createLiveChartAlertEvaluationFrame({ price: 101 }, { price: 99 });
  assert.equal(
    evaluateChartAlertCondition(comparisonCondition('crossing-up'), nextObservation).matches,
    true,
  );
});

test('trims oldest logs until persisted storage fits and keeps state symmetric', () => {
  const logs = Array.from({ length: CHART_ALERT_MAX_LOG_ENTRIES }, (_, index) => ({
    ...createLog(index),
    conditionSummary: 'c'.repeat(10_000),
    message: 'm'.repeat(10_000),
  }));
  const storage = { version: 1 as const, alerts: [createAlert()], logs };
  const compacted = compactChartAlertsStorage(storage);
  const serialized = serializeChartAlertsStorage(storage);
  const parsed = parseChartAlertsStorage(serialized);

  assert.ok(serialized.length <= CHART_ALERT_MAX_STORAGE_LENGTH);
  assert.ok(compacted.logs.length > 0);
  assert.ok(compacted.logs.length < logs.length);
  assert.equal(compacted.logs[0]?.id, logs[0]?.id);
  assert.equal(compacted.logs.at(-1)?.id, logs[compacted.logs.length - 1]?.id);
  assert.deepEqual(parsed, compacted);
  assert.equal(serializeChartAlertsStorage(compacted), serialized);
});

test('rejects storage when bounded alert records alone exceed the size limit', () => {
  const alerts = Array.from({ length: CHART_ALERT_MAX_ALERTS }, (_, index) =>
    createAlert({
      id: `alert-${index}`,
      message: 'm'.repeat(10_000),
    }),
  );
  const storage = { version: 1 as const, alerts, logs: [] };

  assert.throws(() => compactChartAlertsStorage(storage), RangeError);
  assert.throws(() => serializeChartAlertsStorage(storage), RangeError);
});

test('the alerts service evaluates an unpaused alert it can read, charted or not', () => {
  const priceCloseSource: ChartAlertSourceV1 = { id: 'price.close', label: 'Price', kind: 'price' };
  const emailAlert = createAlert({
    symbol: 'STOCK:INNV',
    interval: '1w',
    conditions: [
      {
        kind: 'comparison',
        source: priceCloseSource,
        operator: 'crossing',
        comparator: valueComparator(8.75),
      },
    ],
    notifications: { ...notifications, email: true },
  });
  const withSource = (source: ChartAlertSourceV1): ChartAlertV1 => ({
    ...emailAlert,
    conditions: [
      { kind: 'comparison', source, operator: 'crossing', comparator: valueComparator(8.75) },
    ],
  });

  assert.equal(isEvaluatedByAlertsService(emailAlert), true);
  assert.equal(isEvaluatedByAlertsService({ ...emailAlert, symbol: 'INDEX:SPX' }), true);
  // Email off: watched all the same (toast and sound reach an open tab of the account).
  assert.equal(isEvaluatedByAlertsService({ ...emailAlert, notifications }), true);
  assert.equal(isEvaluatedByAlertsService({ ...emailAlert, paused: true }), false);
  // The service computes no indicator and requests no ratio or breadth series.
  assert.equal(isEvaluatedByAlertsService(withSource(indicatorSource)), false);
  assert.equal(isEvaluatedByAlertsService({ ...emailAlert, symbol: 'BTCUSDT/ETHUSDT' }), false);
  assert.equal(isEvaluatedByAlertsService({ ...emailAlert, symbol: 'INDEX:S5FI' }), false);
  assert.equal(getChartAlertEmailUnavailableReason(emailAlert), null);
  assert.equal(
    getChartAlertEmailUnavailableReason({ ...emailAlert, symbol: 'INDEX:S5FI' }),
    'Email is not available for ratio and market breadth charts.',
  );
  assert.equal(
    getChartAlertEmailUnavailableReason(withSource(indicatorSource)),
    'Email works for price, volume and drawn-line conditions. This alert reads an indicator.',
  );
});
