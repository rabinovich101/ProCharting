import type { Db } from '../../market-data/src/db.ts';
import {
  CHART_ALERT_STORAGE_VERSION,
  evaluateChartAlert,
  formatChartAlertConditions,
  formatChartAlertName,
  isChartAlertExpired,
  parseChartAlertsStorage,
  resolveChartAlertPlaceholders,
  serializeChartAlertsStorage,
  shouldTriggerChartAlert,
  type ChartAlert,
  type ChartAlertSource,
  type ChartAlertSourceValues,
} from '../../../app/procharts/features/chart/lib/chart-alerts.ts';
import { fetchLatestBar, type FetchLike, type LatestBar, type LatestBarResult } from './sources.ts';
import { resolveCandleRoute, type CandleRoute } from './venues.ts';

/** The chart's own source ids for a pane's price and volume (`chartAlertSnapshots`). */
export const PRICE_SOURCE_ID = 'price.close';
export const VOLUME_SOURCE_ID = 'volume';
const SERVER_SOURCE_IDS = new Set([PRICE_SOURCE_ID, VOLUME_SOURCE_ID]);

export interface EmailAlertRow {
  readonly id: string;
  readonly client_id: string;
  readonly definition: unknown;
  readonly time_zone: string;
  readonly paused: boolean;
  readonly client_updated_at: Date;
  readonly trigger_count: string | number;
  readonly last_triggered_at: Date | null;
}

export interface EmailAlert {
  readonly serverId: string;
  readonly timeZone: string;
  /** Changes when the alert is edited, so a new version starts without a prior frame. */
  readonly version: string;
  readonly alert: ChartAlert;
  readonly route: CandleRoute;
}

export interface CycleStats {
  readonly alerts: number;
  readonly series: number;
  readonly seriesDropped: number;
  readonly unconfirmed: number;
  readonly failed: number;
  readonly claimed: number;
  readonly refused: number;
}

/**
 * True when every value an alert reads is one the server can know: the bar's close or volume.
 * An indicator line is computed in the browser from inputs the account does not store, so an
 * alert that reads one is skipped whole, never evaluated on part of its conditions.
 */
export const readsOnlyPriceAndVolume = (alert: ChartAlert): boolean =>
  alert.conditions.every((condition) => {
    if (condition.source.kind === 'indicator' || !SERVER_SOURCE_IDS.has(condition.source.id)) {
      return false;
    }
    const comparators =
      condition.kind === 'comparison'
        ? [condition.comparator]
        : condition.kind === 'channel'
          ? [condition.lower, condition.upper]
          : [];
    return comparators.every(
      (comparator) => comparator.kind === 'value' || SERVER_SOURCE_IDS.has(comparator.sourceId),
    );
  });

/** Validates a row through the parser the browser uses for localStorage. */
export const parseEmailAlertRow = (row: EmailAlertRow): EmailAlert | null => {
  if (typeof row.definition !== 'object' || row.definition === null) return null;
  const { createdAt, ...draft } = row.definition as Record<string, unknown>;
  const updatedAt = row.client_updated_at.getTime();
  const created = typeof createdAt === 'number' && Number.isFinite(createdAt) ? createdAt : updatedAt;
  const triggerCount = Number(row.trigger_count);
  let alert: ChartAlert | undefined;
  try {
    alert = parseChartAlertsStorage(
      serializeChartAlertsStorage({
        version: CHART_ALERT_STORAGE_VERSION,
        alerts: [
          {
            ...(draft as Omit<ChartAlert, 'id'>),
            id: row.client_id,
            paused: row.paused,
            createdAt: Math.min(created, updatedAt),
            updatedAt,
            triggerCount,
            ...(row.last_triggered_at ? { lastTriggeredAt: row.last_triggered_at.getTime() } : {}),
          } as ChartAlert,
        ],
        logs: [],
      }),
    )?.alerts[0];
  } catch {
    return null;
  }
  if (!alert || !readsOnlyPriceAndVolume(alert)) return null;
  const route = resolveCandleRoute(alert.symbol);
  if (!route) return null;
  return {
    serverId: row.id,
    timeZone: row.time_zone,
    version: `${row.id}:${updatedAt}`,
    alert,
    route,
  };
};

export const loadEmailAlerts = async (db: Db): Promise<EmailAlert[]> => {
  const { rows } = await db.query<EmailAlertRow>(
    `select id, client_id, definition, time_zone, paused, client_updated_at, trigger_count,
            last_triggered_at
       from public.chart_alerts
      where deleted_at is null and not paused and email_enabled
        and email_unsubscribed_at is null
      order by id`,
  );
  return rows.flatMap((row) => {
    const parsed = parseEmailAlertRow(row);
    return parsed ? [parsed] : [];
  });
};

const valuesOf = (bar: LatestBar): ChartAlertSourceValues => ({
  [PRICE_SOURCE_ID]: bar.close,
  [VOLUME_SOURCE_ID]: bar.volume,
});

const sourcesOf = (alert: ChartAlert): ChartAlertSource[] => {
  const sources = new Map<string, ChartAlertSource>();
  for (const condition of alert.conditions) sources.set(condition.source.id, condition.source);
  return [...sources.values()];
};

/** The log entry the browser would write for this trigger (`createTriggeredAlert`). */
export const describeTrigger = (entry: EmailAlert, bar: LatestBar) => {
  const sources = sourcesOf(entry.alert);
  return {
    alertName: formatChartAlertName(entry.alert, sources).slice(0, 240),
    conditionSummary: formatChartAlertConditions(entry.alert.conditions, sources),
    message: resolveChartAlertPlaceholders(entry.alert.message, {
      ticker: entry.route.symbol,
      exchange: entry.alert.exchange,
      interval: entry.alert.interval,
      currency: entry.alert.currency,
      time: bar.time,
      candle: bar,
    }).slice(0, 10_000),
  };
};

export interface EvaluatorOptions {
  readonly db: Db;
  readonly fetchImpl: FetchLike;
  readonly appUrl: string;
  readonly maxSeriesPerCycle: number;
  readonly fetchTimeoutMs: number;
  readonly concurrency?: number;
  readonly now?: () => number;
}

/**
 * One server-side evaluation pass over every alert with email on. Each distinct series is read
 * once. Crossings compare against the value this process saw on its previous pass, as the
 * browser compares against its previous live value, so the first pass after a start or an edit
 * cannot cross: a crossing that happened while the service was down is not sent.
 */
export class AlertEvaluator {
  private prior = new Map<string, ChartAlertSourceValues>();
  private readonly options: EvaluatorOptions;

  constructor(options: EvaluatorOptions) {
    this.options = options;
  }

  async runCycle(): Promise<CycleStats> {
    const { db, fetchImpl, appUrl, maxSeriesPerCycle, fetchTimeoutMs } = this.options;
    const now = (this.options.now ?? Date.now)();
    const alerts = (await loadEmailAlerts(db)).filter(
      ({ alert }) =>
        !isChartAlertExpired(alert.expiresAt, now) &&
        !(alert.trigger === 'once' && alert.triggerCount > 0),
    );

    const seriesKeys = [...new Set(alerts.map(seriesKeyOf))].sort();
    const kept = new Set(seriesKeys.slice(0, maxSeriesPerCycle));
    const routes = new Map<string, EmailAlert>();
    for (const entry of alerts) {
      const key = seriesKeyOf(entry);
      if (kept.has(key) && !routes.has(key)) routes.set(key, entry);
    }

    const bars = new Map<string, LatestBarResult>();
    const queue = [...routes.entries()];
    const workers = Array.from({ length: Math.min(this.options.concurrency ?? 8, queue.length) }, async () => {
      for (let next = queue.shift(); next; next = queue.shift()) {
        const [key, entry] = next;
        bars.set(
          key,
          await fetchLatestBar(fetchImpl, appUrl, entry.route, entry.alert.interval, fetchTimeoutMs),
        );
      }
    });
    await Promise.all(workers);

    let claimed = 0;
    let refused = 0;
    let unconfirmed = 0;
    let failed = 0;
    for (const result of bars.values()) {
      if (!result.ok && result.reason === 'unconfirmed') unconfirmed += 1;
      else if (!result.ok) failed += 1;
    }

    const seen = new Set<string>();
    for (const entry of alerts) {
      const result = bars.get(seriesKeyOf(entry));
      if (!result) continue;
      seen.add(entry.version);
      // No fresh bar this pass: keep the prior values, so the next fresh bar can still cross.
      if (!result.ok) continue;

      const current = valuesOf(result.bar);
      const previous = this.prior.get(entry.version) ?? current;
      this.prior.set(entry.version, current);
      const evaluation = evaluateChartAlert(entry.alert, { current, previous });
      if (!shouldTriggerChartAlert(entry.alert, evaluation, now, entry.timeZone)) continue;

      const trigger = describeTrigger(entry, result.bar);
      const { rows } = await db.query<{ event_id: string | null }>(
        'select public.claim_chart_alert_trigger($1, $2, $3, $4) as event_id',
        [entry.serverId, trigger.alertName, trigger.conditionSummary, trigger.message],
      );
      if (rows[0]?.event_id) claimed += 1;
      else refused += 1;
    }
    for (const version of this.prior.keys()) {
      if (!seen.has(version)) this.prior.delete(version);
    }

    return {
      alerts: alerts.length,
      series: routes.size,
      seriesDropped: seriesKeys.length - routes.size,
      unconfirmed,
      failed,
      claimed,
      refused,
    };
  }
}

const seriesKeyOf = (entry: EmailAlert): string =>
  `${entry.route.endpoint}\u0000${entry.route.symbol}\u0000${entry.alert.interval}`;
