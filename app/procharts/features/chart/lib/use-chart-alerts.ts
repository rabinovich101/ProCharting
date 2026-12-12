'use client';

import type { SupabaseClient } from '@supabase/supabase-js';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import {
  claimChartAlertTrigger,
  clearChartAlertEvents,
  fetchNewestChartAlertEventId,
  findPulledTriggers,
  mergeChartAlertLogs,
  mergeChartAlerts,
  isTriggerStateAhead,
  pullChartAlerts,
  pushChartAlert,
  raiseChartAlertTriggerState,
  readChartAlertSyncState,
  tombstoneChartAlert,
  writeChartAlertSyncState,
  type ChartAlertAccountSnapshot,
  type ChartAlertBeforeTrigger,
} from './chart-alert-sync.ts';
import type { BarTime } from './bar-index.ts';
import { isEvaluatedByAlertsService } from './chart-alert-email.ts';
import { getChartAlertLineValueAtBar, getChartAlertLineValueKey } from './chart-alert-lines.ts';

import {
  CHART_ALERT_EVERY_TIME_THROTTLE_MS,
  CHART_ALERT_MAX_ALERTS,
  CHART_ALERT_MAX_LOG_ENTRIES,
  CHART_ALERT_STORAGE_VERSION,
  compactChartAlertsStorage,
  createEmptyChartAlertsStorage,
  evaluateChartAlert,
  formatChartAlertConditions,
  formatChartAlertName,
  isChartAlertExpired,
  parseChartAlertsStorage,
  resolveChartAlertPlaceholders,
  serializeChartAlertsStorage,
  shouldTriggerChartAlert,
  type ChartAlert,
  type ChartAlertDraft,
  type ChartAlertEvaluationFrame,
  type ChartAlertLogEntry,
  type ChartAlertPlaceholderContext,
  type ChartAlertSource,
  type ChartAlertSourceValues,
} from './chart-alerts.ts';

export const CHART_ALERTS_STORAGE_KEY = `procharting.chart-alerts:v${CHART_ALERT_STORAGE_VERSION}`;

const ALERT_TOAST_DURATION_MS = 6_000;
const ACCOUNT_SYNC_INTERVAL_MS = 60_000;
/**
 * How often a tab holding alerts the alerts service watches asks the account for its newest
 * event between full syncs, so a trigger the service records is announced within seconds.
 */
const ACCOUNT_EVENT_CHECK_INTERVAL_MS = 15_000;
const MAX_PENDING_ALERT_TOASTS = CHART_ALERT_MAX_ALERTS;
const MAX_ALERT_NAME_LENGTH = 240;
const MAX_ALERT_MESSAGE_LENGTH = 10_000;
const STORAGE_TRANSACTION_LEASE_DURATION_MS = 5_000;
const STORAGE_TRANSACTION_LEASE_CONFIRM_MS = 50;
const STORAGE_TRANSACTION_RETRY_MS = 50;
const STORAGE_TRANSACTION_TIMEOUT_MS = 10_000;
const CHART_ALERT_STORAGE_ERROR =
  'Chart alert changes could not be saved in this browser. Check site storage access and try again.';
const NO_ALERT_IDS: ReadonlySet<string> = new Set();

type AlertCandleSnapshot = NonNullable<ChartAlertPlaceholderContext['candle']>;
type BrowserNotificationPermission = NotificationPermission | 'unsupported';
type AudioContextConstructor = new (contextOptions?: AudioContextOptions) => AudioContext;
type ChartAlertStorageCommitGuard = () => void;
type ChartAlertStorageTransactionTask<Result> = (
  assertCanCommit: ChartAlertStorageCommitGuard,
) => Promise<Result>;
/**
 * Account sync: `off` without a Supabase client; `pending` until the first pull settles, when
 * evaluation waits so a stale local copy cannot fire an alert the account already fired;
 * `ready` after a pull succeeds; `offline` while the account cannot be reached, when alerts
 * run from this browser's copy alone, as they did before account sync.
 */
type ChartAlertSyncPhase = 'off' | 'pending' | 'ready' | 'offline';
type ChartAlertLockManager = {
  request: <Result>(
    name: string,
    options: { readonly mode: 'exclusive' },
    callback: (lock: object) => Promise<Result>,
  ) => Promise<Result>;
};

interface ChartAlertStorageLease {
  readonly ownerId: string;
  readonly expiresAt: number;
}

/**
 * Values already calculated by a mounted chart pane. The hook deliberately consumes these
 * snapshots instead of opening another socket or recomputing indicator output.
 */
export interface ChartAlertRuntimeSnapshot {
  readonly symbol: string;
  readonly interval: string;
  readonly current: ChartAlertEvaluationFrame['current'];
  readonly previous: ChartAlertEvaluationFrame['previous'];
  readonly ticker?: string;
  readonly exchange?: string;
  readonly currency?: string;
  readonly time?: number | string | Date;
  readonly candle?: AlertCandleSnapshot;
  readonly sources?: readonly ChartAlertSource[];
  /** The pane's bars and interval, for the price of a drawn line an alert compares with. */
  readonly bars?: readonly BarTime[];
  readonly intervalMs?: number;
}

export type ChartAlertMarketSnapshot = ChartAlertRuntimeSnapshot;

export interface ChartAlertToast {
  readonly id: string;
  readonly alertId: string;
  readonly title: string;
  readonly message: string;
  readonly triggeredAt: number;
}

export type ChartAlertUpdate =
  | Partial<ChartAlertDraft>
  | ((current: ChartAlert) => Partial<ChartAlertDraft>);

export interface ChartAlertsRuntime {
  readonly alerts: readonly ChartAlert[];
  readonly logs: readonly ChartAlertLogEntry[];
  readonly toast: ChartAlertToast | null;
  readonly hydrated: boolean;
  /**
   * Live alerts something evaluates now: a chart pane in this tab that has their source, or the
   * alerts service, which reads the account's copy of every unpaused alert it can evaluate.
   */
  readonly monitoredAlertIds: ReadonlySet<string>;
  readonly persistenceError: string | null;
  readonly browserNotificationPermission: BrowserNotificationPermission;
  readonly createAlert: (draft: ChartAlertDraft) => Promise<ChartAlert>;
  readonly updateAlert: (alertId: string, update: ChartAlertUpdate) => Promise<ChartAlert | null>;
  readonly deleteAlert: (alertId: string) => Promise<boolean>;
  readonly pauseAlert: (alertId: string) => Promise<boolean>;
  readonly resumeAlert: (alertId: string) => Promise<boolean>;
  readonly clearLogs: () => Promise<void>;
  readonly dismissToast: (toastId?: string) => void;
  readonly requestBrowserNotificationPermission: () => Promise<BrowserNotificationPermission>;
  readonly enableSound: () => Promise<boolean>;
}

interface TriggeredAlert {
  readonly alertBeforeTrigger: ChartAlert;
  readonly snapshot: ChartAlertRuntimeSnapshot;
  readonly log: ChartAlertLogEntry;
}

const getSnapshotKey = (symbol: string, interval: string) => `${symbol}\u0000${interval}`;

export const getChartAlertsStorageKey = (userId: string): string =>
  `${CHART_ALERTS_STORAGE_KEY}:user:${encodeURIComponent(userId)}`;

const getChartAlertsStorageTransactionLockName = (userId: string): string =>
  `${CHART_ALERTS_STORAGE_KEY}:transaction:${encodeURIComponent(userId)}`;

const getChartAlertsStorageTransactionLeaseKey = (userId: string): string =>
  `${getChartAlertsStorageTransactionLockName(userId)}:lease`;

const parseChartAlertStorageLease = (value: string | null): ChartAlertStorageLease | null => {
  if (!value) return null;
  try {
    const parsed: unknown = JSON.parse(value);
    if (
      typeof parsed !== 'object' ||
      parsed === null ||
      typeof (parsed as { ownerId?: unknown }).ownerId !== 'string' ||
      typeof (parsed as { expiresAt?: unknown }).expiresAt !== 'number' ||
      !Number.isFinite((parsed as { expiresAt: number }).expiresAt)
    ) {
      return null;
    }
    return parsed as ChartAlertStorageLease;
  } catch {
    return null;
  }
};

const waitForStorageTransaction = (durationMs: number): Promise<void> =>
  new Promise((resolve) => window.setTimeout(resolve, durationMs));

const runWithLocalStorageTransactionLease = async <Result>(
  userId: string,
  task: ChartAlertStorageTransactionTask<Result>,
): Promise<Result> => {
  const leaseKey = getChartAlertsStorageTransactionLeaseKey(userId);
  const ownerId = createRuntimeId('transaction');
  const deadline = Date.now() + STORAGE_TRANSACTION_TIMEOUT_MS;

  while (Date.now() < deadline) {
    const now = Date.now();
    let confirmed: ChartAlertStorageLease | null = null;
    try {
      const current = parseChartAlertStorageLease(window.localStorage.getItem(leaseKey));
      if (!current || current.expiresAt <= now) {
        window.localStorage.setItem(
          leaseKey,
          JSON.stringify({
            ownerId,
            expiresAt: now + STORAGE_TRANSACTION_LEASE_DURATION_MS,
          } satisfies ChartAlertStorageLease),
        );
        await waitForStorageTransaction(STORAGE_TRANSACTION_LEASE_CONFIRM_MS);
        confirmed = parseChartAlertStorageLease(window.localStorage.getItem(leaseKey));
      }
    } catch {
      throw new Error(CHART_ALERT_STORAGE_ERROR);
    }

    if (confirmed?.ownerId === ownerId && confirmed.expiresAt > Date.now()) {
      const assertCanCommit = () => {
        let owned: ChartAlertStorageLease | null;
        try {
          owned = parseChartAlertStorageLease(window.localStorage.getItem(leaseKey));
        } catch {
          throw new Error(CHART_ALERT_STORAGE_ERROR);
        }
        if (owned?.ownerId !== ownerId || owned.expiresAt <= Date.now()) {
          throw new Error(CHART_ALERT_STORAGE_ERROR);
        }
      };

      try {
        return await task(assertCanCommit);
      } finally {
        try {
          const owned = parseChartAlertStorageLease(window.localStorage.getItem(leaseKey));
          if (owned?.ownerId === ownerId) window.localStorage.removeItem(leaseKey);
        } catch {
          // The short lease expires even if storage becomes unavailable during cleanup.
        }
      }
    }
    await waitForStorageTransaction(STORAGE_TRANSACTION_RETRY_MS);
  }

  throw new Error(CHART_ALERT_STORAGE_ERROR);
};

const runChartAlertStorageTransaction = async <Result>(
  userId: string,
  task: ChartAlertStorageTransactionTask<Result>,
): Promise<Result> => {
  const lockManager = (window.navigator as Navigator & { locks?: ChartAlertLockManager }).locks;
  if (lockManager) {
    return lockManager.request(
      getChartAlertsStorageTransactionLockName(userId),
      { mode: 'exclusive' },
      async () => task(() => undefined),
    );
  }
  return runWithLocalStorageTransactionLease(userId, task);
};

export const isChartAlertsHydratedForUser = (
  requestedUserId: string | null,
  hydratedUserId: string | null,
  hydrated: boolean,
): boolean => hydrated && requestedUserId !== null && hydratedUserId === requestedUserId;

const hasFiniteSourceValue = (values: ChartAlertSourceValues, sourceId: string): boolean => {
  if (!Object.prototype.hasOwnProperty.call(values, sourceId)) return false;
  const value = values[sourceId];
  return typeof value === 'number' && Number.isFinite(value);
};

export const areChartAlertSourcesCompatible = (
  persisted: ChartAlertSource,
  runtime: ChartAlertSource,
): boolean =>
  persisted.kind === runtime.kind &&
  persisted.label === runtime.label &&
  persisted.lineIndex === runtime.lineIndex;

const mergeSnapshotSources = (
  current: readonly ChartAlertSource[] | undefined,
  incoming: readonly ChartAlertSource[] | undefined,
): readonly ChartAlertSource[] | undefined => {
  if (!current && !incoming) return undefined;
  const sources = new Map<string, ChartAlertSource>();
  for (const source of current ?? []) sources.set(source.id, source);
  for (const source of incoming ?? []) sources.set(source.id, source);
  return Array.from(sources.values());
};

export const mergeChartAlertRuntimeSnapshots = (
  snapshots: readonly ChartAlertRuntimeSnapshot[],
): ReadonlyMap<string, ChartAlertRuntimeSnapshot> => {
  const merged = new Map<string, ChartAlertRuntimeSnapshot>();
  for (const snapshot of snapshots) {
    const key = getSnapshotKey(snapshot.symbol, snapshot.interval);
    const current = merged.get(key);
    if (!current) {
      merged.set(key, {
        ...snapshot,
        current: { ...snapshot.current },
        previous: { ...snapshot.previous },
        ...(snapshot.sources ? { sources: [...snapshot.sources] } : {}),
      });
      continue;
    }

    const ticker = snapshot.ticker ?? current.ticker;
    const exchange = snapshot.exchange ?? current.exchange;
    const currency = snapshot.currency ?? current.currency;
    const time = snapshot.time ?? current.time;
    const candle = snapshot.candle ?? current.candle;
    const bars = snapshot.bars ?? current.bars;
    const intervalMs = snapshot.intervalMs ?? current.intervalMs;
    const sources = mergeSnapshotSources(current.sources, snapshot.sources);
    merged.set(key, {
      symbol: snapshot.symbol,
      interval: snapshot.interval,
      current: { ...current.current, ...snapshot.current },
      previous: { ...current.previous, ...snapshot.previous },
      ...(ticker === undefined ? {} : { ticker }),
      ...(exchange === undefined ? {} : { exchange }),
      ...(currency === undefined ? {} : { currency }),
      ...(time === undefined ? {} : { time }),
      ...(candle === undefined ? {} : { candle }),
      ...(sources === undefined ? {} : { sources }),
      ...(bars === undefined ? {} : { bars }),
      ...(intervalMs === undefined ? {} : { intervalMs }),
    });
  }
  return merged;
};

const resolveRuntimeSourceId = (
  persisted: ChartAlertSource,
  snapshot: ChartAlertRuntimeSnapshot,
): string | null => {
  const runtimeSources = snapshot.sources ?? [];
  const exact = runtimeSources.find((source) => source.id === persisted.id);
  if (
    hasFiniteSourceValue(snapshot.current, persisted.id) &&
    (persisted.kind !== 'indicator' || (exact && areChartAlertSourcesCompatible(persisted, exact)))
  ) {
    return persisted.id;
  }

  const compatible = runtimeSources.find(
    (source) =>
      areChartAlertSourcesCompatible(persisted, source) &&
      hasFiniteSourceValue(snapshot.current, source.id),
  );
  return compatible?.id ?? null;
};

/** Maps mutable runtime indicator IDs back to the IDs persisted in an alert definition. */
export const resolveChartAlertRuntimeSnapshot = (
  alert: Pick<ChartAlert, 'conditions'>,
  snapshot: ChartAlertRuntimeSnapshot,
): ChartAlertRuntimeSnapshot | null => {
  const persistedSources = new Map<string, ChartAlertSource>();
  for (const condition of alert.conditions)
    persistedSources.set(condition.source.id, condition.source);

  const requiredSourceIds = new Set<string>();
  for (const condition of alert.conditions) {
    requiredSourceIds.add(condition.source.id);
    if (condition.kind === 'comparison' && condition.comparator.kind === 'source') {
      requiredSourceIds.add(condition.comparator.sourceId);
    }
    if (condition.kind === 'channel') {
      if (condition.lower.kind === 'source') requiredSourceIds.add(condition.lower.sourceId);
      if (condition.upper.kind === 'source') requiredSourceIds.add(condition.upper.sourceId);
    }
  }

  const runtimeIdByPersistedId = new Map<string, string>();
  for (const sourceId of requiredSourceIds) {
    const persisted = persistedSources.get(sourceId);
    const runtimeId = persisted
      ? resolveRuntimeSourceId(persisted, snapshot)
      : hasFiniteSourceValue(snapshot.current, sourceId)
        ? sourceId
        : null;
    if (!runtimeId) return null;
    runtimeIdByPersistedId.set(sourceId, runtimeId);
  }

  const current = { ...snapshot.current };
  const previous = { ...snapshot.previous };
  const sources = new Map<string, ChartAlertSource>();
  for (const [persistedId, runtimeId] of runtimeIdByPersistedId) {
    current[persistedId] = snapshot.current[runtimeId];
    if (hasFiniteSourceValue(snapshot.previous, runtimeId)) {
      previous[persistedId] = snapshot.previous[runtimeId];
    }
    const runtimeSource = snapshot.sources?.find((source) => source.id === runtimeId);
    const persistedSource = persistedSources.get(persistedId);
    if (runtimeSource || persistedSource) {
      sources.set(persistedId, {
        ...(runtimeSource ?? persistedSource!),
        id: persistedId,
      });
    }
  }

  // A drawn line's price on the newest bar and the one before, from the points the alert stores,
  // exactly as services/alerts computes it. Where the line does not reach, it has no price.
  const { bars, intervalMs } = snapshot;
  if (bars && bars.length > 0 && intervalMs !== undefined) {
    const lastIndex = bars.length - 1;
    for (const condition of alert.conditions) {
      const comparators =
        condition.kind === 'comparison'
          ? [condition.comparator]
          : condition.kind === 'channel'
            ? [condition.lower, condition.upper]
            : [];
      for (const comparator of comparators) {
        if (comparator.kind !== 'drawing') continue;
        const key = getChartAlertLineValueKey(comparator.drawingId, comparator.rail);
        current[key] = getChartAlertLineValueAtBar(comparator.line, bars, intervalMs, lastIndex);
        previous[key] = getChartAlertLineValueAtBar(comparator.line, bars, intervalMs, lastIndex - 1);
      }
    }
  }

  return {
    ...snapshot,
    current,
    previous,
    ...(sources.size > 0 ? { sources: Array.from(sources.values()) } : {}),
  };
};

export const createLiveChartAlertEvaluationFrame = (
  current: ChartAlertSourceValues,
  lastObservedCurrent?: ChartAlertSourceValues,
): ChartAlertEvaluationFrame => ({
  current,
  previous: lastObservedCurrent ?? current,
});

const createRuntimeId = (prefix: 'alert' | 'log' | 'transaction'): string => {
  const browserCrypto = globalThis.crypto;
  if (typeof browserCrypto?.randomUUID === 'function') {
    return `${prefix}:${browserCrypto.randomUUID()}`;
  }

  const randomPart = Math.random().toString(36).slice(2);
  return `${prefix}:${Date.now().toString(36)}-${randomPart}`;
};

const getBrowserNotificationPermission = (): BrowserNotificationPermission =>
  typeof window !== 'undefined' && 'Notification' in window
    ? window.Notification.permission
    : 'unsupported';

const getAudioContextConstructor = (): AudioContextConstructor | null => {
  if (typeof window === 'undefined') return null;
  const windowWithWebkit = window as typeof window & {
    webkitAudioContext?: AudioContextConstructor;
  };
  return window.AudioContext ?? windowWithWebkit.webkitAudioContext ?? null;
};

const isHttpsUrl = (value: string): boolean => {
  try {
    return new URL(value).protocol === 'https:';
  } catch {
    return false;
  }
};

const validateAlert = (candidate: ChartAlert): ChartAlert => {
  const parsed = parseChartAlertsStorage(
    serializeChartAlertsStorage({
      version: CHART_ALERT_STORAGE_VERSION,
      alerts: [candidate],
      logs: [],
    }),
  );
  const alert = parsed?.alerts[0];
  if (!alert) throw new TypeError('Cannot save an invalid chart alert.');
  return alert;
};

const haveEvaluationSettingsChanged = (current: ChartAlert, candidate: ChartAlert): boolean =>
  current.symbol !== candidate.symbol ||
  current.interval !== candidate.interval ||
  current.trigger !== candidate.trigger ||
  current.expiration !== candidate.expiration ||
  current.expiresAt !== candidate.expiresAt ||
  JSON.stringify(current.conditions) !== JSON.stringify(candidate.conditions) ||
  JSON.stringify(current.schedule) !== JSON.stringify(candidate.schedule);

const collectConditionSources = (alert: ChartAlert): ChartAlertSource[] => {
  const sources = new Map<string, ChartAlertSource>();
  for (const condition of alert.conditions) sources.set(condition.source.id, condition.source);
  return Array.from(sources.values());
};

const createTriggeredAlert = (
  alertBeforeTrigger: ChartAlert,
  snapshot: ChartAlertRuntimeSnapshot,
  triggeredAt: number,
): TriggeredAlert => {
  const sources = snapshot.sources ?? collectConditionSources(alertBeforeTrigger);
  const alertName = formatChartAlertName(alertBeforeTrigger, sources).slice(
    0,
    MAX_ALERT_NAME_LENGTH,
  );
  const conditionSummary = formatChartAlertConditions(alertBeforeTrigger.conditions, sources);
  const message = resolveChartAlertPlaceholders(alertBeforeTrigger.message, {
    ticker: snapshot.ticker ?? alertBeforeTrigger.symbol,
    exchange: snapshot.exchange ?? alertBeforeTrigger.exchange,
    interval: snapshot.interval,
    currency: snapshot.currency ?? alertBeforeTrigger.currency,
    time: snapshot.time ?? snapshot.candle?.time ?? triggeredAt,
    candle: snapshot.candle,
  }).slice(0, MAX_ALERT_MESSAGE_LENGTH);

  return {
    alertBeforeTrigger,
    snapshot,
    log: {
      version: CHART_ALERT_STORAGE_VERSION,
      id: createRuntimeId('log'),
      alertId: alertBeforeTrigger.id,
      alertName,
      symbol: alertBeforeTrigger.symbol,
      triggeredAt,
      conditionSummary,
      message,
    },
  };
};

export const useChartAlerts = (
  userId: string | null,
  snapshots: readonly ChartAlertRuntimeSnapshot[],
  client: SupabaseClient | null = null,
): ChartAlertsRuntime => {
  const emptyStorage = useMemo(createEmptyChartAlertsStorage, []);
  const snapshotsByKey = useMemo(() => mergeChartAlertRuntimeSnapshots(snapshots), [snapshots]);
  const [alerts, setAlerts] = useState<readonly ChartAlert[]>(emptyStorage.alerts);
  const [logs, setLogs] = useState<readonly ChartAlertLogEntry[]>(emptyStorage.logs);
  const [toast, setToast] = useState<ChartAlertToast | null>(null);
  const [hydrated, setHydrated] = useState(false);
  const [hydratedUserId, setHydratedUserId] = useState<string | null>(null);
  const [persistenceError, setPersistenceError] = useState<string | null>(null);
  /**
   * Alerts whose account copy the alerts service evaluates, as of the last pull or save. State,
   * not a ref: a chart with no ticks (a stock on a weekend) re-renders nothing else.
   */
  const [serviceEvaluatedAlertIds, setServiceEvaluatedAlertIds] =
    useState<ReadonlySet<string>>(NO_ALERT_IDS);
  const [browserNotificationPermission, setBrowserNotificationPermission] =
    useState<BrowserNotificationPermission>('unsupported');

  const alertsRef = useRef<readonly ChartAlert[]>(emptyStorage.alerts);
  const logsRef = useRef<readonly ChartAlertLogEntry[]>(emptyStorage.logs);
  const hydratedRef = useRef(false);
  const activeUserIdRef = useRef<string | null>(null);
  const mountedRef = useRef(false);
  const audioContextRef = useRef<AudioContext | null>(null);
  const webhookControllersRef = useRef(new Set<AbortController>());
  const priorValuesRef = useRef(new Map<string, ChartAlertSourceValues>());
  const activeToastRef = useRef<ChartAlertToast | null>(null);
  const pendingToastsRef = useRef<ChartAlertToast[]>([]);
  const runtimeGenerationRef = useRef(0);
  const lastStorageValueRef = useRef<string | null>(null);
  const snapshotsByKeyRef = useRef(snapshotsByKey);
  const evaluationTaskRef = useRef<(() => Promise<void>) | null>(null);
  const evaluationRequestedRef = useRef(false);
  const evaluationWorkerRunningRef = useRef(false);
  const syncPhaseRef = useRef<ChartAlertSyncPhase>('off');
  /** Browser alert id to `chart_alerts.id`, for the alerts the account holds. */
  const serverIdsRef = useRef(new Map<string, string>());
  /** Alerts whose claim the account refused; skipped until the next pull adopts its state. */
  const claimLostRef = useRef(new Set<string>());
  const syncTaskRef = useRef<(() => Promise<void>) | null>(null);
  const syncRequestedRef = useRef(false);
  const syncWorkerRunningRef = useRef(false);
  const clearEventsRequestedRef = useRef(false);
  /**
   * Alerts saved here while the account is reachable, not yet saved there. They wait, so their
   * first trigger goes through a claim instead of firing from this browser alone.
   */
  const awaitingPushRef = useRef(new Set<string>());
  /** Toast, notification and sound for a trigger recorded elsewhere; set once they are defined. */
  const announceTriggerRef = useRef<
    (alertBeforeTrigger: ChartAlertBeforeTrigger, log: ChartAlertLogEntry) => void
  >(() => undefined);

  const applyStorage = useCallback((compacted: ReturnType<typeof compactChartAlertsStorage>) => {
    alertsRef.current = compacted.alerts;
    logsRef.current = compacted.logs;
    setAlerts(compacted.alerts);
    setLogs(compacted.logs);
  }, []);

  const commitStorage = useCallback(
    (
      nextAlerts: readonly ChartAlert[],
      nextLogs: readonly ChartAlertLogEntry[],
      assertCanCommit: ChartAlertStorageCommitGuard,
    ): ReturnType<typeof compactChartAlertsStorage> => {
      if (userId === null || activeUserIdRef.current !== userId || !hydratedRef.current) {
        throw new Error('Chart alerts are unavailable until an account is hydrated.');
      }
      const compacted = compactChartAlertsStorage({
        version: CHART_ALERT_STORAGE_VERSION,
        alerts: nextAlerts,
        logs: nextLogs,
      });
      const serialized = serializeChartAlertsStorage(compacted);
      try {
        assertCanCommit();
        window.localStorage.setItem(getChartAlertsStorageKey(userId), serialized);
      } catch {
        throw new Error(CHART_ALERT_STORAGE_ERROR);
      }
      lastStorageValueRef.current = serialized;
      setPersistenceError(null);
      applyStorage(compacted);
      return compacted;
    },
    [applyStorage, userId],
  );

  const isRuntimeActive = useCallback(
    (): boolean => userId !== null && hydratedRef.current && activeUserIdRef.current === userId,
    [userId],
  );

  const readLatestStorage = useCallback((): ReturnType<typeof compactChartAlertsStorage> => {
    if (!isRuntimeActive() || userId === null) {
      throw new Error('Chart alerts are unavailable until an account is hydrated.');
    }

    let serialized: string | null;
    try {
      serialized = window.localStorage.getItem(getChartAlertsStorageKey(userId));
    } catch {
      throw new Error(CHART_ALERT_STORAGE_ERROR);
    }
    if (serialized === lastStorageValueRef.current) {
      return {
        version: CHART_ALERT_STORAGE_VERSION,
        alerts: alertsRef.current,
        logs: logsRef.current,
      };
    }

    const storage = compactChartAlertsStorage(
      parseChartAlertsStorage(serialized) ?? createEmptyChartAlertsStorage(),
    );
    lastStorageValueRef.current = serialized;
    priorValuesRef.current.clear();
    applyStorage(storage);
    return storage;
  }, [applyStorage, isRuntimeActive, userId]);

  const withStorageTransaction = useCallback(
    async <Result>(task: ChartAlertStorageTransactionTask<Result>): Promise<Result> => {
      if (userId === null) {
        throw new Error('Chart alerts are unavailable until an account is hydrated.');
      }
      const transactionUserId = userId;
      const generation = runtimeGenerationRef.current;
      try {
        return await runChartAlertStorageTransaction(transactionUserId, task);
      } catch (error) {
        if (
          error instanceof Error &&
          error.message === CHART_ALERT_STORAGE_ERROR &&
          mountedRef.current &&
          activeUserIdRef.current === transactionUserId &&
          runtimeGenerationRef.current === generation
        ) {
          setPersistenceError(CHART_ALERT_STORAGE_ERROR);
        }
        throw error;
      }
    },
    [userId],
  );

  const requestEvaluation = useCallback(() => {
    evaluationRequestedRef.current = true;
    if (evaluationWorkerRunningRef.current) return;

    evaluationWorkerRunningRef.current = true;
    void (async () => {
      try {
        while (evaluationRequestedRef.current) {
          evaluationRequestedRef.current = false;
          const task = evaluationTaskRef.current;
          if (!task) continue;
          try {
            await task();
          } catch {
            // The transaction exposes relevant persistence failures through hook state.
          }
        }
      } finally {
        evaluationWorkerRunningRef.current = false;
      }
    })();
  }, []);

  const requestAccountSync = useCallback(() => {
    syncRequestedRef.current = true;
    if (syncWorkerRunningRef.current) return;

    syncWorkerRunningRef.current = true;
    void (async () => {
      try {
        while (syncRequestedRef.current) {
          syncRequestedRef.current = false;
          const task = syncTaskRef.current;
          if (!task) continue;
          try {
            await task();
          } catch {
            // A failed sync leaves this browser's copy in charge until the next attempt.
          }
        }
      } finally {
        syncWorkerRunningRef.current = false;
      }
    })();
  }, []);

  /**
   * One round trip with the account: send a pending log clear, pull every alert and the
   * newest log entries, merge them into this browser's copy under the storage lock, then send
   * pending deletes and every local alert the account lacks or holds an older copy of. The
   * first run also imports the alerts this browser saved before account sync existed.
   */
  const syncWithAccount = useCallback(async (): Promise<void> => {
    if (!client || userId === null || !isRuntimeActive()) return;
    const syncUserId = userId;
    const generation = runtimeGenerationRef.current;
    const isCurrent = () => generation === runtimeGenerationRef.current && isRuntimeActive();
    const goOffline = () => {
      if (!isCurrent()) return;
      const wasWaiting = syncPhaseRef.current === 'pending' || awaitingPushRef.current.size > 0;
      syncPhaseRef.current = 'offline';
      awaitingPushRef.current.clear();
      if (wasWaiting) requestEvaluation();
    };

    let snapshot: ChartAlertAccountSnapshot;
    try {
      if (clearEventsRequestedRef.current) {
        clearEventsRequestedRef.current = false;
        await clearChartAlertEvents(client, syncUserId);
      }
      snapshot = await pullChartAlerts(client, syncUserId);
    } catch {
      goOffline();
      return;
    }
    if (!isCurrent()) return;

    const merge = await withStorageTransaction(async (assertCanCommit) => {
      if (!isCurrent()) return null;
      const currentStorage = readLatestStorage();
      const syncState = readChartAlertSyncState(syncUserId);
      const result = mergeChartAlerts({
        local: currentStorage.alerts,
        remote: snapshot.alerts,
        pendingDeletes: syncState.pendingDeletes,
      });
      const nextLogs = mergeChartAlertLogs(currentStorage.logs, snapshot.logs);
      const unchanged =
        serializeChartAlertsStorage({
          version: CHART_ALERT_STORAGE_VERSION,
          alerts: result.alerts,
          logs: nextLogs,
        }) === lastStorageValueRef.current;
      // Rewriting an unchanged copy would reach every other tab as a storage event and reset
      // its crossing detection, once a minute.
      const stored = unchanged
        ? currentStorage
        : commitStorage(result.alerts, nextLogs, assertCanCommit);

      const finished = [...result.settledDeletes, ...result.overruledDeletes];
      if (finished.length > 0) {
        const pendingDeletes = { ...syncState.pendingDeletes };
        for (const clientId of finished) delete pendingDeletes[clientId];
        writeChartAlertSyncState(syncUserId, { pendingDeletes });
      }
      return {
        ...result,
        pulledTriggers: findPulledTriggers({
          previousLogs: currentStorage.logs,
          mergedLogs: stored.logs,
          alerts: stored.alerts,
          now: Date.now(),
        }),
      };
    });
    if (!merge || !isCurrent()) return;

    // Triggers the alerts service or another device recorded: this tab's merge added them to the
    // shared log, so no other tab of this browser announces them.
    for (const { alertBeforeTrigger, log } of merge.pulledTriggers) {
      announceTriggerRef.current(alertBeforeTrigger, log);
    }
    serverIdsRef.current = merge.serverIds;
    claimLostRef.current.clear();
    // The alerts service reads the account's copy of each alert, so that copy decides.
    const serviceEvaluatedIds = new Set(
      snapshot.alerts.flatMap((entry) =>
        entry.alert && isEvaluatedByAlertsService(entry.alert) ? [entry.clientId] : [],
      ),
    );
    const publishServiceEvaluatedIds = () => {
      const next: ReadonlySet<string> = new Set(serviceEvaluatedIds);
      setServiceEvaluatedAlertIds((current) =>
        current.size === next.size && [...next].every((alertId) => current.has(alertId))
          ? current
          : next,
      );
    };
    publishServiceEvaluatedIds();
    const merged = new Set(merge.alerts.map((alert) => alert.id));
    for (const alertId of awaitingPushRef.current) {
      if (!merged.has(alertId)) awaitingPushRef.current.delete(alertId);
    }
    const wasPending = syncPhaseRef.current !== 'ready';
    syncPhaseRef.current = 'ready';
    if (wasPending) requestEvaluation();

    try {
      // Raises come first and each save's raise right after it: the alerts service reads the
      // account's trigger state, and its second pass of a version (15 s on) could fire an alert
      // that already fired here.
      for (const alert of merge.toRaise) {
        const serverId = serverIdsRef.current.get(alert.id);
        if (!serverId) continue;
        await raiseChartAlertTriggerState(client, serverId, alert);
        if (!isCurrent()) return;
      }
      for (const clientId of merge.toTombstone) {
        const deletedAt = readChartAlertSyncState(syncUserId).pendingDeletes[clientId];
        if (deletedAt === undefined) continue;
        await tombstoneChartAlert(client, syncUserId, clientId, deletedAt);
        if (!isCurrent()) return;
        const pendingDeletes = { ...readChartAlertSyncState(syncUserId).pendingDeletes };
        delete pendingDeletes[clientId];
        writeChartAlertSyncState(syncUserId, { pendingDeletes });
        serverIdsRef.current.delete(clientId);
      }
      for (const alert of merge.toPush) {
        const saved = await pushChartAlert(client, syncUserId, alert);
        if (!isCurrent()) return;
        // A refused save (a newer copy elsewhere, or the account's alert limit) stays local
        // and is settled by the next pull.
        if (saved) {
          serverIdsRef.current.set(saved.clientId, saved.serverId);
          // A new account row starts unfired; an alert that already fired here must not be able
          // to fire again from the account.
          if (saved.alert && isTriggerStateAhead(alert, saved.alert)) {
            await raiseChartAlertTriggerState(client, saved.serverId, alert);
            if (!isCurrent()) return;
          }
          if (saved.alert && isEvaluatedByAlertsService(saved.alert)) {
            serviceEvaluatedIds.add(saved.clientId);
          } else {
            serviceEvaluatedIds.delete(saved.clientId);
          }
          publishServiceEvaluatedIds();
        }
        if (awaitingPushRef.current.delete(alert.id)) requestEvaluation();
      }
    } catch {
      goOffline();
    }
  }, [
    client,
    commitStorage,
    isRuntimeActive,
    readLatestStorage,
    requestEvaluation,
    userId,
    withStorageTransaction,
  ]);

  useEffect(() => {
    syncTaskRef.current = syncWithAccount;
  }, [syncWithAccount]);

  const resetDeliveries = useCallback(() => {
    for (const controller of webhookControllersRef.current) controller.abort();
    webhookControllersRef.current.clear();
    const audioContext = audioContextRef.current;
    audioContextRef.current = null;
    if (audioContext && audioContext.state !== 'closed') {
      void audioContext.close().catch(() => {});
    }
  }, []);

  const clearToastQueue = useCallback(() => {
    activeToastRef.current = null;
    pendingToastsRef.current = [];
    setToast(null);
  }, []);

  const enqueueToast = useCallback((nextToast: ChartAlertToast) => {
    if (!activeToastRef.current) {
      activeToastRef.current = nextToast;
      setToast(nextToast);
      return;
    }
    pendingToastsRef.current.push(nextToast);
    if (pendingToastsRef.current.length > MAX_PENDING_ALERT_TOASTS) {
      pendingToastsRef.current.shift();
    }
  }, []);

  const dismissToast = useCallback((toastId?: string) => {
    const activeToast = activeToastRef.current;
    if (!activeToast || (toastId && activeToast.id !== toastId)) return;
    const nextToast = pendingToastsRef.current.shift() ?? null;
    activeToastRef.current = nextToast;
    setToast(nextToast);
  }, []);

  const ensureAudioContext = useCallback((): AudioContext | null => {
    const existing = audioContextRef.current;
    if (existing && existing.state !== 'closed') return existing;

    const AudioContextClass = getAudioContextConstructor();
    if (!AudioContextClass) return null;
    try {
      const context = new AudioContextClass();
      audioContextRef.current = context;
      return context;
    } catch {
      return null;
    }
  }, []);

  const enableSound = useCallback(async (): Promise<boolean> => {
    if (!isRuntimeActive()) return false;
    const context = ensureAudioContext();
    if (!context) return false;
    try {
      if (context.state === 'suspended') await context.resume();
      return context.state === 'running';
    } catch {
      return false;
    }
  }, [ensureAudioContext, isRuntimeActive]);

  const playSound = useCallback(() => {
    const generation = runtimeGenerationRef.current;
    void enableSound().then((enabled) => {
      if (
        !enabled ||
        !mountedRef.current ||
        generation !== runtimeGenerationRef.current ||
        !isRuntimeActive()
      ) {
        return;
      }
      const context = audioContextRef.current;
      if (!context || context.state !== 'running') return;

      try {
        const oscillator = context.createOscillator();
        const gain = context.createGain();
        const startAt = context.currentTime;
        oscillator.type = 'sine';
        oscillator.frequency.setValueAtTime(880, startAt);
        oscillator.frequency.exponentialRampToValueAtTime(660, startAt + 0.28);
        gain.gain.setValueAtTime(0.0001, startAt);
        gain.gain.exponentialRampToValueAtTime(0.12, startAt + 0.015);
        gain.gain.exponentialRampToValueAtTime(0.0001, startAt + 0.32);
        oscillator.connect(gain);
        gain.connect(context.destination);
        oscillator.start(startAt);
        oscillator.stop(startAt + 0.34);
      } catch {
        // Audio can be revoked by the browser between resume and oscillator creation.
      }
    });
  }, [enableSound, isRuntimeActive]);

  const requestBrowserNotificationPermission =
    useCallback(async (): Promise<BrowserNotificationPermission> => {
      if (!isRuntimeActive() || typeof window === 'undefined' || !('Notification' in window)) {
        return 'unsupported';
      }

      let permission: BrowserNotificationPermission = window.Notification.permission;
      if (permission === 'default') {
        try {
          permission = await window.Notification.requestPermission();
        } catch {
          permission = window.Notification.permission;
        }
      }
      if (mountedRef.current) setBrowserNotificationPermission(permission);
      return permission;
    }, [isRuntimeActive]);

  const showBrowserNotification = useCallback((alertId: string, log: ChartAlertLogEntry) => {
    if (typeof window === 'undefined' || !('Notification' in window)) return;
    const permission = window.Notification.permission;
    if (mountedRef.current) {
      setBrowserNotificationPermission((current) =>
        current === permission ? current : permission,
      );
    }
    if (permission !== 'granted') return;

    try {
      new window.Notification(log.alertName, {
        body: log.message || log.conditionSummary,
        tag: `chart-alert:${alertId}`,
        silent: true,
      });
    } catch {
      // Permission and platform support can change after the permission read.
    }
  }, []);

  const postWebhook = useCallback((triggered: TriggeredAlert) => {
    const webhookUrl = triggered.alertBeforeTrigger.notifications.webhookUrl;
    if (!webhookUrl || !isHttpsUrl(webhookUrl)) return;

    const controller = new AbortController();
    webhookControllersRef.current.add(controller);
    void fetch(webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      keepalive: true,
      signal: controller.signal,
      body: JSON.stringify({
        version: CHART_ALERT_STORAGE_VERSION,
        event: 'chart-alert.triggered',
        alert: {
          id: triggered.alertBeforeTrigger.id,
          name: triggered.log.alertName,
          symbol: triggered.alertBeforeTrigger.symbol,
          exchange: triggered.alertBeforeTrigger.exchange,
          interval: triggered.alertBeforeTrigger.interval,
          currency: triggered.alertBeforeTrigger.currency,
        },
        trigger: {
          triggeredAt: triggered.log.triggeredAt,
          conditionSummary: triggered.log.conditionSummary,
          message: triggered.log.message,
        },
        market: {
          current: triggered.snapshot.current,
          previous: triggered.snapshot.previous,
          candle: triggered.snapshot.candle,
        },
      }),
    })
      .catch(() => undefined)
      .finally(() => webhookControllersRef.current.delete(controller));
  }, []);

  /** Toast, browser notification and sound, by the alert's settings and prior trigger state. */
  const announceTrigger = useCallback(
    (alertBeforeTrigger: ChartAlertBeforeTrigger, log: ChartAlertLogEntry) => {
      const notifications = alertBeforeTrigger.notifications;
      if (notifications.inApp && mountedRef.current && isRuntimeActive()) {
        enqueueToast({
          id: log.id,
          alertId: alertBeforeTrigger.id,
          title: log.alertName,
          message: log.message || log.conditionSummary,
          triggeredAt: log.triggeredAt,
        });
      }
      if (notifications.browser) showBrowserNotification(alertBeforeTrigger.id, log);

      const shouldPlaySound =
        notifications.sound.enabled &&
        (notifications.sound.cadence === 'every-trigger' ||
          (notifications.sound.cadence === 'once' && alertBeforeTrigger.triggerCount === 0) ||
          (notifications.sound.cadence === 'every-minute' &&
            (alertBeforeTrigger.lastTriggeredAt === undefined ||
              log.triggeredAt - alertBeforeTrigger.lastTriggeredAt >=
                CHART_ALERT_EVERY_TIME_THROTTLE_MS)));
      if (shouldPlaySound) playSound();
    },
    [enqueueToast, isRuntimeActive, playSound, showBrowserNotification],
  );

  useEffect(() => {
    announceTriggerRef.current = announceTrigger;
  }, [announceTrigger]);

  const deliverTriggeredAlert = useCallback(
    (triggered: TriggeredAlert) => {
      announceTrigger(triggered.alertBeforeTrigger, triggered.log);
      // Only the browser that recorded the trigger posts the webhook (its own claim, or alone
      // while the account cannot be reached), so another device or tab never posts it again. A
      // trigger the alerts service or another device recorded is announced without it.
      postWebhook(triggered);

      // Email flags are persisted for an honest unavailable editor state. This client runtime
      // deliberately has no email or alternative-email delivery branch.
    },
    [announceTrigger, postWebhook],
  );

  const runtimeHydrated = isChartAlertsHydratedForUser(userId, hydratedUserId, hydrated);

  useEffect(() => {
    mountedRef.current = true;
    setBrowserNotificationPermission(getBrowserNotificationPermission());

    return () => {
      mountedRef.current = false;
      hydratedRef.current = false;
      activeUserIdRef.current = null;
      runtimeGenerationRef.current += 1;
      evaluationRequestedRef.current = false;
      evaluationTaskRef.current = null;
      priorValuesRef.current.clear();
      activeToastRef.current = null;
      pendingToastsRef.current = [];
      resetDeliveries();
    };
  }, [resetDeliveries]);

  useEffect(() => {
    runtimeGenerationRef.current += 1;
    evaluationRequestedRef.current = false;
    evaluationTaskRef.current = null;
    hydratedRef.current = false;
    activeUserIdRef.current = null;
    alertsRef.current = emptyStorage.alerts;
    logsRef.current = emptyStorage.logs;
    lastStorageValueRef.current = null;
    priorValuesRef.current.clear();
    syncPhaseRef.current = 'off';
    serverIdsRef.current = new Map();
    claimLostRef.current.clear();
    awaitingPushRef.current.clear();
    clearEventsRequestedRef.current = false;
    resetDeliveries();
    clearToastQueue();
    setAlerts(emptyStorage.alerts);
    setLogs(emptyStorage.logs);
    setServiceEvaluatedAlertIds(NO_ALERT_IDS);
    setPersistenceError(null);
    setHydratedUserId(null);
    setHydrated(false);

    if (userId === null) return;

    let stored = createEmptyChartAlertsStorage();
    let serialized: string | null = null;
    try {
      serialized = window.localStorage.getItem(getChartAlertsStorageKey(userId));
      stored = parseChartAlertsStorage(serialized) ?? stored;
    } catch {
      setPersistenceError(CHART_ALERT_STORAGE_ERROR);
    }

    lastStorageValueRef.current = serialized;
    alertsRef.current = stored.alerts;
    logsRef.current = stored.logs;
    activeUserIdRef.current = userId;
    hydratedRef.current = true;
    syncPhaseRef.current = client ? 'pending' : 'off';
    setAlerts(stored.alerts);
    setLogs(stored.logs);
    setHydratedUserId(userId);
    setHydrated(true);
  }, [client, clearToastQueue, emptyStorage.alerts, emptyStorage.logs, resetDeliveries, userId]);

  useEffect(() => {
    if (!runtimeHydrated || !client) return;
    requestAccountSync();
    const timer = window.setInterval(requestAccountSync, ACCOUNT_SYNC_INTERVAL_MS);
    window.addEventListener('focus', requestAccountSync);
    window.addEventListener('online', requestAccountSync);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener('focus', requestAccountSync);
      window.removeEventListener('online', requestAccountSync);
    };
  }, [client, requestAccountSync, runtimeHydrated]);

  // Between full syncs, a tab whose alerts the alerts service watches reads only the newest
  // event id; one its log lacks starts a full sync, which announces the trigger.
  const holdsServiceEvaluatedAlerts = serviceEvaluatedAlertIds.size > 0;
  useEffect(() => {
    if (!runtimeHydrated || !client || userId === null || !holdsServiceEvaluatedAlerts) return;
    const checkUserId = userId;
    let checking = false;
    const checkForNewEvent = async () => {
      // A sync in flight pulls the events anyway; while offline the full sync keeps retrying.
      if (checking || syncWorkerRunningRef.current || syncPhaseRef.current !== 'ready') return;
      checking = true;
      try {
        const newestEventId = await fetchNewestChartAlertEventId(client, checkUserId);
        if (newestEventId && !logsRef.current.some((entry) => entry.id === newestEventId)) {
          requestAccountSync();
        }
      } catch {
        // The next full sync meets the same account and reports it offline if it is.
      } finally {
        checking = false;
      }
    };
    const timer = window.setInterval(() => {
      void checkForNewEvent();
    }, ACCOUNT_EVENT_CHECK_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [client, holdsServiceEvaluatedAlerts, requestAccountSync, runtimeHydrated, userId]);

  useEffect(() => {
    if (!runtimeHydrated || userId === null) return;
    const storageKey = getChartAlertsStorageKey(userId);
    const syncStorage = (event: StorageEvent) => {
      if (event.key !== storageKey) return;
      if (event.storageArea && event.storageArea !== window.localStorage) return;
      let serialized: string | null;
      try {
        serialized = window.localStorage.getItem(storageKey);
      } catch {
        setPersistenceError(CHART_ALERT_STORAGE_ERROR);
        return;
      }
      const storage = compactChartAlertsStorage(
        parseChartAlertsStorage(serialized) ?? createEmptyChartAlertsStorage(),
      );
      lastStorageValueRef.current = serialized;
      priorValuesRef.current.clear();
      setPersistenceError(null);
      applyStorage(storage);
    };
    window.addEventListener('storage', syncStorage);
    return () => window.removeEventListener('storage', syncStorage);
  }, [applyStorage, runtimeHydrated, userId]);

  useEffect(() => {
    if (!runtimeHydrated || !alerts.some((alert) => alert.notifications.sound.enabled)) return;

    const removeUnlockListeners = () => {
      window.removeEventListener('pointerdown', unlockSound, true);
      window.removeEventListener('keydown', unlockSound, true);
    };
    const unlockSound = () => {
      removeUnlockListeners();
      void enableSound();
    };
    window.addEventListener('pointerdown', unlockSound, { capture: true, once: true });
    window.addEventListener('keydown', unlockSound, { capture: true, once: true });
    return removeUnlockListeners;
  }, [alerts, enableSound, runtimeHydrated]);

  useEffect(() => {
    if (!toast) return;
    const toastId = toast.id;
    const timer = window.setTimeout(() => {
      dismissToast(toastId);
    }, ALERT_TOAST_DURATION_MS);
    return () => window.clearTimeout(timer);
  }, [dismissToast, toast]);

  useEffect(() => {
    // Publish only committed renders. A transaction waiting on another tab can then consume the
    // newest safe observation without queueing one lease acquisition per market update.
    snapshotsByKeyRef.current = snapshotsByKey;
  }, [snapshotsByKey]);

  const monitoredAlertIds = useMemo<ReadonlySet<string>>(() => {
    const monitored = new Set<string>();
    if (!runtimeHydrated) return monitored;

    const now = Date.now();
    for (const alert of alerts) {
      if (
        alert.paused ||
        isChartAlertExpired(alert.expiresAt, now) ||
        (alert.trigger === 'once' && alert.triggerCount > 0)
      ) {
        continue;
      }
      if (serviceEvaluatedAlertIds.has(alert.id)) {
        monitored.add(alert.id);
        continue;
      }
      const snapshot = snapshotsByKey.get(getSnapshotKey(alert.symbol, alert.interval));
      if (snapshot && resolveChartAlertRuntimeSnapshot(alert, snapshot)) {
        monitored.add(alert.id);
      }
    }
    return monitored;
  }, [alerts, runtimeHydrated, serviceEvaluatedAlertIds, snapshotsByKey]);

  useEffect(() => {
    const generation = runtimeGenerationRef.current;
    const evaluateLatestSnapshots = async () => {
      if (generation !== runtimeGenerationRef.current || !isRuntimeActive()) return;
      // The first pull settles before anything fires; its end requests an evaluation.
      if (syncPhaseRef.current === 'pending') return;

      await withStorageTransaction(async (assertCanCommit) => {
        if (generation !== runtimeGenerationRef.current || !isRuntimeActive()) return;

        const currentStorage = readLatestStorage();
        const currentSnapshotsByKey = snapshotsByKeyRef.current;
        const now = Date.now();
        const observedAlertIds = new Set<string>();
        const candidates: { index: number; next: ChartAlert; triggered: TriggeredAlert }[] = [];
        currentStorage.alerts.forEach((alert, index) => {
          if (
            alert.paused ||
            isChartAlertExpired(alert.expiresAt, now) ||
            (alert.trigger === 'once' && alert.triggerCount > 0) ||
            claimLostRef.current.has(alert.id) ||
            awaitingPushRef.current.has(alert.id)
          ) {
            priorValuesRef.current.delete(alert.id);
            return;
          }

          const snapshot = currentSnapshotsByKey.get(getSnapshotKey(alert.symbol, alert.interval));
          const resolvedSnapshot = snapshot
            ? resolveChartAlertRuntimeSnapshot(alert, snapshot)
            : null;
          if (!resolvedSnapshot) {
            priorValuesRef.current.delete(alert.id);
            return;
          }

          observedAlertIds.add(alert.id);
          const currentValues = { ...resolvedSnapshot.current };
          const evaluationFrame = createLiveChartAlertEvaluationFrame(
            currentValues,
            priorValuesRef.current.get(alert.id),
          );
          priorValuesRef.current.delete(alert.id);
          priorValuesRef.current.set(alert.id, currentValues);

          const evaluation = evaluateChartAlert(alert, evaluationFrame);
          if (!shouldTriggerChartAlert(alert, evaluation, now)) return;

          candidates.push({
            index,
            next: validateAlert({
              ...alert,
              lastTriggeredAt: now,
              triggerCount: Math.min(Number.MAX_SAFE_INTEGER, alert.triggerCount + 1),
            }),
            triggered: createTriggeredAlert(
              alert,
              { ...resolvedSnapshot, previous: evaluationFrame.previous },
              now,
            ),
          });
        });

        for (const alertId of priorValuesRef.current.keys()) {
          if (!observedAlertIds.has(alertId)) priorValuesRef.current.delete(alertId);
        }
        while (priorValuesRef.current.size > CHART_ALERT_MAX_ALERTS) {
          const oldestAlertId = priorValuesRef.current.keys().next().value;
          if (oldestAlertId === undefined) break;
          priorValuesRef.current.delete(oldestAlertId);
        }

        if (candidates.length === 0) return;

        // An alert the account holds fires only if the account records the trigger, so a
        // second tab, another device or the alerts service cannot fire it twice. When the
        // account cannot be reached, the trigger fires from this browser alone, as before.
        const canClaim = client !== null && syncPhaseRef.current === 'ready';
        const claims = await Promise.allSettled(
          candidates.map(({ triggered }) => {
            const serverId = serverIdsRef.current.get(triggered.alertBeforeTrigger.id);
            return canClaim && client && serverId
              ? claimChartAlertTrigger(client, serverId, triggered.log)
              : Promise.reject(new Error('Not held by the account.'));
          }),
        );
        if (generation !== runtimeGenerationRef.current || !isRuntimeActive()) return;

        const triggeredAlerts: TriggeredAlert[] = [];
        let nextAlerts: ChartAlert[] | null = null;
        let claimLost = false;
        candidates.forEach(({ index, next, triggered }, candidateIndex) => {
          const claim = claims[candidateIndex];
          if (claim?.status === 'fulfilled' && claim.value === null) {
            claimLost = true;
            claimLostRef.current.add(triggered.alertBeforeTrigger.id);
            return;
          }
          nextAlerts ??= [...currentStorage.alerts];
          nextAlerts[index] = next;
          triggeredAlerts.push(
            claim?.status === 'fulfilled' && claim.value !== null
              ? { ...triggered, log: { ...triggered.log, id: claim.value } }
              : triggered,
          );
        });
        if (claimLost) requestAccountSync();
        if (triggeredAlerts.length === 0) return;
        const nextLogs = [...triggeredAlerts.map(({ log }) => log), ...currentStorage.logs].slice(
          0,
          CHART_ALERT_MAX_LOG_ENTRIES,
        );
        commitStorage(nextAlerts ?? currentStorage.alerts, nextLogs, assertCanCommit);
        for (const triggered of triggeredAlerts) deliverTriggeredAlert(triggered);
      });
    };

    evaluationTaskRef.current = evaluateLatestSnapshots;
    if (!isRuntimeActive() || !runtimeHydrated) {
      evaluationRequestedRef.current = false;
      evaluationTaskRef.current = null;
      priorValuesRef.current.clear();
      return;
    }

    requestEvaluation();
    return () => {
      if (evaluationTaskRef.current === evaluateLatestSnapshots) {
        evaluationTaskRef.current = null;
      }
    };
  }, [
    alerts,
    client,
    commitStorage,
    deliverTriggeredAlert,
    isRuntimeActive,
    readLatestStorage,
    requestAccountSync,
    requestEvaluation,
    runtimeHydrated,
    snapshotsByKey,
    withStorageTransaction,
  ]);

  const createAlert = useCallback(
    async (draft: ChartAlertDraft): Promise<ChartAlert> => {
      if (!isRuntimeActive()) {
        throw new Error('Chart alerts are unavailable until an account is hydrated.');
      }
      const alert = await withStorageTransaction(async (assertCanCommit) => {
        if (!isRuntimeActive()) {
          throw new Error('Chart alerts are unavailable until an account is hydrated.');
        }
        const currentStorage = readLatestStorage();
        if (currentStorage.alerts.length >= CHART_ALERT_MAX_ALERTS) {
          throw new RangeError(`A maximum of ${CHART_ALERT_MAX_ALERTS} chart alerts can be saved.`);
        }
        const now = Date.now();
        const candidate = validateAlert({
          ...draft,
          version: CHART_ALERT_STORAGE_VERSION,
          id: createRuntimeId('alert'),
          paused: false,
          createdAt: now,
          updatedAt: now,
          triggerCount: 0,
        });
        commitStorage([candidate, ...currentStorage.alerts], currentStorage.logs, assertCanCommit);
        if (client && syncPhaseRef.current === 'ready') awaitingPushRef.current.add(candidate.id);
        return candidate;
      });
      if (client) requestAccountSync();
      if (alert.notifications.sound.enabled) void enableSound();
      if (alert.notifications.browser) void requestBrowserNotificationPermission();
      return alert;
    },
    [
      client,
      commitStorage,
      enableSound,
      isRuntimeActive,
      readLatestStorage,
      requestAccountSync,
      requestBrowserNotificationPermission,
      withStorageTransaction,
    ],
  );

  const updateAlert = useCallback(
    async (alertId: string, update: ChartAlertUpdate): Promise<ChartAlert | null> => {
      if (!isRuntimeActive()) return null;
      const result = await withStorageTransaction(async (assertCanCommit) => {
        if (!isRuntimeActive()) return null;
        const currentStorage = readLatestStorage();
        const currentIndex = currentStorage.alerts.findIndex((alert) => alert.id === alertId);
        const current = currentStorage.alerts[currentIndex];
        if (!current || currentIndex < 0) return null;

        const patch = typeof update === 'function' ? update(current) : update;
        const now = Date.now();
        const patched = {
          ...current,
          ...patch,
          version: CHART_ALERT_STORAGE_VERSION,
          id: current.id,
          paused: current.paused,
          createdAt: current.createdAt,
          updatedAt: Math.max(now, current.createdAt),
          triggerCount: current.triggerCount,
        } satisfies ChartAlert;
        const resetRuntime = haveEvaluationSettingsChanged(current, patched);
        const { lastTriggeredAt, lastConditionMet, ...withoutRuntimeState } = patched;
        const candidate = validateAlert(
          resetRuntime
            ? { ...withoutRuntimeState, triggerCount: 0 }
            : {
                ...withoutRuntimeState,
                ...(lastTriggeredAt === undefined ? {} : { lastTriggeredAt }),
                ...(lastConditionMet === undefined ? {} : { lastConditionMet }),
              },
        );

        const nextAlerts = [...currentStorage.alerts];
        nextAlerts[currentIndex] = candidate;
        commitStorage(nextAlerts, currentStorage.logs, assertCanCommit);
        if (resetRuntime) priorValuesRef.current.delete(alertId);
        return candidate;
      });
      if (!result) return null;
      const candidate = result;
      if (client) requestAccountSync();
      if (candidate.notifications.sound.enabled) void enableSound();
      if (candidate.notifications.browser) void requestBrowserNotificationPermission();
      return candidate;
    },
    [
      client,
      commitStorage,
      enableSound,
      isRuntimeActive,
      readLatestStorage,
      requestAccountSync,
      requestBrowserNotificationPermission,
      withStorageTransaction,
    ],
  );

  const deleteAlert = useCallback(
    async (alertId: string): Promise<boolean> => {
      if (!isRuntimeActive()) return false;
      try {
        const deleted = await withStorageTransaction(async (assertCanCommit) => {
          if (!isRuntimeActive() || userId === null) return false;
          const currentStorage = readLatestStorage();
          const nextAlerts = currentStorage.alerts.filter((alert) => alert.id !== alertId);
          if (nextAlerts.length === currentStorage.alerts.length) return false;
          commitStorage(nextAlerts, currentStorage.logs, assertCanCommit);
          if (client) {
            // Recorded before the account hears of it, so a pull cannot bring the alert back.
            const { pendingDeletes } = readChartAlertSyncState(userId);
            writeChartAlertSyncState(userId, {
              pendingDeletes: { ...pendingDeletes, [alertId]: Date.now() },
            });
          }
          priorValuesRef.current.delete(alertId);
          pendingToastsRef.current = pendingToastsRef.current.filter(
            (pendingToast) => pendingToast.alertId !== alertId,
          );
          if (activeToastRef.current?.alertId === alertId) {
            dismissToast(activeToastRef.current.id);
          }
          return true;
        });
        if (deleted && client) requestAccountSync();
        return deleted;
      } catch {
        return false;
      }
    },
    [
      client,
      commitStorage,
      dismissToast,
      isRuntimeActive,
      readLatestStorage,
      requestAccountSync,
      userId,
      withStorageTransaction,
    ],
  );

  const setAlertPaused = useCallback(
    async (alertId: string, paused: boolean): Promise<boolean> => {
      if (!isRuntimeActive()) return false;
      try {
        const changed = await withStorageTransaction(async (assertCanCommit) => {
          if (!isRuntimeActive()) return false;
          const currentStorage = readLatestStorage();
          const index = currentStorage.alerts.findIndex((alert) => alert.id === alertId);
          const current = currentStorage.alerts[index];
          if (!current || index < 0 || current.paused === paused) return Boolean(current);

          const nextAlerts = [...currentStorage.alerts];
          nextAlerts[index] = {
            ...current,
            paused,
            updatedAt: Math.max(Date.now(), current.createdAt),
          };
          commitStorage(nextAlerts, currentStorage.logs, assertCanCommit);
          priorValuesRef.current.delete(alertId);
          return true;
        });
        if (changed && client) requestAccountSync();
        return changed;
      } catch {
        return false;
      }
    },
    [
      client,
      commitStorage,
      isRuntimeActive,
      readLatestStorage,
      requestAccountSync,
      withStorageTransaction,
    ],
  );

  const pauseAlert = useCallback(
    (alertId: string) => setAlertPaused(alertId, true),
    [setAlertPaused],
  );
  const resumeAlert = useCallback(
    (alertId: string) => setAlertPaused(alertId, false),
    [setAlertPaused],
  );

  const clearLogs = useCallback(async (): Promise<void> => {
    if (!isRuntimeActive()) return;
    try {
      await withStorageTransaction(async (assertCanCommit) => {
        if (!isRuntimeActive()) return;
        const currentStorage = readLatestStorage();
        commitStorage(currentStorage.alerts, [], assertCanCommit);
      });
      if (client) {
        clearEventsRequestedRef.current = true;
        requestAccountSync();
      }
    } catch {
      // The widget displays persistenceError and leaves the current log intact.
    }
  }, [
    client,
    commitStorage,
    isRuntimeActive,
    readLatestStorage,
    requestAccountSync,
    withStorageTransaction,
  ]);

  const visibleAlerts = runtimeHydrated ? alerts : emptyStorage.alerts;
  const visibleLogs = runtimeHydrated ? logs : emptyStorage.logs;
  const visibleToast = runtimeHydrated ? toast : null;

  return useMemo(
    () => ({
      alerts: visibleAlerts,
      logs: visibleLogs,
      toast: visibleToast,
      hydrated: runtimeHydrated,
      monitoredAlertIds,
      persistenceError,
      browserNotificationPermission,
      createAlert,
      updateAlert,
      deleteAlert,
      pauseAlert,
      resumeAlert,
      clearLogs,
      dismissToast,
      requestBrowserNotificationPermission,
      enableSound,
    }),
    [
      browserNotificationPermission,
      clearLogs,
      createAlert,
      deleteAlert,
      dismissToast,
      enableSound,
      monitoredAlertIds,
      pauseAlert,
      persistenceError,
      requestBrowserNotificationPermission,
      resumeAlert,
      runtimeHydrated,
      updateAlert,
      visibleAlerts,
      visibleLogs,
      visibleToast,
    ],
  );
};
