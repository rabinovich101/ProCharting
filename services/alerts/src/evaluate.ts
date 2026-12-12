import type { Db } from '../../market-data/src/db.ts';
import {
  CHART_ALERT_PRICE_SOURCE_ID,
  CHART_ALERT_STORAGE_VERSION,
  CHART_ALERT_VOLUME_SOURCE_ID,
  canEmailChartAlertConditions,
  evaluateChartAlert,
  formatChartAlertConditions,
  formatChartAlertName,
  isChartAlertExpired,
  parseChartAlertsStorage,
  resolveChartAlertPlaceholders,
  serializeChartAlertsStorage,
  shouldTriggerChartAlert,
  type ChartAlert,
  type ChartAlertDrawingComparator,
  type ChartAlertSource,
  type ChartAlertSourceValues,
} from '../../../app/procharts/features/chart/lib/chart-alerts.ts';
import {
  getChartAlertLineValueAtBar,
  getChartAlertLineValueKey,
} from '../../../app/procharts/features/chart/lib/chart-alert-lines.ts';
import { timeframeToMilliseconds } from '../../../app/procharts/features/chart/lib/timeframes.ts';
import { SeriesBarHistory, type SeriesBars } from './bar-history.ts';
import { fetchLatestBar, type FetchLike, type LatestBar, type LatestBarResult } from './sources.ts';
import { resolveCandleRoute, type CandleRoute } from './venues.ts';

export interface AlertRow {
  readonly id: string;
  readonly client_id: string;
  readonly definition: unknown;
  readonly time_zone: string;
  readonly paused: boolean;
  readonly client_updated_at: Date;
  readonly trigger_count: string | number;
  readonly last_triggered_at: Date | null;
}

/** An account alert this service evaluates, with the route that serves its candles. */
export interface WatchedAlert {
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

/** True when every value an alert reads is a bar's price or volume (shared with the dialog). */
export const readsOnlyPriceAndVolume = (alert: ChartAlert): boolean =>
  canEmailChartAlertConditions(alert.conditions);

/**
 * Validates a row through the parser the browser uses for localStorage. Null for a row this
 * service cannot evaluate: one that reads an indicator, or a symbol it cannot request.
 */
export const parseAlertRow = (row: AlertRow): WatchedAlert | null => {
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

/**
 * Every live, unpaused alert this service can evaluate, whatever its notifications: email is
 * queued by the claim only for an alert with email on, and an open tab announces the rest.
 */
export const loadWatchedAlerts = async (db: Db): Promise<WatchedAlert[]> => {
  const { rows } = await db.query<AlertRow>(
    `select id, client_id, definition, time_zone, paused, client_updated_at, trigger_count,
            last_triggered_at
       from public.chart_alerts
      where deleted_at is null and not paused
      order by id`,
  );
  return rows.flatMap((row) => {
    const parsed = parseAlertRow(row);
    return parsed ? [parsed] : [];
  });
};

const valuesOf = (bar: LatestBar): ChartAlertSourceValues => ({
  [CHART_ALERT_PRICE_SOURCE_ID]: bar.close,
  [CHART_ALERT_VOLUME_SOURCE_ID]: bar.volume,
});

/** The drawn lines an alert compares with. */
export const lineComparatorsOf = (alert: ChartAlert): ChartAlertDrawingComparator[] =>
  alert.conditions.flatMap((condition) =>
    (condition.kind === 'comparison'
      ? [condition.comparator]
      : condition.kind === 'channel'
        ? [condition.lower, condition.upper]
        : []
    ).filter((comparator): comparator is ChartAlertDrawingComparator => comparator.kind === 'drawing'),
  );

/**
 * Each line's price on the series' newest bar, keyed as the browser keys it. A line the bars do
 * not reach, or a series whose bars are not loaded, has no price: nothing crosses it.
 */
export const lineValuesAt = (
  alert: ChartAlert,
  series: SeriesBars | undefined,
  barTime: number,
): ChartAlertSourceValues => {
  const values: Record<string, number | undefined> = {};
  const bars = series?.bars ?? [];
  const index = bars[bars.length - 1]?.time === barTime ? bars.length - 1 : -1;
  const intervalMs = timeframeToMilliseconds(alert.interval);
  for (const line of lineComparatorsOf(alert)) {
    values[getChartAlertLineValueKey(line.drawingId, line.rail)] =
      index < 0 ? undefined : getChartAlertLineValueAtBar(line.line, bars, intervalMs, index);
  }
  return values;
};

const sourcesOf = (alert: ChartAlert): ChartAlertSource[] => {
  const sources = new Map<string, ChartAlertSource>();
  for (const condition of alert.conditions) sources.set(condition.source.id, condition.source);
  return [...sources.values()];
};

/** The log entry the browser would write for this trigger (`createTriggeredAlert`). */
export const describeTrigger = (entry: WatchedAlert, bar: LatestBar) => {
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
 * One server-side evaluation pass over every watched alert. Each distinct series is read once.
 * Conditions compare against the values this process saw on its previous pass, as the browser
 * compares against its previous live values. The first pass of an alert version after a start or
 * an edit only records its values and fires nothing, not even a Greater Than that already holds:
 * a crossing that happened while the service was down is not sent, and the browser that saved
 * the version has until the next pass to raise the trigger state it brought along (an alert that
 * already fired there, `raise_chart_alert_trigger_state`, migration 059).
 */
export class AlertEvaluator {
  private prior = new Map<string, ChartAlertSourceValues>();
  private readonly options: EvaluatorOptions;
  private readonly history: SeriesBarHistory;

  constructor(options: EvaluatorOptions) {
    this.options = options;
    this.history = new SeriesBarHistory({
      fetchImpl: options.fetchImpl,
      appUrl: options.appUrl,
      timeoutMs: options.fetchTimeoutMs,
    });
  }

  async runCycle(): Promise<CycleStats> {
    const { db, fetchImpl, appUrl, maxSeriesPerCycle, fetchTimeoutMs } = this.options;
    const now = (this.options.now ?? Date.now)();
    const alerts = (await loadWatchedAlerts(db)).filter(
      ({ alert }) =>
        !isChartAlertExpired(alert.expiresAt, now) &&
        !(alert.trigger === 'once' && alert.triggerCount > 0),
    );

    const seriesKeys = [...new Set(alerts.map(seriesKeyOf))].sort();
    const kept = new Set(seriesKeys.slice(0, maxSeriesPerCycle));
    const routes = new Map<string, WatchedAlert>();
    for (const entry of alerts) {
      const key = seriesKeyOf(entry);
      if (kept.has(key) && !routes.has(key)) routes.set(key, entry);
    }

    // A series a line alert reads needs its bars from the line's oldest point.
    const lineFrom = new Map<string, number>();
    for (const entry of alerts) {
      for (const line of lineComparatorsOf(entry.alert)) {
        const key = seriesKeyOf(entry);
        const oldest = Math.min(...line.line.points.map((point) => point.time));
        lineFrom.set(key, Math.min(lineFrom.get(key) ?? oldest, oldest));
      }
    }

    const bars = new Map<string, LatestBarResult>();
    const queue = [...routes.entries()];
    const workers = Array.from({ length: Math.min(this.options.concurrency ?? 8, queue.length) }, async () => {
      for (let next = queue.shift(); next; next = queue.shift()) {
        const [key, entry] = next;
        const result = await fetchLatestBar(fetchImpl, appUrl, entry.route, entry.alert.interval, fetchTimeoutMs);
        bars.set(key, result);
        const from = lineFrom.get(key);
        if (from === undefined || !result.ok) continue;
        this.history.advance(key, result.times);
        await this.history.ensure(key, entry.route, entry.alert.interval, from);
      }
    });
    await Promise.all(workers);
    this.history.keepOnly(new Set(lineFrom.keys()));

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

      const current = {
        ...valuesOf(result.bar),
        ...lineValuesAt(entry.alert, this.history.get(seriesKeyOf(entry)), result.bar.time),
      };
      const previous = this.prior.get(entry.version);
      this.prior.set(entry.version, current);
      if (!previous) continue;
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

const seriesKeyOf = (entry: WatchedAlert): string =>
  `${entry.route.endpoint}\u0000${entry.route.symbol}\u0000${entry.alert.interval}`;
