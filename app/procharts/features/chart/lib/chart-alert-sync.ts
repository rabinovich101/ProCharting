// Account sync for chart alerts (`public.chart_alerts`, migration 055).
//
// localStorage stays the browser's working copy: the alerts runtime reads and writes it under
// its cross-tab lock exactly as before, so an account that cannot sync keeps working locally,
// and a rollback to a release without sync still finds every alert. This module maps between
// that copy and the account's rows, decides which side wins, and makes the network calls. Sync
// bookkeeping lives under its own key, never inside the alert payload, whose parser rejects
// unknown keys.

import type { SupabaseClient } from '@supabase/supabase-js';

import {
  CHART_ALERT_MAX_ALERTS,
  CHART_ALERT_MAX_LOG_ENTRIES,
  CHART_ALERT_STORAGE_VERSION,
  parseChartAlertsStorage,
  serializeChartAlertsStorage,
  type ChartAlert,
  type ChartAlertDraft,
  type ChartAlertLogEntry,
} from './chart-alerts.ts';

export const CHART_ALERT_SYNC_STATE_KEY = 'procharting.chart-alerts-sync:v1';
export const CHART_ALERT_SYNC_TIMEOUT_MS = 5_000;

const ALERT_COLUMNS =
  'id,client_id,definition,paused,client_updated_at,trigger_count,last_triggered_at,created_at,deleted_at';
const EVENT_COLUMNS =
  'id,triggered_at,alert_name,symbol,condition_summary,message,chart_alerts(client_id)';

/** The browser-owned part of an alert, stored as `definition`. */
type ChartAlertDefinition = ChartAlertDraft & { readonly createdAt: number };

/** A `chart_alerts` row as the sync reads it. */
export interface ChartAlertRow {
  readonly id: string;
  readonly client_id: string;
  readonly definition: unknown;
  readonly paused: boolean;
  readonly client_updated_at: string;
  readonly trigger_count: number | string;
  readonly last_triggered_at: string | null;
  readonly created_at: string;
  readonly deleted_at: string | null;
}

/** A `chart_alert_events` row with its alert's browser id embedded. */
export interface ChartAlertEventRow {
  readonly id: string;
  readonly triggered_at: string;
  readonly alert_name: string;
  readonly symbol: string;
  readonly condition_summary: string;
  readonly message: string;
  readonly chart_alerts: { readonly client_id: string } | null;
}

/** An account alert, live or tombstoned, keyed by the browser id it was saved under. */
export interface RemoteChartAlert {
  readonly serverId: string;
  readonly clientId: string;
  readonly updatedAt: number;
  readonly deletedAt: number | null;
  readonly alert: ChartAlert | null;
}

/** What the sync keeps between sessions: deletes the account has not confirmed yet. */
export interface ChartAlertSyncState {
  readonly pendingDeletes: Readonly<Record<string, number>>;
}

export interface ChartAlertMergeResult {
  readonly alerts: ChartAlert[];
  readonly serverIds: Map<string, string>;
  /** Local alerts the account lacks or holds an older copy of. */
  readonly toPush: ChartAlert[];
  /** Pending deletes whose alert is still live in the account. */
  readonly toTombstone: string[];
  /** Pending deletes the account already reflects; drop them from the sync state. */
  readonly settledDeletes: string[];
  /** Pending deletes an edit made elsewhere after the delete overruled. */
  readonly overruledDeletes: string[];
  /**
   * Alerts whose trigger state here is ahead of the account's copy of the same version: fired
   * here while the account was unreachable, or before the alert was imported.
   */
  readonly toRaise: ChartAlert[];
}

const parseTime = (value: string | null): number | null => {
  if (value === null) return null;
  const time = Date.parse(value);
  return Number.isFinite(time) ? time : null;
};

const toIso = (time: number): string => new Date(time).toISOString();

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Validates through the same parser localStorage uses, so a bad row can never be stored. */
const validate = (candidate: ChartAlert): ChartAlert | null => {
  try {
    return (
      parseChartAlertsStorage(
        serializeChartAlertsStorage({
          version: CHART_ALERT_STORAGE_VERSION,
          alerts: [candidate],
          logs: [],
        }),
      )?.alerts[0] ?? null
    );
  } catch {
    return null;
  }
};

export const toChartAlertDefinition = (alert: ChartAlert): ChartAlertDefinition => ({
  version: alert.version,
  symbol: alert.symbol,
  exchange: alert.exchange,
  interval: alert.interval,
  currency: alert.currency,
  conditions: alert.conditions,
  trigger: alert.trigger,
  expiration: alert.expiration,
  expiresAt: alert.expiresAt,
  schedule: alert.schedule,
  notifications: alert.notifications,
  name: alert.name,
  message: alert.message,
  createdAt: alert.createdAt,
});

/** The upsert payload: only the columns an account may write. */
export const toChartAlertRow = (alert: ChartAlert, userId: string, timeZone: string) => ({
  user_id: userId,
  client_id: alert.id,
  definition: toChartAlertDefinition(alert),
  time_zone: timeZone,
  paused: alert.paused,
  client_updated_at: toIso(alert.updatedAt),
  deleted_at: null,
});

export const fromChartAlertRow = (row: ChartAlertRow): RemoteChartAlert | null => {
  const updatedAt = parseTime(row.client_updated_at);
  const createdAtFallback = parseTime(row.created_at);
  if (typeof row.id !== 'string' || typeof row.client_id !== 'string' || updatedAt === null) {
    return null;
  }
  const deletedAt = parseTime(row.deleted_at);
  if (row.deleted_at !== null) {
    if (deletedAt === null) return null;
    return { serverId: row.id, clientId: row.client_id, updatedAt, deletedAt, alert: null };
  }
  if (!isRecord(row.definition)) return null;

  const { createdAt: storedCreatedAt, ...draft } = row.definition;
  const createdAt =
    typeof storedCreatedAt === 'number' && Number.isFinite(storedCreatedAt)
      ? storedCreatedAt
      : createdAtFallback;
  const triggerCount = Number(row.trigger_count);
  const lastTriggeredAt = parseTime(row.last_triggered_at);
  if (createdAt === null || !Number.isSafeInteger(triggerCount)) return null;

  const alert = validate({
    ...(draft as unknown as ChartAlertDraft),
    id: row.client_id,
    paused: row.paused,
    createdAt,
    updatedAt: Math.max(updatedAt, createdAt),
    triggerCount,
    ...(lastTriggeredAt === null ? {} : { lastTriggeredAt }),
  });
  if (!alert) return null;
  return { serverId: row.id, clientId: row.client_id, updatedAt: alert.updatedAt, deletedAt: null, alert };
};

export const fromChartAlertEventRow = (row: ChartAlertEventRow): ChartAlertLogEntry | null => {
  const triggeredAt = parseTime(row.triggered_at);
  const alertId = row.chart_alerts?.client_id;
  if (triggeredAt === null || typeof alertId !== 'string' || typeof row.id !== 'string') {
    return null;
  }
  return {
    version: CHART_ALERT_STORAGE_VERSION,
    id: row.id,
    alertId,
    alertName: row.alert_name || 'Alert',
    symbol: row.symbol,
    triggeredAt,
    conditionSummary: row.condition_summary,
    message: row.message,
  };
};

/**
 * Two copies of one alert version (same `updatedAt`) can only differ in trigger state, and
 * trigger state only grows within a version: the account's through claims, this browser's
 * through triggers it recorded while the account was unreachable, or from before the alert
 * was imported. The later of each wins, so a `once` alert that fired stays fired.
 */
const withLaterTriggerState = (theirs: ChartAlert, mine: ChartAlert): ChartAlert => {
  const lastTriggeredAt = Math.max(theirs.lastTriggeredAt ?? -1, mine.lastTriggeredAt ?? -1);
  return {
    ...theirs,
    triggerCount: Math.max(theirs.triggerCount, mine.triggerCount),
    ...(lastTriggeredAt < 0 ? {} : { lastTriggeredAt }),
    ...(mine.lastConditionMet === undefined ? {} : { lastConditionMet: mine.lastConditionMet }),
  };
};

/** True when `mine` has fired more often, or more recently, than `theirs`. */
export const isTriggerStateAhead = (mine: ChartAlert, theirs: ChartAlert): boolean =>
  mine.triggerCount > theirs.triggerCount ||
  (mine.lastTriggeredAt ?? -1) > (theirs.lastTriggeredAt ?? -1);

/**
 * Last write wins per alert, on the browser's `updatedAt`, which the account stores as
 * `client_updated_at`. On a tie the account's definition is kept with the later trigger
 * state of the two (see `withLaterTriggerState`).
 *
 * A pending delete removes the alert unless the account holds an edit made after it. An
 * account tombstone removes the local copy unless the local copy was edited after it.
 */
export const mergeChartAlerts = ({
  local,
  remote,
  pendingDeletes,
}: {
  local: readonly ChartAlert[];
  remote: readonly RemoteChartAlert[];
  pendingDeletes: Readonly<Record<string, number>>;
}): ChartAlertMergeResult => {
  const localById = new Map(local.map((alert) => [alert.id, alert]));
  const remoteById = new Map(remote.map((entry) => [entry.clientId, entry]));
  const merged = new Map<string, ChartAlert>();
  const serverIds = new Map<string, string>();
  const toPush: ChartAlert[] = [];
  const toTombstone: string[] = [];
  const settledDeletes: string[] = [];
  const overruledDeletes: string[] = [];
  const toRaise: ChartAlert[] = [];

  for (const entry of remote) serverIds.set(entry.clientId, entry.serverId);

  for (const [clientId, deletedAt] of Object.entries(pendingDeletes)) {
    const entry = remoteById.get(clientId);
    if (entry?.alert && entry.updatedAt > deletedAt) {
      overruledDeletes.push(clientId);
      continue;
    }
    if (entry?.alert) toTombstone.push(clientId);
    else settledDeletes.push(clientId);
  }
  const deleting = new Set([...toTombstone, ...settledDeletes]);

  const ids = new Set([...localById.keys(), ...remoteById.keys()]);
  for (const id of ids) {
    if (deleting.has(id)) continue;
    const mine = localById.get(id);
    const theirs = remoteById.get(id);

    if (!theirs) {
      if (mine) {
        merged.set(id, mine);
        toPush.push(mine);
      }
      continue;
    }
    if (!theirs.alert) {
      if (mine && theirs.deletedAt !== null && mine.updatedAt > theirs.deletedAt) {
        merged.set(id, mine);
        toPush.push(mine);
      }
      continue;
    }
    if (!mine || theirs.updatedAt > mine.updatedAt) {
      merged.set(id, theirs.alert);
      continue;
    }
    if (theirs.updatedAt === mine.updatedAt) {
      const later = withLaterTriggerState(theirs.alert, mine);
      merged.set(id, later);
      if (isTriggerStateAhead(later, theirs.alert)) toRaise.push(later);
      continue;
    }
    merged.set(id, mine);
    toPush.push(mine);
  }

  const alerts = [...merged.values()]
    .sort((first, second) => second.createdAt - first.createdAt)
    .slice(0, CHART_ALERT_MAX_ALERTS);
  const kept = new Set(alerts.map((alert) => alert.id));
  return {
    alerts,
    serverIds,
    toPush: toPush.filter((alert) => kept.has(alert.id)),
    toTombstone,
    settledDeletes,
    overruledDeletes,
    toRaise: toRaise.filter((alert) => kept.has(alert.id)),
  };
};

/**
 * The account's events are the log. Entries the browser recorded without a claim (the account
 * was unreachable) keep their local `log:` ids and stay until they age out.
 */
export const mergeChartAlertLogs = (
  local: readonly ChartAlertLogEntry[],
  remote: readonly ChartAlertLogEntry[],
): ChartAlertLogEntry[] => {
  const merged = new Map<string, ChartAlertLogEntry>();
  for (const entry of remote) merged.set(entry.id, entry);
  for (const entry of local) {
    if (entry.id.startsWith('log:') && !merged.has(entry.id)) merged.set(entry.id, entry);
  }
  return [...merged.values()]
    .sort((first, second) => second.triggeredAt - first.triggeredAt)
    .slice(0, CHART_ALERT_MAX_LOG_ENTRIES);
};

/**
 * How far from now a trigger recorded elsewhere may be for a pull to announce it. Older ones only
 * join the Log, so a browser opened hours later does not replay them.
 */
export const CHART_ALERT_PULLED_TRIGGER_MAX_AGE_MS = 120_000;

/** What announcing a trigger reads: the alert's settings and its trigger state before it. */
export type ChartAlertBeforeTrigger = Pick<
  ChartAlert,
  'id' | 'notifications' | 'triggerCount' | 'lastTriggeredAt'
>;

export interface PulledTrigger {
  readonly alertBeforeTrigger: ChartAlertBeforeTrigger;
  readonly log: ChartAlertLogEntry;
}

/**
 * Triggers recorded elsewhere (by the alerts service or another device) that a merge adds to this
 * browser's log, for alerts this browser holds, oldest first. A trigger this browser claimed is
 * in its log under the event id already, so it is never returned. Called under the storage lock
 * with the log as it stood before the merge, so of all tabs only the one whose merge adds an
 * event announces it.
 */
export const findPulledTriggers = ({
  previousLogs,
  mergedLogs,
  alerts,
  now,
}: {
  previousLogs: readonly ChartAlertLogEntry[];
  mergedLogs: readonly ChartAlertLogEntry[];
  alerts: readonly ChartAlert[];
  now: number;
}): PulledTrigger[] => {
  const known = new Set(previousLogs.map((entry) => entry.id));
  const alertsById = new Map(alerts.map((alert) => [alert.id, alert]));
  const entriesLeft = new Map<string, number>();
  for (const entry of mergedLogs) {
    entriesLeft.set(entry.alertId, (entriesLeft.get(entry.alertId) ?? 0) + 1);
  }
  const previousTriggerAt = new Map<string, number>();
  const pulled: PulledTrigger[] = [];
  // Oldest first: the entries of the same alert still left are the newer ones.
  for (const log of [...mergedLogs].reverse()) {
    const newer = (entriesLeft.get(log.alertId) ?? 1) - 1;
    entriesLeft.set(log.alertId, newer);
    const earlierAt = previousTriggerAt.get(log.alertId);
    previousTriggerAt.set(log.alertId, log.triggeredAt);
    const alert = alertsById.get(log.alertId);
    if (
      !alert ||
      known.has(log.id) ||
      Math.abs(now - log.triggeredAt) > CHART_ALERT_PULLED_TRIGGER_MAX_AGE_MS
    ) {
      continue;
    }
    pulled.push({
      alertBeforeTrigger: {
        id: alert.id,
        notifications: alert.notifications,
        // The account's count includes this trigger and every newer one.
        triggerCount: Math.max(0, alert.triggerCount - newer - 1),
        ...(earlierAt === undefined ? {} : { lastTriggeredAt: earlierAt }),
      },
      log,
    });
  }
  return pulled;
};

export const getChartAlertSyncStateKey = (userId: string): string =>
  `${CHART_ALERT_SYNC_STATE_KEY}:user:${encodeURIComponent(userId)}`;

export const readChartAlertSyncState = (userId: string): ChartAlertSyncState => {
  try {
    const parsed: unknown = JSON.parse(
      window.localStorage.getItem(getChartAlertSyncStateKey(userId)) ?? 'null',
    );
    if (!isRecord(parsed) || !isRecord(parsed.pendingDeletes)) return { pendingDeletes: {} };
    const pendingDeletes: Record<string, number> = {};
    for (const [clientId, deletedAt] of Object.entries(parsed.pendingDeletes)) {
      if (typeof deletedAt === 'number' && Number.isFinite(deletedAt)) {
        pendingDeletes[clientId] = deletedAt;
      }
    }
    return { pendingDeletes };
  } catch {
    return { pendingDeletes: {} };
  }
};

export const writeChartAlertSyncState = (userId: string, state: ChartAlertSyncState): void => {
  try {
    window.localStorage.setItem(getChartAlertSyncStateKey(userId), JSON.stringify(state));
  } catch {
    // A delete that is not recorded here is retried by the next local delete or lost; the
    // alert itself is already gone from this browser.
  }
};

export const getBrowserTimeZone = (): string => {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  } catch {
    return 'UTC';
  }
};

const timeout = (): AbortSignal => AbortSignal.timeout(CHART_ALERT_SYNC_TIMEOUT_MS);

export interface ChartAlertAccountSnapshot {
  readonly alerts: RemoteChartAlert[];
  readonly logs: ChartAlertLogEntry[];
}

/** Reads every alert row (tombstones included) and the newest log entries. Throws on failure. */
export const pullChartAlerts = async (
  client: SupabaseClient,
  userId: string,
): Promise<ChartAlertAccountSnapshot> => {
  const [alertsResult, eventsResult] = await Promise.all([
    client
      .from('chart_alerts')
      .select(ALERT_COLUMNS)
      .eq('user_id', userId)
      .abortSignal(timeout()),
    client
      .from('chart_alert_events')
      .select(EVENT_COLUMNS)
      .eq('user_id', userId)
      .order('triggered_at', { ascending: false })
      .limit(CHART_ALERT_MAX_LOG_ENTRIES)
      .abortSignal(timeout()),
  ]);
  if (alertsResult.error) throw alertsResult.error;
  if (eventsResult.error) throw eventsResult.error;
  const alertRows = Array.isArray(alertsResult.data) ? (alertsResult.data as unknown[]) : [];
  const eventRows = Array.isArray(eventsResult.data) ? (eventsResult.data as unknown[]) : [];
  return {
    alerts: alertRows.flatMap((row) => {
      const alert = isRecord(row) ? fromChartAlertRow(row as unknown as ChartAlertRow) : null;
      return alert ? [alert] : [];
    }),
    logs: eventRows.flatMap((row) => {
      const entry = isRecord(row) ? fromChartAlertEventRow(row as unknown as ChartAlertEventRow) : null;
      return entry ? [entry] : [];
    }),
  };
};

/**
 * The id of the account's newest log event, or null when it has none: a cheap check between full
 * pulls for a trigger recorded elsewhere. Throws when the account cannot be reached.
 */
export const fetchNewestChartAlertEventId = async (
  client: SupabaseClient,
  userId: string,
): Promise<string | null> => {
  const { data, error } = await client
    .from('chart_alert_events')
    .select('id')
    .eq('user_id', userId)
    .order('triggered_at', { ascending: false })
    .limit(1)
    .abortSignal(timeout());
  if (error) throw error;
  const row: unknown = Array.isArray(data) ? data[0] : null;
  return isRecord(row) && typeof row.id === 'string' ? row.id : null;
};

/**
 * Saves one alert and returns the account's copy, or null when the account refused it (a
 * newer copy exists, or the 100-alert limit). One row per request, so a refusal cannot sink
 * the others. Throws when the account cannot be reached.
 */
export const pushChartAlert = async (
  client: SupabaseClient,
  userId: string,
  alert: ChartAlert,
): Promise<RemoteChartAlert | null> => {
  const { data, error } = await client
    .from('chart_alerts')
    .upsert(toChartAlertRow(alert, userId, getBrowserTimeZone()), {
      onConflict: 'user_id,client_id',
    })
    .select(ALERT_COLUMNS)
    .abortSignal(timeout());
  if (error) {
    if (error.code === 'PT409') return null;
    throw error;
  }
  const row = Array.isArray(data) ? data[0] : null;
  return isRecord(row) ? fromChartAlertRow(row as unknown as ChartAlertRow) : null;
};

/** Tombstones one alert. Throws when the account cannot be reached. */
export const tombstoneChartAlert = async (
  client: SupabaseClient,
  userId: string,
  clientId: string,
  deletedAt: number,
): Promise<void> => {
  const { error } = await client
    .from('chart_alerts')
    .update({ deleted_at: toIso(deletedAt), client_updated_at: toIso(deletedAt) })
    .eq('user_id', userId)
    .eq('client_id', clientId)
    .abortSignal(timeout());
  if (error && error.code !== 'PT409') throw error;
};

/**
 * Raises the account's trigger state of one alert version to this browser's. The account takes
 * it only upward, only for the owner, and only while `updatedAt` still names its stored version
 * (migration 059). Throws when the account cannot be reached.
 */
export const raiseChartAlertTriggerState = async (
  client: SupabaseClient,
  serverId: string,
  alert: Pick<ChartAlert, 'updatedAt' | 'triggerCount' | 'lastTriggeredAt'>,
): Promise<void> => {
  const { error } = await client
    .rpc('raise_chart_alert_trigger_state', {
      p_alert_id: serverId,
      p_client_updated_at: toIso(alert.updatedAt),
      p_trigger_count: alert.triggerCount,
      p_last_triggered_at:
        alert.lastTriggeredAt === undefined ? null : toIso(alert.lastTriggeredAt),
    })
    .abortSignal(timeout());
  if (error) throw error;
};

export const clearChartAlertEvents = async (
  client: SupabaseClient,
  userId: string,
): Promise<void> => {
  const { error } = await client
    .from('chart_alert_events')
    .delete()
    .eq('user_id', userId)
    .abortSignal(timeout());
  if (error) throw error;
};

/**
 * Records one trigger in the account. Returns the event id when this caller won, null when
 * the account says the alert may not trigger now (another tab or the alerts service already
 * recorded it, or the throttle holds). Throws when the account cannot be reached.
 */
export const claimChartAlertTrigger = async (
  client: SupabaseClient,
  serverId: string,
  log: Pick<ChartAlertLogEntry, 'alertName' | 'conditionSummary' | 'message'>,
): Promise<string | null> => {
  const { data, error } = await client
    .rpc('claim_chart_alert_trigger', {
      p_alert_id: serverId,
      p_alert_name: log.alertName,
      p_condition_summary: log.conditionSummary,
      p_message: log.message,
    })
    .abortSignal(timeout());
  if (error) throw error;
  return typeof data === 'string' && data.length > 0 ? data : null;
};
