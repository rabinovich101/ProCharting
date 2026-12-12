import assert from 'node:assert/strict';
import test from 'node:test';

import {
  CHART_ALERT_PULLED_TRIGGER_MAX_AGE_MS,
  findPulledTriggers,
  fromChartAlertEventRow,
  fromChartAlertRow,
  mergeChartAlertLogs,
  mergeChartAlerts,
  toChartAlertRow,
  type ChartAlertRow,
  type RemoteChartAlert,
} from '../features/chart/lib/chart-alert-sync.ts';
import {
  CHART_ALERT_STORAGE_VERSION,
  createDefaultChartAlertDraft,
  isWithinChartAlertSchedule,
  type ChartAlert,
  type ChartAlertLogEntry,
} from '../features/chart/lib/chart-alerts.ts';

const PRICE = { id: 'price:close', label: 'Price', kind: 'price' } as const;
const NOW = Date.UTC(2026, 11, 7, 12, 0, 0);

const createAlert = (id: string, overrides: Partial<ChartAlert> = {}): ChartAlert => ({
  ...createDefaultChartAlertDraft({
    source: PRICE,
    currentValue: 100,
    symbol: 'BINANCE:BTCUSDT',
    exchange: 'Binance',
    interval: '1m',
    currency: 'USDT',
    now: NOW,
  }),
  id,
  paused: false,
  createdAt: NOW - 10_000,
  updatedAt: NOW - 5_000,
  triggerCount: 0,
  ...overrides,
});

const toRemote = (
  alert: ChartAlert,
  overrides: Partial<RemoteChartAlert> = {},
): RemoteChartAlert => ({
  serverId: `00000000-0000-4000-8000-${alert.id.length.toString().padStart(12, '0')}`,
  clientId: alert.id,
  updatedAt: alert.updatedAt,
  deletedAt: null,
  alert,
  ...overrides,
});

const createRow = (alert: ChartAlert, overrides: Partial<ChartAlertRow> = {}): ChartAlertRow => {
  const upsert = toChartAlertRow(alert, 'user-1', 'Asia/Jerusalem');
  return {
    id: '11111111-1111-4111-8111-111111111111',
    client_id: upsert.client_id,
    definition: upsert.definition,
    paused: upsert.paused,
    client_updated_at: upsert.client_updated_at,
    trigger_count: alert.triggerCount,
    last_triggered_at:
      alert.lastTriggeredAt === undefined ? null : new Date(alert.lastTriggeredAt).toISOString(),
    created_at: new Date(NOW).toISOString(),
    deleted_at: null,
    ...overrides,
  };
};

test('an upsert row carries only the columns an account may write', () => {
  const alert = createAlert('alert:a', { triggerCount: 3, lastTriggeredAt: NOW - 1_000 });
  const row = toChartAlertRow(alert, 'user-1', 'Asia/Jerusalem');
  assert.deepEqual(Object.keys(row).sort(), [
    'client_id',
    'client_updated_at',
    'definition',
    'deleted_at',
    'paused',
    'time_zone',
    'user_id',
  ]);
  assert.equal(row.client_updated_at, new Date(alert.updatedAt).toISOString());
  assert.equal(row.definition.createdAt, alert.createdAt);
  assert.equal('triggerCount' in row.definition, false);
  assert.equal('id' in row.definition, false);
});

test('a row round-trips to the same alert, with the account trigger state', () => {
  const alert = createAlert('alert:a');
  const remote = fromChartAlertRow(
    createRow(alert, { trigger_count: '2', last_triggered_at: new Date(NOW - 2_000).toISOString() }),
  );
  assert.ok(remote?.alert);
  assert.deepEqual(remote.alert, { ...alert, triggerCount: 2, lastTriggeredAt: NOW - 2_000 });
  assert.equal(remote.serverId, '11111111-1111-4111-8111-111111111111');
});

test('a tombstone row and a malformed row', () => {
  const alert = createAlert('alert:a');
  const tombstone = fromChartAlertRow(
    createRow(alert, { deleted_at: new Date(NOW).toISOString() }),
  );
  assert.deepEqual(tombstone && { alert: tombstone.alert, deletedAt: tombstone.deletedAt }, {
    alert: null,
    deletedAt: NOW,
  });
  assert.equal(
    fromChartAlertRow(createRow(alert, { definition: { ...createRow(alert).definition as object, symbol: 7 } })),
    null,
  );
});

test('an event row becomes a log entry under the browser alert id', () => {
  assert.deepEqual(
    fromChartAlertEventRow({
      id: '22222222-2222-4222-8222-222222222222',
      triggered_at: new Date(NOW).toISOString(),
      alert_name: 'BTC up',
      symbol: 'BINANCE:BTCUSDT',
      condition_summary: 'Price Crossing 100',
      message: 'hi',
      chart_alerts: { client_id: 'alert:a' },
    }),
    {
      version: CHART_ALERT_STORAGE_VERSION,
      id: '22222222-2222-4222-8222-222222222222',
      alertId: 'alert:a',
      alertName: 'BTC up',
      symbol: 'BINANCE:BTCUSDT',
      triggeredAt: NOW,
      conditionSummary: 'Price Crossing 100',
      message: 'hi',
    },
  );
});

test('first sync imports local alerts and adopts account-only alerts', () => {
  const local = createAlert('alert:local');
  const remoteOnly = createAlert('alert:remote', { createdAt: NOW - 1_000, updatedAt: NOW - 1_000 });
  const result = mergeChartAlerts({
    local: [local],
    remote: [toRemote(remoteOnly)],
    pendingDeletes: {},
  });
  assert.deepEqual(result.alerts.map((alert) => alert.id), ['alert:remote', 'alert:local']);
  assert.deepEqual(result.toPush.map((alert) => alert.id), ['alert:local']);
  assert.equal(result.serverIds.has('alert:remote'), true);
});

test('a line alert survives the account round trip and a local copy an older tab wiped', () => {
  const [condition] = createAlert('alert:base').conditions;
  assert.equal(condition?.kind, 'comparison');
  const line = createAlert('alert:line', {
    conditions: [
      {
        ...(condition as Extract<typeof condition, { kind: 'comparison' }>),
        comparator: {
          kind: 'drawing',
          drawingId: 'trend-line-1765000000000-abc123',
          rail: 'base',
          label: 'Trend Line',
          line: { points: [{ time: NOW - 86_400_000, price: 90 }, { time: NOW, price: 95 }], extendStart: false, extendEnd: true },
        },
      },
    ],
  });
  const remote = fromChartAlertRow(createRow(line));
  assert.deepEqual(remote?.alert?.conditions, line.conditions);

  // A tab on the release before line alerts reads the stored payload as empty and writes back
  // only what it can read. Nothing marks the line alert deleted, so the account restores it.
  const result = mergeChartAlerts({ local: [], remote: [remote!], pendingDeletes: {} });
  assert.deepEqual(result.alerts.map((alert) => alert.id), ['alert:line']);
  assert.deepEqual(result.toTombstone, []);
});

test('the newer edit wins on either side', () => {
  const mine = createAlert('alert:a', { name: 'Mine', updatedAt: NOW });
  const theirs = createAlert('alert:a', { name: 'Theirs', updatedAt: NOW - 1 });
  const localWins = mergeChartAlerts({ local: [mine], remote: [toRemote(theirs)], pendingDeletes: {} });
  assert.equal(localWins.alerts[0]?.name, 'Mine');
  assert.deepEqual(localWins.toPush.map((alert) => alert.name), ['Mine']);

  const remoteWins = mergeChartAlerts({
    local: [{ ...mine, updatedAt: NOW - 2 }],
    remote: [toRemote({ ...theirs, triggerCount: 0 })],
    pendingDeletes: {},
  });
  assert.equal(remoteWins.alerts[0]?.name, 'Theirs');
  assert.equal(remoteWins.toPush.length, 0);
});

test('on a tie the later trigger state of the two wins, so a fired once alert stays fired', () => {
  const mine = createAlert('alert:a', { triggerCount: 1, lastTriggeredAt: NOW - 3_000 });
  const theirs = createAlert('alert:a', { triggerCount: 0 });
  const merged = mergeChartAlerts({ local: [mine], remote: [toRemote(theirs)], pendingDeletes: {} });
  assert.equal(merged.alerts[0]?.triggerCount, 1);
  assert.equal(merged.alerts[0]?.lastTriggeredAt, NOW - 3_000);
  assert.equal(merged.toPush.length, 0);

  assert.deepEqual(merged.toRaise.map((alert) => [alert.id, alert.triggerCount]), [['alert:a', 1]]);

  const serverFired = mergeChartAlerts({
    local: [createAlert('alert:a')],
    remote: [toRemote(createAlert('alert:a', { triggerCount: 4, lastTriggeredAt: NOW }))],
    pendingDeletes: {},
  });
  assert.equal(serverFired.alerts[0]?.triggerCount, 4);
  assert.equal(serverFired.alerts[0]?.lastTriggeredAt, NOW);
  assert.deepEqual(serverFired.toRaise, [], 'the account is ahead: nothing to raise');
});

test('pending deletes: tombstoned when live, settled when gone, overruled by a later edit', () => {
  const live = createAlert('alert:live');
  const edited = createAlert('alert:edited', { updatedAt: NOW });
  const result = mergeChartAlerts({
    local: [],
    remote: [toRemote(live), toRemote(edited)],
    pendingDeletes: { 'alert:live': NOW - 1_000, 'alert:edited': NOW - 1_000, 'alert:gone': NOW },
  });
  assert.deepEqual(result.toTombstone, ['alert:live']);
  assert.deepEqual(result.settledDeletes, ['alert:gone']);
  assert.deepEqual(result.overruledDeletes, ['alert:edited']);
  assert.deepEqual(result.alerts.map((alert) => alert.id), ['alert:edited']);
});

test('an account tombstone removes the local copy unless it was edited afterwards', () => {
  const alert = createAlert('alert:a', { updatedAt: NOW - 5_000 });
  const tombstone = toRemote(alert, { alert: null, deletedAt: NOW - 1_000, updatedAt: NOW - 1_000 });
  const removed = mergeChartAlerts({ local: [alert], remote: [tombstone], pendingDeletes: {} });
  assert.deepEqual(removed.alerts, []);
  assert.deepEqual(removed.toPush, []);

  const editedAfter = { ...alert, updatedAt: NOW };
  const kept = mergeChartAlerts({ local: [editedAfter], remote: [tombstone], pendingDeletes: {} });
  assert.deepEqual(kept.alerts.map((entry) => entry.id), ['alert:a']);
  assert.deepEqual(kept.toPush.map((entry) => entry.id), ['alert:a']);
});

test('the account log replaces claimed entries; local-only entries stay', () => {
  const entry = (id: string, triggeredAt: number): ChartAlertLogEntry => ({
    version: CHART_ALERT_STORAGE_VERSION,
    id,
    alertId: 'alert:a',
    alertName: 'A',
    symbol: 'BINANCE:BTCUSDT',
    triggeredAt,
    conditionSummary: 'c',
    message: '',
  });
  const merged = mergeChartAlertLogs(
    [entry('log:offline', NOW - 10), entry('33333333-3333-4333-8333-333333333333', NOW - 20)],
    [entry('44444444-4444-4444-8444-444444444444', NOW)],
  );
  assert.deepEqual(merged.map((item) => item.id), [
    '44444444-4444-4444-8444-444444444444',
    'log:offline',
  ]);
});

test('a pull announces recent triggers recorded elsewhere, once, for alerts held here', () => {
  const entry = (id: string, alertId: string, triggeredAt: number): ChartAlertLogEntry => ({
    version: CHART_ALERT_STORAGE_VERSION,
    id,
    alertId,
    alertName: alertId,
    symbol: 'STOCK:BEAM',
    triggeredAt,
    conditionSummary: 'Price Crossing 8.75',
    message: '',
  });
  const repeating = createAlert('alert:repeating', {
    trigger: 'every-time',
    triggerCount: 4,
    lastTriggeredAt: NOW - 5_000,
  });
  const once = createAlert('alert:once', {
    trigger: 'once',
    triggerCount: 1,
    lastTriggeredAt: NOW - 2_000,
  });
  // This browser claimed one trigger itself; the pull brings the account's whole log.
  const claimedHere = entry('event-mine', repeating.id, NOW - 130_000);
  const previousLogs = [claimedHere];
  const remoteLogs = [
    entry('event-old', repeating.id, NOW - 600_000),
    claimedHere,
    entry('event-server-1', repeating.id, NOW - 65_000),
    entry('event-server-2', repeating.id, NOW - 5_000),
    entry('event-once', once.id, NOW - 2_000),
    entry('event-deleted-alert', 'alert:deleted', NOW - 1_000),
    entry('event-clock-ahead', once.id, NOW + CHART_ALERT_PULLED_TRIGGER_MAX_AGE_MS + 1),
  ];
  const mergedLogs = mergeChartAlertLogs(previousLogs, remoteLogs);
  const pulled = findPulledTriggers({
    previousLogs,
    mergedLogs,
    alerts: [repeating, once],
    now: NOW,
  });

  assert.deepEqual(
    pulled.map(({ log, alertBeforeTrigger }) => [
      log.id,
      alertBeforeTrigger.triggerCount,
      alertBeforeTrigger.lastTriggeredAt,
    ]),
    [
      // Oldest first, each with the trigger state before it, for the sound cadence.
      ['event-server-1', 2, NOW - 130_000],
      ['event-server-2', 3, NOW - 65_000],
      ['event-once', 0, undefined],
    ],
  );
  assert.equal(pulled[2]!.alertBeforeTrigger.notifications, once.notifications);
  // Another tab merges after this one committed the log: nothing is new to it.
  assert.deepEqual(
    findPulledTriggers({
      previousLogs: mergedLogs,
      mergedLogs,
      alerts: [repeating, once],
      now: NOW,
    }),
    [],
  );
});

test('a weekly schedule reads the stored zone when one is given', () => {
  const schedule = {
    kind: 'weekly',
    days: [1],
    startMinute: 9 * 60 + 30,
    endMinute: 16 * 60,
  } as const;
  // Monday 2026-12-07 07:30 UTC is 09:30 in Jerusalem (UTC+2) and 02:30 in New York.
  const at = Date.UTC(2026, 11, 7, 7, 30);
  assert.equal(isWithinChartAlertSchedule(schedule, at, 'Asia/Jerusalem'), true);
  assert.equal(isWithinChartAlertSchedule(schedule, at, 'America/New_York'), false);
  assert.equal(isWithinChartAlertSchedule(schedule, at - 60_000, 'Asia/Jerusalem'), false);
  assert.equal(isWithinChartAlertSchedule(schedule, at, 'Mars/Olympus'), false);
  // Summer time: 2026-07-06 is a Monday; 09:30 in Jerusalem is 06:30 UTC (UTC+3).
  assert.equal(isWithinChartAlertSchedule(schedule, Date.UTC(2026, 6, 6, 6, 30), 'Asia/Jerusalem'), true);
});
