import {
  useMemo,
  useState,
  type Dispatch,
  type KeyboardEvent,
  type SetStateAction,
} from 'react';
import { Pause, Pencil, Play, Trash2, X } from 'lucide-react';

import { Skeleton } from '@/components/ui/skeleton';

import {
  formatChartAlertConditions,
  formatChartAlertName,
  formatChartAlertNotificationSummary,
  isChartAlertExpired,
  type ChartAlert,
  type ChartAlertLogEntry,
} from '../lib/chart-alerts';
import { WbIcon } from './widgetbar-icon';

/** Which half of the alerts page is showing. */
export type WidgetbarAlertsTab = 'alerts' | 'log';

// TV's "palm" empty-state illustration for the alerts log (120x120).
const WbLogEmptyIcon = () => (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    viewBox="0 0 120 120"
    width="120"
    height="120"
    aria-hidden="true"
  >
    <path
      fill="currentColor"
      fillRule="evenodd"
      d="M57.06 19.1C53.76 14.12 48.49 12 45 12h-2v8.85a14.02 14.02 0 0 0-8.83-.22 16.5 16.5 0 0 0-7.7 5.09l-1.67 2 2.36 1.1 10.38 4.82a20.06 20.06 0 0 0-7.03 5.03 16.18 16.18 0 0 0-4.16 13.04 19.17 19.17 0 0 0 1.88 6.22l1.19 2.12 1.84-1.5 10.7-8.68C35.7 69.32 35.03 88.94 35 105H22v4h80v-4H89.79l-2.1-7H94v-4H64.24l-5.45-10.9-3.58 1.8 6 12 .55 1.1h3.55l-2.1 7H50l-.05-6.25c-.13-15.82-.26-31.57 4.03-46.48l4.12 12.36.7 2.1 2.02-.9c2.77-1.25 4.8-2.9 6.16-4.89A11.83 11.83 0 0 0 69 54.57c.1-2.8-.65-5.62-1.75-8.18l.34.07 12 2.5 2.41.5V47c0-2.48-.55-6.18-2.4-9.42a12.66 12.66 0 0 0-10.45-6.57c-3.97-.31-7 .66-9.25 1.9.66-5.87-.59-10.43-2.84-13.82ZM44.57 42.57c.63-1.58 1.3-3.15 2.02-4.73l-3.77-1.75c-2.8.68-6.44 2-9.33 5.23a12.19 12.19 0 0 0-3.16 9.9c.1.95.3 1.8.51 2.5l13.73-11.15Zm16.57 18.53L56.1 45.96l.07-.17.01.01.52-1.34.1-.25 5.48 1.14c1.66 2.9 2.83 6.17 2.73 9.08a7.83 7.83 0 0 1-1.32 4.25 9.02 9.02 0 0 1-2.54 2.43ZM45.6 32.98a21 21 0 0 1-2.46-7.73 10.22 10.22 0 0 0-7.82-.8 12.23 12.23 0 0 0-3.82 1.97l14.1 6.56ZM39 105c.06-19.41 1.02-43.35 11.38-65.81l2.83 3.23c-7.6 18.14-7.43 37.72-7.26 56.42L46 105h-7Zm29.4-62.46-10.2-2.13c.2-.6.38-1.2.54-1.77 1.95-1.68 4.9-4.05 10.1-3.65a8.67 8.67 0 0 1 7.29 4.57c.9 1.57 1.4 3.34 1.66 4.94l-9.38-1.96ZM54.75 38.1l-3.53-4.03A17 17 0 0 1 47 22.86v-6.55c2.15.61 4.84 2.16 6.73 5 2.2 3.3 3.47 8.63 1 16.78ZM85.6 105l-2.1-7H69.5l-2.1 7H85.6Z"
    />
  </svg>
);

// TV's "create alerts" empty-state illustration (120x120), recolored via currentColor.
const WbAlertsEmptyIcon = () => (
  <svg
    xmlns="http://www.w3.org/2000/svg"
    viewBox="0 0 120 120"
    width="120"
    height="120"
    aria-hidden="true"
  >
    <path
      fill="currentColor"
      d="M37.34 17 16 36.02 18.66 39 40 20 37.34 17ZM25 64a35 35 0 1 1 70 0h4a39 39 0 1 0-39 39v-4a35 35 0 0 1-35-35ZM104 36.02 82.66 17 80 19.99 101.34 39l2.66-2.98Z"
    />
    <path
      fill="currentColor"
      d="M62 43v25H43v-4h15V43h4ZM84 107V91H68v-4h16V71h4v16h16v4H88v16h-4Z"
    />
  </svg>
);

type AlertSort = 'newest' | 'oldest' | 'name';
type AlertStatus = 'active' | 'paused' | 'expired' | 'triggered' | 'unmonitored';

const ALERT_SORTS: readonly { value: AlertSort; label: string }[] = [
  { value: 'newest', label: 'Newest first' },
  { value: 'oldest', label: 'Oldest first' },
  { value: 'name', label: 'Name' },
];

const ALERT_STATUS_LABELS: Readonly<Record<AlertStatus, string>> = {
  active: 'Active',
  paused: 'Paused',
  expired: 'Expired',
  triggered: 'Triggered',
  unmonitored: 'Unmonitored',
};

const ALERT_DATE_FORMATTER = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
  hour: 'numeric',
  minute: '2-digit',
});

const getAlertStatus = (alert: ChartAlert, now: number, monitored: boolean): AlertStatus => {
  if (isChartAlertExpired(alert.expiresAt, now)) return 'expired';
  if (alert.paused) return 'paused';
  if (alert.trigger === 'once' && alert.triggerCount > 0) return 'triggered';
  if (!monitored) return 'unmonitored';
  return 'active';
};

const getAlertExpiryLabel = (alert: ChartAlert, now: number): string => {
  if (alert.expiresAt === null) return 'No expiration';
  const prefix = isChartAlertExpired(alert.expiresAt, now) ? 'Expired' : 'Expires';
  return `${prefix} ${ALERT_DATE_FORMATTER.format(alert.expiresAt)}`;
};

const getAlertTriggerLabel = (alert: ChartAlert): string =>
  alert.trigger === 'once' ? 'Once only' : 'Every time';

interface AlertRowView {
  readonly alert: ChartAlert;
  readonly name: string;
  readonly condition: string;
  readonly status: AlertStatus;
  readonly expiry: string;
  readonly trigger: string;
  readonly notifications: string;
  readonly searchText: string;
}

interface WidgetbarAlertsPageProps {
  alerts: readonly ChartAlert[];
  logs: readonly ChartAlertLogEntry[];
  /** False until the saved alerts have been read back for the signed-in account. */
  hydrated: boolean;
  monitoredAlertIds: ReadonlySet<string>;
  persistenceError: string | null;
  onCreateAlert: () => void;
  onEditAlert: (alert: ChartAlert) => void;
  onTogglePaused: (id: string) => void;
  onDeleteAlert: (id: string) => void;
  onClearLogs: () => void;
  widgetbarAlertsTab: WidgetbarAlertsTab;
  setWidgetbarAlertsTab: Dispatch<SetStateAction<WidgetbarAlertsTab>>;
}

const ALERT_SKELETON_ROWS = [0, 1, 2, 3, 4];

/** Alert rows in their own geometry — a title line over a condition line. */
const WidgetbarAlertsSkeleton = () => (
  <div className="wb-alerts-skeleton" aria-busy="true">
    {ALERT_SKELETON_ROWS.map((row) => (
      <div className="wb-alerts-skeleton-row" key={row}>
        <Skeleton variant="text" width={row % 2 === 0 ? 132 : 108} height={11} />
        <Skeleton variant="text" width={row % 2 === 0 ? 176 : 148} height={11} />
      </div>
    ))}
    <span className="sr-only" role="status">
      Loading alerts
    </span>
  </div>
);

/**
 * The widget bar's alerts page: TradingView's Alerts/Log segmented control, the toolbar
 * for whichever half is showing, local list search/sort controls, and saved alert/log rows.
 * Alert mutations remain parent-owned; only ephemeral view preferences live here.
 */
export function WidgetbarAlertsPage({
  alerts,
  logs,
  hydrated,
  monitoredAlertIds,
  persistenceError,
  onCreateAlert,
  onEditAlert,
  onTogglePaused,
  onDeleteAlert,
  onClearLogs,
  widgetbarAlertsTab,
  setWidgetbarAlertsTab,
}: WidgetbarAlertsPageProps) {
  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [sort, setSort] = useState<AlertSort>('newest');
  const currentSortIndex = ALERT_SORTS.findIndex((option) => option.value === sort);
  const currentSort = ALERT_SORTS[currentSortIndex] ?? ALERT_SORTS[0];
  const nextSort = ALERT_SORTS[(currentSortIndex + 1) % ALERT_SORTS.length] ?? ALERT_SORTS[0];

  const visibleAlerts = useMemo(() => {
    const now = Date.now();
    const query = searchQuery.trim().toLocaleLowerCase();
    const rows: AlertRowView[] = alerts.map((alert) => {
      const sources = alert.conditions.map((condition) => condition.source);
      const name = formatChartAlertName(alert, sources);
      const condition = formatChartAlertConditions(alert.conditions, sources);
      const status = getAlertStatus(alert, now, monitoredAlertIds.has(alert.id));
      const expiry = getAlertExpiryLabel(alert, now);
      const trigger = getAlertTriggerLabel(alert);
      const delivery = formatChartAlertNotificationSummary(alert.notifications);
      return {
        alert,
        name,
        condition,
        status,
        expiry,
        trigger,
        notifications: delivery,
        searchText: [
          name,
          alert.symbol,
          alert.exchange,
          alert.interval,
          condition,
          ALERT_STATUS_LABELS[status],
          expiry,
          trigger,
          delivery,
        ]
          .join(' ')
          .toLocaleLowerCase(),
      };
    });
    const filtered =
      query.length === 0 ? rows : rows.filter((row) => row.searchText.includes(query));

    return filtered.sort((left, right) => {
      if (sort === 'name') {
        return left.name.localeCompare(right.name) || left.alert.id.localeCompare(right.alert.id);
      }
      const direction = sort === 'newest' ? -1 : 1;
      return (
        (left.alert.createdAt - right.alert.createdAt) * direction ||
        left.alert.id.localeCompare(right.alert.id)
      );
    });
  }, [alerts, monitoredAlertIds, searchQuery, sort]);

  const sortedLogs = useMemo(
    () =>
      [...logs].sort(
        (left, right) => right.triggeredAt - left.triggeredAt || left.id.localeCompare(right.id),
      ),
    [logs],
  );

  const cycleSort = () => {
    setSort((current) => {
      const index = ALERT_SORTS.findIndex((option) => option.value === current);
      return ALERT_SORTS[(index + 1) % ALERT_SORTS.length]?.value ?? 'newest';
    });
  };

  const closeSearch = () => {
    setSearchQuery('');
    setSearchOpen(false);
  };

  const handleTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    const nextTab =
      event.key === 'ArrowRight' || event.key === 'End'
        ? 'log'
        : event.key === 'ArrowLeft' || event.key === 'Home'
          ? 'alerts'
          : null;
    if (!nextTab) return;

    event.preventDefault();
    setWidgetbarAlertsTab(nextTab);
    requestAnimationFrame(() => document.getElementById(`wb-alerts-tab-${nextTab}`)?.focus());
  };

  return (
    <div className="wb-page wb-page-alerts">
      <div className="wb-segmented" role="tablist" aria-label="Alerts sections">
        <button
          type="button"
          role="tab"
          id="wb-alerts-tab-alerts"
          aria-controls="wb-alerts-panel"
          aria-selected={widgetbarAlertsTab === 'alerts'}
          className="wb-segment"
          data-checked={widgetbarAlertsTab === 'alerts' ? 'true' : 'false'}
          onClick={() => setWidgetbarAlertsTab('alerts')}
          onKeyDown={handleTabKeyDown}
          tabIndex={widgetbarAlertsTab === 'alerts' ? 0 : -1}
        >
          Alerts
        </button>
        <button
          type="button"
          role="tab"
          id="wb-alerts-tab-log"
          aria-controls="wb-alerts-panel"
          aria-selected={widgetbarAlertsTab === 'log'}
          className="wb-segment"
          data-checked={widgetbarAlertsTab === 'log' ? 'true' : 'false'}
          onClick={() => setWidgetbarAlertsTab('log')}
          onKeyDown={handleTabKeyDown}
          tabIndex={widgetbarAlertsTab === 'log' ? 0 : -1}
        >
          Log
        </button>
      </div>
      {widgetbarAlertsTab === 'alerts' ? (
        <div className="wb-toolbar">
          <button
            type="button"
            className="wb-icon-button"
            aria-label="Create alert"
            title="Create alert"
            onClick={onCreateAlert}
          >
            <WbIcon name="al-plus" />
          </button>
          <span className="wb-header-spacer" />
          <button
            type="button"
            className="wb-icon-button"
            aria-label={searchOpen ? 'Close alert search' : 'Search alerts'}
            aria-controls="wb-alert-search"
            aria-expanded={searchOpen}
            aria-pressed={searchOpen}
            title={searchOpen ? 'Close search' : 'Search alerts'}
            onClick={() => (searchOpen ? closeSearch() : setSearchOpen(true))}
          >
            <WbIcon name="al-search" />
          </button>
          <button
            type="button"
            className="wb-icon-button"
            aria-label={`Sort alerts: ${currentSort.label}. Change to ${nextSort.label}`}
            title={`Sort: ${currentSort.label}`}
            data-sort={sort}
            onClick={cycleSort}
          >
            <WbIcon name="al-sort" />
          </button>
          <button
            type="button"
            className="wb-icon-button"
            aria-label="Alert settings are configured per alert"
            title="Alert settings are configured per alert"
            disabled
          >
            <WbIcon name="wl-dots" />
          </button>
        </div>
      ) : (
        <div className="wb-toolbar">
          <button
            type="button"
            className="wb-icon-button"
            aria-label="Clear alert log"
            title="Clear alert log"
            disabled={logs.length === 0}
            onClick={onClearLogs}
          >
            <WbIcon name="al-clear" />
          </button>
          <span className="wb-header-spacer" />
          <button
            type="button"
            className="wb-icon-button"
            aria-label="Log settings unavailable"
            title="Log settings unavailable"
            disabled
          >
            <WbIcon name="wl-dots" />
          </button>
        </div>
      )}
      {widgetbarAlertsTab === 'alerts' && searchOpen ? (
        <div className="wb-alert-search" id="wb-alert-search" role="search">
          <input
            className="wb-alert-search-input"
            type="search"
            value={searchQuery}
            placeholder="Search alerts"
            aria-label="Search saved alerts"
            autoFocus
            onChange={(event) => setSearchQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') closeSearch();
            }}
          />
          <button
            type="button"
            className="wb-alert-search-clear"
            aria-label={searchQuery ? 'Clear alert search' : 'Close alert search'}
            title={searchQuery ? 'Clear search' : 'Close search'}
            onClick={() => (searchQuery ? setSearchQuery('') : closeSearch())}
          >
            <X aria-hidden="true" />
          </button>
        </div>
      ) : null}
      {persistenceError ? (
        <div className="wb-alert-storage-error" role="alert">
          {persistenceError}
        </div>
      ) : null}
      <div
        className="wb-scroll"
        id="wb-alerts-panel"
        role="tabpanel"
        aria-labelledby={`wb-alerts-tab-${widgetbarAlertsTab}`}
      >
        {!hydrated ? (
          // Saved alerts are read back per account, so this waits on the session as
          // well as on storage. Showing the empty state meanwhile would tell the
          // reader they have no alerts — a claim the code has not earned yet
          // (design/DESIGN.md § States).
          <WidgetbarAlertsSkeleton />
        ) : widgetbarAlertsTab === 'alerts' ? (
          alerts.length === 0 ? (
            <div className="wb-empty-state">
              <span className="wb-empty-icon">
                <WbAlertsEmptyIcon />
              </span>
              <p className="wb-empty-text">
                Alerts notify you instantly when your conditions are met. Create one to get started.
              </p>
              <button type="button" className="wb-primary-button" onClick={onCreateAlert}>
                Create alert
              </button>
            </div>
          ) : visibleAlerts.length === 0 ? (
            <div className="wb-alerts-no-results" role="status">
              No alerts match “{searchQuery.trim()}”.
            </div>
          ) : (
            <div className="wb-alert-list" aria-label="Saved alerts">
              {visibleAlerts.map(
                ({ alert, name, condition, status, expiry, trigger, notifications: delivery }) => (
                  <article
                    key={alert.id}
                    className="wb-alert-row"
                    data-status={status}
                    aria-label={`${name}, ${ALERT_STATUS_LABELS[status]}`}
                  >
                    <div className="wb-alert-row-header">
                      <span className="wb-alert-status" data-status={status}>
                        <span className="wb-alert-status-dot" aria-hidden="true" />
                        {ALERT_STATUS_LABELS[status]}
                      </span>
                      <span className="wb-alert-symbol">{alert.symbol}</span>
                    </div>
                    <strong className="wb-alert-name">{name}</strong>
                    <p className="wb-alert-condition">{condition}</p>
                    <div className="wb-alert-meta">
                      <span>{trigger}</span>
                      <span>{expiry}</span>
                      <span>
                        {alert.triggerCount} {alert.triggerCount === 1 ? 'trigger' : 'triggers'}
                      </span>
                    </div>
                    <span className="wb-alert-notifications">{delivery}</span>
                    {status === 'unmonitored' ? (
                      <span className="wb-alert-monitoring-note">
                        Open {alert.symbol} · {alert.interval} with this source to monitor it.
                      </span>
                    ) : null}
                    <div className="wb-alert-actions" aria-label={`Actions for ${name}`}>
                      <button
                        type="button"
                        className="wb-icon-button wb-alert-action"
                        aria-label={`${alert.paused ? 'Resume' : 'Pause'} ${name}`}
                        title={alert.paused ? 'Resume' : 'Pause'}
                        disabled={
                          status === 'expired' ||
                          status === 'triggered' ||
                          status === 'unmonitored'
                        }
                        onClick={() => onTogglePaused(alert.id)}
                      >
                        {alert.paused ? <Play aria-hidden="true" /> : <Pause aria-hidden="true" />}
                      </button>
                      <button
                        type="button"
                        className="wb-icon-button wb-alert-action"
                        aria-label={`Edit ${name}`}
                        title="Edit"
                        onClick={() => onEditAlert(alert)}
                      >
                        <Pencil aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        className="wb-icon-button wb-alert-action wb-alert-action-delete"
                        aria-label={`Delete ${name}`}
                        title="Delete"
                        onClick={() => onDeleteAlert(alert.id)}
                      >
                        <Trash2 aria-hidden="true" />
                      </button>
                    </div>
                  </article>
                ),
              )}
            </div>
          )
        ) : sortedLogs.length === 0 ? (
          <div className="wb-empty-state">
            <span className="wb-empty-icon">
              <WbLogEmptyIcon />
            </span>
            <p className="wb-empty-text">
              No alerts triggered yet! You will see a list here when they do.
            </p>
          </div>
        ) : (
          <div className="wb-alert-log-list" aria-label="Alert trigger log">
            {sortedLogs.map((entry) => (
              <article key={entry.id} className="wb-alert-log-row">
                <div className="wb-alert-log-header">
                  <strong className="wb-alert-log-name">{entry.alertName}</strong>
                  <time
                    className="wb-alert-log-time"
                    dateTime={new Date(entry.triggeredAt).toISOString()}
                  >
                    {ALERT_DATE_FORMATTER.format(entry.triggeredAt)}
                  </time>
                </div>
                <span className="wb-alert-log-symbol">{entry.symbol}</span>
                <p className="wb-alert-log-condition">{entry.conditionSummary}</p>
                {entry.message ? <p className="wb-alert-log-message">{entry.message}</p> : null}
              </article>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
