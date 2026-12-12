'use client';

import { useEffect, useId, useMemo, useRef, useState, type FormEvent, type Ref } from 'react';
import { ArrowLeft, ChevronRight, Plus, RotateCcw, Trash2, X } from 'lucide-react';

import { NumberInput } from '@/components/ui/number-input';
import {
  CHART_ALERT_MAX_CONDITIONS,
  CHART_ALERT_OPERATOR_OPTIONS,
  buildDefaultChartAlertName,
  canEmailChartAlertConditions,
  createDefaultChartAlertDraft,
  formatChartAlertConditions,
  formatChartAlertNotificationSummary,
  resolveChartAlertExpiry,
  type ChartAlert,
  type ChartAlertComparator,
  type ChartAlertCondition,
  type ChartAlertDraft,
  type ChartAlertExpirationPreset,
  type ChartAlertNotifications,
  type ChartAlertOperator,
  type ChartAlertSchedule,
  type ChartAlertSource,
  type ChartAlertTrigger,
  type ChartAlertWeekday,
} from '@/features/chart/lib/chart-alerts';
import { getChartAlertLineValueKey } from '@/features/chart/lib/chart-alert-lines';
import {
  getAlertLineComparators,
  type DrawingAlertLineOption,
} from '@/features/chart/lib/drawing-alert-lines';
import { getSymbolVenue, isDerivedVenue } from '@/features/chart/lib/symbol-venue';
import { useDismissLayer } from '@/lib/useDismissLayer';

const VALUE_COMPARATOR = '$value';
const NO_LINES: readonly DrawingAlertLineOption[] = [];

/** Why email cannot be sent for this alert, or null when it can (services/alerts' limits). */
const getEmailUnavailableReason = (
  draft: Pick<ChartAlertDraft, 'symbol' | 'conditions'>,
): string | null => {
  if (isDerivedVenue(getSymbolVenue(draft.symbol))) {
    return 'Email is not available for ratio and market breadth charts.';
  }
  if (canEmailChartAlertConditions(draft.conditions)) return null;
  // The email service does not compute drawn lines yet (docs/plans/line-alerts.md, part C).
  return getAlertLineComparators(draft.conditions).length > 0
    ? 'Email is not available yet for alerts on drawn lines.'
    : 'Email works for price and volume conditions. This alert reads an indicator.';
};
const DEFAULT_INTERVAL = '1D';
const ONE_DAY_MS = 24 * 60 * 60 * 1_000;

const COMPARISON_OPERATORS = new Set<ChartAlertOperator>([
  'crossing',
  'crossing-up',
  'crossing-down',
  'greater-than',
  'less-than',
]);
const CHANNEL_OPERATORS = new Set<ChartAlertOperator>([
  'entering-channel',
  'exiting-channel',
  'inside-channel',
  'outside-channel',
]);

const EXPIRATION_OPTIONS: readonly {
  value: ChartAlertExpirationPreset;
  label: string;
}[] = [
  { value: 'open-ended', label: 'Open-ended' },
  { value: 'end-of-day', label: 'End of day' },
  { value: 'one-week', label: '1 week' },
  { value: 'one-month', label: '1 month' },
  { value: 'custom', label: 'Custom date' },
];

const TRIGGER_OPTIONS: readonly { value: ChartAlertTrigger; label: string }[] = [
  { value: 'once', label: 'Once only' },
  { value: 'every-time', label: 'Every time' },
];

const PLACEHOLDER_GROUPS = [
  {
    label: 'General',
    options: [
      { label: 'Ticker', value: '{{ticker}}' },
      { label: 'Exchange', value: '{{exchange}}' },
      { label: 'Interval', value: '{{interval}}' },
      { label: 'Time', value: '{{time}}' },
    ],
  },
  {
    label: 'Symbol data',
    options: [
      { label: 'Open', value: '{{open}}' },
      { label: 'High', value: '{{high}}' },
      { label: 'Low', value: '{{low}}' },
      { label: 'Close', value: '{{close}}' },
      { label: 'Volume', value: '{{volume}}' },
    ],
  },
  {
    label: 'Currency',
    options: [{ label: 'Currency', value: '{{currency}}' }],
  },
] as const;

const WEEKDAYS: readonly { value: ChartAlertWeekday; short: string; label: string }[] = [
  { value: 1, short: 'M', label: 'Monday' },
  { value: 2, short: 'T', label: 'Tuesday' },
  { value: 3, short: 'W', label: 'Wednesday' },
  { value: 4, short: 'T', label: 'Thursday' },
  { value: 5, short: 'F', label: 'Friday' },
  { value: 6, short: 'S', label: 'Saturday' },
  { value: 0, short: 'S', label: 'Sunday' },
];

type DialogScreen = 'main' | 'add-condition' | 'message' | 'notifications';
type SchedulePreset = 'always' | 'weekdays' | 'working-hours' | 'custom';

interface MessageDraft {
  name: string;
  message: string;
}

interface NotificationsDraft {
  notifications: ChartAlertNotifications;
  schedule: ChartAlertSchedule;
  schedulePreset: SchedulePreset;
}

export interface ChartAlertSymbolMetadata {
  symbol: string;
  exchange?: string;
  interval?: string;
  currency?: string;
}

export interface ChartAlertDialogProps {
  currentSymbol: ChartAlertSymbolMetadata;
  currentPrice: number;
  sources: readonly ChartAlertSource[];
  existingAlert?: ChartAlert | null;
  /** The pane's drawn lines, offered as comparators. */
  lines?: readonly DrawingAlertLineOption[];
  /** A new alert opened from a line starts as Price Crossing that line. */
  initialLine?: DrawingAlertLineOption | null;
  onSave: (draft: ChartAlertDraft) => void | Promise<void>;
  onClose: () => void;
}

interface ConditionEditorProps {
  condition: ChartAlertCondition;
  currentPrice: number;
  label: string;
  lines: readonly DrawingAlertLineOption[];
  sources: readonly ChartAlertSource[];
  sourceRef?: Ref<HTMLSelectElement>;
  onChange: (condition: ChartAlertCondition) => void;
}

interface ComparatorEditorProps {
  comparator: ChartAlertComparator;
  label: string;
  lines: readonly DrawingAlertLineOption[];
  sourceId: string;
  sources: readonly ChartAlertSource[];
  onChange: (comparator: ChartAlertComparator) => void;
}

const isComparisonOperator = (
  operator: ChartAlertOperator,
): operator is Extract<
  ChartAlertOperator,
  'crossing' | 'crossing-up' | 'crossing-down' | 'greater-than' | 'less-than'
> => COMPARISON_OPERATORS.has(operator);

const isChannelOperator = (
  operator: ChartAlertOperator,
): operator is Extract<
  ChartAlertOperator,
  'entering-channel' | 'exiting-channel' | 'inside-channel' | 'outside-channel'
> => CHANNEL_OPERATORS.has(operator);

const defaultValueForSource = (source: ChartAlertSource, currentPrice: number): number =>
  source.kind === 'price' && Number.isFinite(currentPrice) ? currentPrice : 0;

const createCondition = (
  source: ChartAlertSource,
  operator: ChartAlertOperator,
  currentPrice: number,
): ChartAlertCondition => {
  const value = defaultValueForSource(source, currentPrice);

  if (isComparisonOperator(operator)) {
    return {
      kind: 'comparison',
      source,
      operator,
      comparator: { kind: 'value', value },
    };
  }

  if (isChannelOperator(operator)) {
    const spread = Math.max(Math.abs(value) * 0.01, 1);
    return {
      kind: 'channel',
      source,
      operator,
      lower: { kind: 'value', value: value - spread },
      upper: { kind: 'value', value: value + spread },
    };
  }

  return {
    kind: 'movement',
    source,
    operator,
    amount: 1,
  };
};

const changeConditionOperator = (
  condition: ChartAlertCondition,
  operator: ChartAlertOperator,
  currentPrice: number,
): ChartAlertCondition => {
  if (condition.kind === 'comparison' && isComparisonOperator(operator)) {
    return { ...condition, operator };
  }
  if (condition.kind === 'channel' && isChannelOperator(operator)) {
    return { ...condition, operator };
  }
  if (
    condition.kind === 'movement' &&
    !isComparisonOperator(operator) &&
    !isChannelOperator(operator)
  ) {
    return { ...condition, operator };
  }
  return createCondition(condition.source, operator, currentPrice);
};

const changeConditionSource = (
  condition: ChartAlertCondition,
  source: ChartAlertSource,
  currentPrice: number,
): ChartAlertCondition => {
  const fallback: ChartAlertComparator = {
    kind: 'value',
    value: defaultValueForSource(source, currentPrice),
  };

  if (condition.kind === 'comparison') {
    return {
      ...condition,
      source,
      comparator:
        condition.comparator.kind === 'source' && condition.comparator.sourceId === source.id
          ? fallback
          : condition.comparator,
    };
  }
  if (condition.kind === 'channel') {
    return {
      ...condition,
      source,
      lower:
        condition.lower.kind === 'source' && condition.lower.sourceId === source.id
          ? fallback
          : condition.lower,
      upper:
        condition.upper.kind === 'source' && condition.upper.sourceId === source.id
          ? fallback
          : condition.upper,
    };
  }
  return { ...condition, source };
};

const copyAlertToDraft = (alert: ChartAlert): ChartAlertDraft => ({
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
});

const createInitialDraft = (
  currentSymbol: ChartAlertSymbolMetadata,
  currentPrice: number,
  sources: readonly ChartAlertSource[],
  existingAlert?: ChartAlert | null,
  initialLine?: DrawingAlertLineOption | null,
): ChartAlertDraft => {
  if (existingAlert) return copyAlertToDraft(existingAlert);

  const source = sources[0] ?? { id: 'price', label: 'Price', kind: 'price' as const };
  const draft = createDefaultChartAlertDraft({
    source,
    currentValue: currentPrice,
    symbol: currentSymbol.symbol,
    exchange: currentSymbol.exchange ?? '',
    interval: currentSymbol.interval ?? DEFAULT_INTERVAL,
    currency: currentSymbol.currency ?? '',
  });
  if (!initialLine) return draft;

  const conditions: ChartAlertCondition[] = [
    { kind: 'comparison', source, operator: 'crossing', comparator: initialLine.comparator },
  ];
  return {
    ...draft,
    conditions,
    name: buildDefaultChartAlertName({ symbol: draft.symbol, conditions }, sources),
    message: `{{ticker}} ${formatChartAlertConditions(conditions, sources)}`,
  };
};

const mergeConditionSources = (
  sources: readonly ChartAlertSource[],
  conditions: readonly ChartAlertCondition[],
): readonly ChartAlertSource[] => {
  const merged = new Map(sources.map((source) => [source.id, source]));
  for (const condition of conditions) {
    if (!merged.has(condition.source.id)) merged.set(condition.source.id, condition.source);
  }
  return [...merged.values()];
};

const isValidHttpsWebhook = (value: string): boolean => {
  if (value.length > 2_048) return false;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.username === '' && url.password === '';
  } catch {
    return false;
  }
};

const validateComparator = (
  comparator: ChartAlertComparator,
  sourceId: string,
  sources: readonly ChartAlertSource[],
): string | null => {
  if (comparator.kind === 'value') {
    return Number.isFinite(comparator.value) ? null : 'Enter a valid numeric value.';
  }
  // A drawn line carries its own points; the chart keeps them current.
  if (comparator.kind === 'drawing') return null;
  if (comparator.sourceId === sourceId) return 'Choose a different comparison source.';
  return sources.some((source) => source.id === comparator.sourceId)
    ? null
    : 'Choose an available comparison source.';
};

const validateCondition = (
  condition: ChartAlertCondition,
  sources: readonly ChartAlertSource[],
): string | null => {
  if (!sources.some((source) => source.id === condition.source.id)) {
    return 'Choose an available alert source.';
  }

  if (condition.kind === 'comparison') {
    return validateComparator(condition.comparator, condition.source.id, sources);
  }
  if (condition.kind === 'channel') {
    const lowerError = validateComparator(condition.lower, condition.source.id, sources);
    if (lowerError) return `Lower boundary: ${lowerError}`;
    const upperError = validateComparator(condition.upper, condition.source.id, sources);
    if (upperError) return `Upper boundary: ${upperError}`;
    if (
      condition.lower.kind === 'value' &&
      condition.upper.kind === 'value' &&
      condition.lower.value >= condition.upper.value
    ) {
      return 'The upper channel boundary must be greater than the lower boundary.';
    }
    if (
      condition.lower.kind === 'source' &&
      condition.upper.kind === 'source' &&
      condition.lower.sourceId === condition.upper.sourceId
    ) {
      return 'Choose different series for the lower and upper channel boundaries.';
    }
    return null;
  }
  return Number.isFinite(condition.amount) && condition.amount > 0
    ? null
    : 'Movement must be greater than zero.';
};

const validateDraft = (
  draft: ChartAlertDraft,
  sources: readonly ChartAlertSource[],
): string | null => {
  if (draft.conditions.length === 0) return 'Add at least one condition.';
  if (draft.conditions.length > CHART_ALERT_MAX_CONDITIONS) {
    return `Use no more than ${CHART_ALERT_MAX_CONDITIONS} conditions.`;
  }
  for (let index = 0; index < draft.conditions.length; index += 1) {
    const conditionError = validateCondition(draft.conditions[index], sources);
    if (conditionError) return `Condition ${index + 1}: ${conditionError}`;
  }
  if (!draft.name.trim()) return 'Enter an alert name.';
  if (draft.name.length > 240) return 'Alert name must be 240 characters or fewer.';
  if (draft.message.length > 10_000) return 'Alert message must be 10,000 characters or fewer.';
  if (draft.expiration !== 'open-ended') {
    if (
      draft.expiresAt === null ||
      !Number.isFinite(draft.expiresAt) ||
      draft.expiresAt <= Date.now()
    ) {
      return 'Choose an expiration time in the future.';
    }
  }
  if (draft.schedule.kind === 'weekly' && draft.schedule.days.length === 0) {
    return 'Choose at least one notification day.';
  }
  const webhookUrl = draft.notifications.webhookUrl?.trim();
  if (webhookUrl && !isValidHttpsWebhook(webhookUrl)) {
    return 'Webhook URL must be a valid HTTPS address without embedded credentials.';
  }
  return null;
};

const formatDateTimeLocal = (timestamp: number | null): string => {
  if (timestamp === null || !Number.isFinite(timestamp)) return '';
  const date = new Date(timestamp);
  if (!Number.isFinite(date.getTime())) return '';
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 16);
};

const parseDateTimeLocal = (value: string): number => {
  if (!value) return Number.NaN;
  const timestamp = new Date(value).getTime();
  return Number.isFinite(timestamp) ? timestamp : Number.NaN;
};

const minuteToTime = (minute: number): string => {
  const bounded = Math.min(1_439, Math.max(0, Math.trunc(minute)));
  return `${String(Math.floor(bounded / 60)).padStart(2, '0')}:${String(bounded % 60).padStart(2, '0')}`;
};

const timeToMinute = (value: string): number => {
  const [hours, minutes] = value.split(':').map(Number);
  if (!Number.isInteger(hours) || !Number.isInteger(minutes)) return 0;
  return Math.min(1_439, Math.max(0, hours * 60 + minutes));
};

const getSchedulePreset = (schedule: ChartAlertSchedule): SchedulePreset => {
  if (schedule.kind === 'always') return 'always';
  const weekdayKey = [...schedule.days].sort((left, right) => left - right).join(',');
  if (weekdayKey === '1,2,3,4,5' && schedule.startMinute === schedule.endMinute) {
    return 'weekdays';
  }
  if (weekdayKey === '1,2,3,4,5' && schedule.startMinute === 540 && schedule.endMinute === 1_020) {
    return 'working-hours';
  }
  return 'custom';
};

const scheduleFromPreset = (
  preset: SchedulePreset,
  current: ChartAlertSchedule,
): ChartAlertSchedule => {
  if (preset === 'always') return { kind: 'always' };
  if (preset === 'weekdays') {
    return { kind: 'weekly', days: [1, 2, 3, 4, 5], startMinute: 0, endMinute: 0 };
  }
  if (preset === 'working-hours') {
    return { kind: 'weekly', days: [1, 2, 3, 4, 5], startMinute: 540, endMinute: 1_020 };
  }
  return current.kind === 'weekly'
    ? current
    : { kind: 'weekly', days: [1, 2, 3, 4, 5], startMinute: 540, endMinute: 1_020 };
};

const formatScheduleSummary = (schedule: ChartAlertSchedule): string => {
  const preset = getSchedulePreset(schedule);
  if (preset === 'always') return '24/7';
  if (preset === 'weekdays') return 'Weekdays';
  if (preset === 'working-hours') return 'Working hours';
  return 'Custom schedule';
};

function ComparatorEditor({
  comparator,
  label,
  lines,
  sourceId,
  sources,
  onChange,
}: ComparatorEditorProps) {
  const lineKey =
    comparator.kind === 'drawing'
      ? getChartAlertLineValueKey(comparator.drawingId, comparator.rail)
      : null;
  const selectedValue =
    comparator.kind === 'value'
      ? VALUE_COMPARATOR
      : comparator.kind === 'source'
        ? comparator.sourceId
        : getChartAlertLineValueKey(comparator.drawingId, comparator.rail);
  return (
    <div className="chart-alert-cmp">
      <select
        aria-label={`${label} type`}
        className="chart-alert-select"
        value={selectedValue}
        onChange={(event) => {
          const nextValue = event.target.value;
          const line = lines.find((option) => option.key === nextValue);
          if (line) {
            onChange(line.comparator);
            return;
          }
          if (nextValue === lineKey) return;
          onChange(
            nextValue === VALUE_COMPARATOR
              ? { kind: 'value', value: 0 }
              : { kind: 'source', sourceId: nextValue },
          );
        }}
      >
        <option value={VALUE_COMPARATOR}>Value</option>
        {comparator.kind === 'drawing' && lineKey && !lines.some((option) => option.key === lineKey) ? (
          <option value={lineKey}>{comparator.label}</option>
        ) : null}
        {sources
          .filter((source) => source.id !== sourceId)
          .map((source) => (
            <option key={source.id} value={source.id}>
              {source.label}
            </option>
          ))}
        {lines.map((line) => (
          <option key={line.key} value={line.key}>
            {line.label}
          </option>
        ))}
      </select>
      {comparator.kind === 'value' ? (
        <NumberInput
          aria-label={`${label} value`}
          className="chart-alert-input chart-alert-number"
          emptyValue={Number.NaN}
          inputMode="decimal"
          step="any"
          value={comparator.value}
          onValueChange={(value) => onChange({ kind: 'value', value })}
        />
      ) : null}
    </div>
  );
}

function ConditionEditor({
  condition,
  currentPrice,
  label,
  lines,
  sources,
  sourceRef,
  onChange,
}: ConditionEditorProps) {
  return (
    <div className="chart-alert-cond">
      <select
        aria-label={`${label} source`}
        className="chart-alert-select"
        ref={sourceRef}
        value={condition.source.id}
        onChange={(event) => {
          const source = sources.find((option) => option.id === event.target.value);
          if (source) onChange(changeConditionSource(condition, source, currentPrice));
        }}
      >
        {sources.map((source) => (
          <option key={source.id} value={source.id}>
            {source.label}
          </option>
        ))}
      </select>

      <select
        aria-label={`${label} operator`}
        className="chart-alert-select"
        value={condition.operator}
        onChange={(event) =>
          onChange(
            changeConditionOperator(
              condition,
              event.target.value as ChartAlertOperator,
              currentPrice,
            ),
          )
        }
      >
        {CHART_ALERT_OPERATOR_OPTIONS.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>

      {condition.kind === 'comparison' ? (
        <ComparatorEditor
          comparator={condition.comparator}
          label={`${label} comparator`}
          onChange={(comparator) => onChange({ ...condition, comparator })}
          lines={lines}
          sourceId={condition.source.id}
          sources={sources}
        />
      ) : null}

      {condition.kind === 'channel' ? (
        <div className="chart-alert-channel">
          <ComparatorEditor
            comparator={condition.lower}
            label={`${label} lower boundary`}
            onChange={(lower) => onChange({ ...condition, lower })}
            lines={lines}
            sourceId={condition.source.id}
            sources={sources}
          />
          <ComparatorEditor
            comparator={condition.upper}
            label={`${label} upper boundary`}
            onChange={(upper) => onChange({ ...condition, upper })}
            lines={lines}
            sourceId={condition.source.id}
            sources={sources}
          />
        </div>
      ) : null}

      {condition.kind === 'movement' ? (
        <label className="chart-alert-amount">
          <span>Movement</span>
          <span className="chart-alert-amount-control">
            <NumberInput
              aria-label={`${label} movement amount`}
              className="chart-alert-input chart-alert-number"
              emptyValue={Number.NaN}
              inputMode="decimal"
              min="0"
              step="any"
              value={condition.amount}
              onValueChange={(amount) => onChange({ ...condition, amount })}
            />
            {condition.operator.endsWith('-percent') ? (
              <span aria-hidden="true" className="chart-alert-unit">
                %
              </span>
            ) : null}
          </span>
        </label>
      ) : null}
    </div>
  );
}

export function ChartAlertDialog({
  currentSymbol,
  currentPrice,
  sources,
  existingAlert,
  lines = NO_LINES,
  initialLine = null,
  onSave,
  onClose,
}: ChartAlertDialogProps) {
  const titleId = useId();
  const errorId = useId();
  const customExpirationId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const mainFocusRef = useRef<HTMLSelectElement>(null);
  const addFocusRef = useRef<HTMLSelectElement>(null);
  const addConditionOpenerRef = useRef<HTMLButtonElement>(null);
  const messageFocusRef = useRef<HTMLInputElement>(null);
  const messageOpenerRef = useRef<HTMLButtonElement>(null);
  const messageTextareaRef = useRef<HTMLTextAreaElement>(null);
  const notificationFocusRef = useRef<HTMLInputElement>(null);
  const notificationOpenerRef = useRef<HTMLButtonElement>(null);
  const previousFocusRef = useRef<HTMLElement | null>(null);
  const returnScreenRef = useRef<Exclude<DialogScreen, 'main'>>('add-condition');
  const mountedRef = useRef(true);
  const [draft, setDraft] = useState<ChartAlertDraft>(() =>
    createInitialDraft(currentSymbol, currentPrice, sources, existingAlert, initialLine),
  );
  const [screen, setScreen] = useState<DialogScreen>('main');
  const [pendingCondition, setPendingCondition] = useState<ChartAlertCondition>(() =>
    createCondition(
      sources[0] ?? { id: 'price', label: 'Price', kind: 'price' },
      'crossing',
      currentPrice,
    ),
  );
  const [messageDraft, setMessageDraft] = useState<MessageDraft>(() => ({
    name: draft.name,
    message: draft.message,
  }));
  const [notificationsDraft, setNotificationsDraft] = useState<NotificationsDraft>(() => ({
    notifications: draft.notifications,
    schedule: draft.schedule,
    schedulePreset: getSchedulePreset(draft.schedule),
  }));
  const [error, setError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const availableSources = useMemo(
    () => mergeConditionSources(sources, draft.conditions),
    [draft.conditions, sources],
  );
  const emailUnavailableReason = getEmailUnavailableReason(draft);

  const closeDialog = () => {
    if (!isSaving) onClose();
  };

  const returnToMain = () => {
    setError(null);
    setScreen('main');
    requestAnimationFrame(() => {
      const opener =
        returnScreenRef.current === 'add-condition'
          ? addConditionOpenerRef.current
          : returnScreenRef.current === 'message'
            ? messageOpenerRef.current
            : notificationOpenerRef.current;
      opener?.focus();
    });
  };

  useDismissLayer({
    priority: 'modal',
    onEscape: (event) => {
      event.preventDefault();
      if (isSaving) return;
      if (screen === 'main') onClose();
      else returnToMain();
    },
    onOutsidePointer: (event) => {
      if (isSaving || dialogRef.current?.contains(event.target as Node)) return;
      event.preventDefault();
      onClose();
    },
  });

  useEffect(() => {
    mountedRef.current = true;
    previousFocusRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const focusFrame = requestAnimationFrame(() => mainFocusRef.current?.focus());

    const handleTab = (event: KeyboardEvent) => {
      if (event.key !== 'Tab') return;
      const dialog = dialogRef.current;
      if (!dialog) return;
      const focusable = Array.from(
        dialog.querySelectorAll<HTMLElement>(
          'button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [href], [tabindex]:not([tabindex="-1"])',
        ),
      ).filter((element) => element.getClientRects().length > 0);
      if (focusable.length === 0) return;

      const first = focusable[0];
      const last = focusable.at(-1)!;
      const activeElement = document.activeElement;
      if (event.shiftKey && (activeElement === first || !dialog.contains(activeElement))) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && (activeElement === last || !dialog.contains(activeElement))) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', handleTab, true);
    return () => {
      mountedRef.current = false;
      cancelAnimationFrame(focusFrame);
      document.removeEventListener('keydown', handleTab, true);
      const previousFocus = previousFocusRef.current;
      previousFocusRef.current = null;
      if (previousFocus?.isConnected) previousFocus.focus();
    };
  }, []);

  useEffect(() => {
    if (screen === 'add-condition') addFocusRef.current?.focus();
    if (screen === 'message') messageFocusRef.current?.focus();
    if (screen === 'notifications') notificationFocusRef.current?.focus();
  }, [screen]);

  const updateDraft = (updater: (current: ChartAlertDraft) => ChartAlertDraft) => {
    setError(null);
    setDraft(updater);
  };

  const updateCondition = (index: number, condition: ChartAlertCondition) => {
    updateDraft((current) => ({
      ...current,
      conditions: current.conditions.map((item, itemIndex) =>
        itemIndex === index ? condition : item,
      ),
    }));
  };

  const openScreen = (nextScreen: Exclude<DialogScreen, 'main'>) => {
    returnScreenRef.current = nextScreen;
    setError(null);
    if (nextScreen === 'add-condition') {
      const source = availableSources[0] ?? { id: 'price', label: 'Price', kind: 'price' as const };
      setPendingCondition(createCondition(source, 'crossing', currentPrice));
    }
    if (nextScreen === 'message') {
      setMessageDraft({ name: draft.name, message: draft.message });
    }
    if (nextScreen === 'notifications') {
      setNotificationsDraft({
        notifications: draft.notifications,
        schedule: draft.schedule,
        schedulePreset: getSchedulePreset(draft.schedule),
      });
    }
    setScreen(nextScreen);
  };

  const addCondition = () => {
    const conditionError = validateCondition(pendingCondition, availableSources);
    if (conditionError) {
      setError(conditionError);
      return;
    }
    if (draft.conditions.length >= CHART_ALERT_MAX_CONDITIONS) {
      setError(`Use no more than ${CHART_ALERT_MAX_CONDITIONS} conditions.`);
      return;
    }
    setDraft((current) => ({
      ...current,
      conditions: [...current.conditions, pendingCondition],
    }));
    returnToMain();
  };

  const applyMessage = () => {
    if (!messageDraft.name.trim()) {
      setError('Enter an alert name.');
      return;
    }
    if (messageDraft.name.length > 240) {
      setError('Alert name must be 240 characters or fewer.');
      return;
    }
    if (messageDraft.message.length > 10_000) {
      setError('Alert message must be 10,000 characters or fewer.');
      return;
    }
    setDraft((current) => ({
      ...current,
      name: messageDraft.name.trim(),
      message: messageDraft.message,
    }));
    returnToMain();
  };

  const applyNotifications = () => {
    const webhookUrl = notificationsDraft.notifications.webhookUrl?.trim() || null;
    if (webhookUrl && !isValidHttpsWebhook(webhookUrl)) {
      setError('Webhook URL must be a valid HTTPS address without embedded credentials.');
      return;
    }
    if (
      notificationsDraft.schedule.kind === 'weekly' &&
      notificationsDraft.schedule.days.length === 0
    ) {
      setError('Choose at least one notification day.');
      return;
    }
    setDraft((current) => ({
      ...current,
      schedule: notificationsDraft.schedule,
      notifications: { ...notificationsDraft.notifications, webhookUrl },
    }));
    returnToMain();
  };

  const insertPlaceholder = (placeholder: string) => {
    const textarea = messageTextareaRef.current;
    const start = textarea?.selectionStart ?? messageDraft.message.length;
    const end = textarea?.selectionEnd ?? start;
    const message =
      messageDraft.message.slice(0, start) + placeholder + messageDraft.message.slice(end);
    setMessageDraft((current) => ({ ...current, message }));
    requestAnimationFrame(() => {
      messageTextareaRef.current?.focus();
      messageTextareaRef.current?.setSelectionRange(
        start + placeholder.length,
        start + placeholder.length,
      );
    });
  };

  const resetMessage = () => {
    setMessageDraft({
      name: buildDefaultChartAlertName(
        { symbol: draft.symbol, conditions: draft.conditions },
        availableSources,
      ),
      message: `{{ticker}} ${formatChartAlertConditions(draft.conditions, availableSources)}`,
    });
    requestAnimationFrame(() => messageTextareaRef.current?.focus());
  };

  const handleAlertSave = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (isSaving) return;
    if (screen === 'add-condition') {
      addCondition();
      return;
    }
    if (screen === 'message') {
      applyMessage();
      return;
    }
    if (screen === 'notifications') {
      applyNotifications();
      return;
    }

    const draftError = validateDraft(draft, availableSources);
    if (draftError) {
      setError(draftError);
      return;
    }

    const normalizedDraft: ChartAlertDraft = {
      ...draft,
      name: draft.name.trim(),
      notifications: {
        ...draft.notifications,
        webhookUrl: draft.notifications.webhookUrl?.trim() || null,
        // The server cannot evaluate this alert, so it would never send the email.
        email: draft.notifications.email && getEmailUnavailableReason(draft) === null,
      },
    };
    setError(null);
    setIsSaving(true);
    try {
      await onSave(normalizedDraft);
      if (mountedRef.current) onClose();
    } catch (saveError) {
      if (!mountedRef.current) return;
      setError(saveError instanceof Error ? saveError.message : 'The alert could not be saved.');
      setIsSaving(false);
    }
  };

  const title =
    screen === 'add-condition'
      ? 'Add condition'
      : screen === 'message'
        ? 'Edit message'
        : screen === 'notifications'
          ? 'Notifications'
          : existingAlert
            ? 'Edit alert on'
            : 'Create alert on';

  return (
    <div className="chart-alert-backdrop">
      <div
        aria-busy={isSaving}
        aria-describedby={error ? errorId : undefined}
        aria-labelledby={titleId}
        aria-modal="true"
        className="chart-alert-dialog"
        data-screen={screen}
        ref={dialogRef}
        role="dialog"
      >
        <form className="chart-alert-form" onSubmit={handleAlertSave}>
          <header className="chart-alert-header">
            <div className="chart-alert-heading">
              {screen !== 'main' ? (
                <button
                  aria-label="Back to alert editor"
                  className="chart-alert-icon-btn"
                  disabled={isSaving}
                  onClick={returnToMain}
                  type="button"
                >
                  <ArrowLeft aria-hidden="true" size={19} strokeWidth={1.8} />
                </button>
              ) : null}
              <h2 id={titleId}>{title}</h2>
              {screen === 'main' ? (
                <span className="chart-alert-symbol" title={draft.symbol}>
                  {draft.symbol}
                </span>
              ) : null}
            </div>
            <button
              aria-label="Close alert editor"
              className="chart-alert-icon-btn"
              disabled={isSaving}
              onClick={closeDialog}
              type="button"
            >
              <X aria-hidden="true" size={20} strokeWidth={1.8} />
            </button>
          </header>

          <div className="chart-alert-body">
            {screen === 'main' ? (
              <>
                <section aria-labelledby={`${titleId}-condition`} className="chart-alert-section">
                  <h3 id={`${titleId}-condition`}>Condition</h3>
                  <div className="chart-alert-cond-list">
                    {draft.conditions.map((condition, index) => (
                      <div className="chart-alert-cond-item" key={`condition-${index}`}>
                        {index > 0 ? <span className="chart-alert-and">AND</span> : null}
                        <ConditionEditor
                          condition={condition}
                          currentPrice={currentPrice}
                          label={`Condition ${index + 1}`}
                          onChange={(nextCondition) => updateCondition(index, nextCondition)}
                          sourceRef={index === 0 ? mainFocusRef : undefined}
                          lines={lines}
                          sources={availableSources}
                        />
                        {index > 0 ? (
                          <button
                            aria-label={`Remove condition ${index + 1}`}
                            className="chart-alert-remove"
                            onClick={() =>
                              updateDraft((current) => ({
                                ...current,
                                conditions: current.conditions.filter(
                                  (_item, itemIndex) => itemIndex !== index,
                                ),
                              }))
                            }
                            type="button"
                          >
                            <Trash2 aria-hidden="true" size={17} strokeWidth={1.8} />
                          </button>
                        ) : null}
                      </div>
                    ))}
                  </div>
                  <button
                    className="chart-alert-add"
                    disabled={draft.conditions.length >= CHART_ALERT_MAX_CONDITIONS}
                    onClick={() => openScreen('add-condition')}
                    ref={addConditionOpenerRef}
                    type="button"
                  >
                    <Plus aria-hidden="true" size={16} strokeWidth={1.8} />
                    Add condition
                  </button>
                  <p className="chart-alert-hint">
                    Conditions are joined with AND. Add up to {CHART_ALERT_MAX_CONDITIONS}.
                  </p>
                </section>

                <section className="chart-alert-options" aria-label="Alert behavior">
                  <label className="chart-alert-row">
                    <span>Trigger</span>
                    <select
                      aria-label="Alert trigger"
                      className="chart-alert-row-control"
                      value={draft.trigger}
                      onChange={(event) =>
                        updateDraft((current) => ({
                          ...current,
                          trigger: event.target.value as ChartAlertTrigger,
                        }))
                      }
                    >
                      {TRIGGER_OPTIONS.map((option) => (
                        <option key={option.value} value={option.value}>
                          {option.label}
                        </option>
                      ))}
                    </select>
                  </label>
                  <p className="chart-alert-row-hint">
                    {draft.trigger === 'once'
                      ? 'Stops after the first trigger.'
                      : 'May trigger again, at most once per minute while true.'}
                  </p>

                  <label className="chart-alert-row">
                    <span>Expiration</span>
                    <select
                      aria-label="Alert expiration"
                      className="chart-alert-row-control"
                      value={draft.expiration}
                      onChange={(event) => {
                        const expiration = event.target.value as ChartAlertExpirationPreset;
                        const now = Date.now();
                        updateDraft((current) => ({
                          ...current,
                          expiration,
                          expiresAt:
                            expiration === 'custom'
                              ? current.expiration === 'custom' &&
                                current.expiresAt !== null &&
                                current.expiresAt > now
                                ? current.expiresAt
                                : now + ONE_DAY_MS
                              : resolveChartAlertExpiry(expiration, now),
                        }));
                      }}
                    >
                      {EXPIRATION_OPTIONS.map((option) => (
                        <option key={option.value} value={option.value}>
                          {option.label}
                        </option>
                      ))}
                    </select>
                  </label>
                  {draft.expiration === 'custom' ? (
                    <label className="chart-alert-custom-date" htmlFor={customExpirationId}>
                      <span>Custom expiration</span>
                      <input
                        className="chart-alert-input"
                        id={customExpirationId}
                        min={formatDateTimeLocal(Date.now())}
                        onChange={(event) =>
                          updateDraft((current) => ({
                            ...current,
                            expiresAt: parseDateTimeLocal(event.target.value),
                          }))
                        }
                        type="datetime-local"
                        value={formatDateTimeLocal(draft.expiresAt)}
                      />
                    </label>
                  ) : null}

                  <button
                    className="chart-alert-nav-row"
                    onClick={() => openScreen('message')}
                    ref={messageOpenerRef}
                    type="button"
                  >
                    <span>Message</span>
                    <span className="chart-alert-nav-value">{draft.message || 'No message'}</span>
                    <ChevronRight aria-hidden="true" size={17} strokeWidth={1.8} />
                  </button>
                  <button
                    className="chart-alert-nav-row"
                    onClick={() => openScreen('notifications')}
                    ref={notificationOpenerRef}
                    type="button"
                  >
                    <span>Notifications</span>
                    <span className="chart-alert-nav-value">
                      {formatChartAlertNotificationSummary(draft.notifications)} ·{' '}
                      {formatScheduleSummary(draft.schedule)}
                    </span>
                    <ChevronRight aria-hidden="true" size={17} strokeWidth={1.8} />
                  </button>
                </section>
              </>
            ) : null}

            {screen === 'add-condition' ? (
              <section className="chart-alert-subscreen" aria-label="New AND condition">
                <p className="chart-alert-subtitle">
                  This condition must be true together with every condition above it.
                </p>
                <ConditionEditor
                  condition={pendingCondition}
                  currentPrice={currentPrice}
                  label="New condition"
                  onChange={(condition) => {
                    setError(null);
                    setPendingCondition(condition);
                  }}
                  sourceRef={addFocusRef}
                  lines={lines}
                  sources={availableSources}
                />
              </section>
            ) : null}

            {screen === 'message' ? (
              <section className="chart-alert-subscreen chart-alert-message">
                <label className="chart-alert-field">
                  <span>Alert name</span>
                  <input
                    className="chart-alert-input"
                    maxLength={240}
                    onChange={(event) => {
                      setError(null);
                      setMessageDraft((current) => ({ ...current, name: event.target.value }));
                    }}
                    ref={messageFocusRef}
                    value={messageDraft.name}
                  />
                </label>
                <label className="chart-alert-field">
                  <span>Message</span>
                  <textarea
                    className="chart-alert-textarea"
                    maxLength={10_000}
                    onChange={(event) => {
                      setError(null);
                      setMessageDraft((current) => ({ ...current, message: event.target.value }));
                    }}
                    ref={messageTextareaRef}
                    rows={7}
                    value={messageDraft.message}
                  />
                </label>
                <div className="chart-alert-message-tools">
                  <div className="chart-alert-placeholder-groups">
                    {PLACEHOLDER_GROUPS.map((group) => (
                      <div className="chart-alert-placeholder-group" key={group.label}>
                        <strong>{group.label}</strong>
                        <div className="chart-alert-placeholder-list">
                          {group.options.map((option) => (
                            <button
                              className="chart-alert-placeholder"
                              key={option.value}
                              onClick={() => insertPlaceholder(option.value)}
                              title={`Insert ${option.value}`}
                              type="button"
                            >
                              <Plus aria-hidden="true" size={14} strokeWidth={1.8} />
                              <span>{option.label}</span>
                              <code>{option.value}</code>
                            </button>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                  <button className="chart-alert-reset" onClick={resetMessage} type="button">
                    <RotateCcw aria-hidden="true" size={15} strokeWidth={1.8} />
                    Reset defaults
                  </button>
                </div>
              </section>
            ) : null}

            {screen === 'notifications' ? (
              <section className="chart-alert-subscreen chart-alert-notifications">
                <label className="chart-alert-check-row">
                  <input
                    checked={notificationsDraft.notifications.browser}
                    onChange={(event) => {
                      setError(null);
                      setNotificationsDraft((current) => ({
                        ...current,
                        notifications: {
                          ...current.notifications,
                          browser: event.target.checked,
                        },
                      }));
                    }}
                    ref={notificationFocusRef}
                    type="checkbox"
                  />
                  <span>
                    <strong>Browser notification</strong>
                    <small>Shows a desktop notification while this chart tab is running.</small>
                  </span>
                </label>
                <label className="chart-alert-check-row">
                  <input
                    checked={notificationsDraft.notifications.inApp}
                    onChange={(event) => {
                      setError(null);
                      setNotificationsDraft((current) => ({
                        ...current,
                        notifications: {
                          ...current.notifications,
                          inApp: event.target.checked,
                        },
                      }));
                    }}
                    type="checkbox"
                  />
                  <span>
                    <strong>Show in-app toast</strong>
                    <small>Displays an on-site notification in the page corner.</small>
                  </span>
                </label>

                {emailUnavailableReason === null ? (
                  <label className="chart-alert-check-row">
                    <input
                      checked={notificationsDraft.notifications.email}
                      onChange={(event) => {
                        setError(null);
                        setNotificationsDraft((current) => ({
                          ...current,
                          notifications: {
                            ...current.notifications,
                            email: event.target.checked,
                          },
                        }));
                      }}
                      type="checkbox"
                    />
                    <span>
                      <strong>Send email</strong>
                      <small>Sends to your account email, also while the chart is closed.</small>
                    </span>
                  </label>
                ) : (
                  <label className="chart-alert-check-row chart-alert-unavailable">
                    <input checked={false} disabled readOnly type="checkbox" />
                    <span>
                      <strong>Send email — unavailable</strong>
                      <small>{emailUnavailableReason}</small>
                    </span>
                  </label>
                )}

                <div className="chart-alert-notification-block">
                  <label className="chart-alert-check-row">
                    <input
                      checked={notificationsDraft.notifications.webhookUrl !== null}
                      onChange={(event) => {
                        setError(null);
                        setNotificationsDraft((current) => ({
                          ...current,
                          notifications: {
                            ...current.notifications,
                            webhookUrl: event.target.checked
                              ? (current.notifications.webhookUrl ?? 'https://')
                              : null,
                          },
                        }));
                      }}
                      type="checkbox"
                    />
                    <span>
                      <strong>Webhook URL</strong>
                      <small>
                        Sends an HTTPS POST while this chart tab is running. The endpoint must allow
                        browser cross-origin requests (CORS).
                      </small>
                    </span>
                  </label>
                  {notificationsDraft.notifications.webhookUrl !== null ? (
                    <input
                      aria-label="Webhook HTTPS URL"
                      autoCapitalize="off"
                      autoComplete="url"
                      className="chart-alert-input chart-alert-webhook"
                      inputMode="url"
                      maxLength={2_048}
                      onChange={(event) => {
                        setError(null);
                        setNotificationsDraft((current) => ({
                          ...current,
                          notifications: {
                            ...current.notifications,
                            webhookUrl: event.target.value,
                          },
                        }));
                      }}
                      placeholder="https://example.com/alerts"
                      spellCheck={false}
                      type="url"
                      value={notificationsDraft.notifications.webhookUrl}
                    />
                  ) : null}
                </div>

                <div className="chart-alert-notification-block">
                  <label className="chart-alert-check-row">
                    <input
                      checked={notificationsDraft.notifications.sound.enabled}
                      onChange={(event) => {
                        setError(null);
                        setNotificationsDraft((current) => ({
                          ...current,
                          notifications: {
                            ...current.notifications,
                            sound: {
                              ...current.notifications.sound,
                              enabled: event.target.checked,
                            },
                          },
                        }));
                      }}
                      type="checkbox"
                    />
                    <span>
                      <strong>Play sound</strong>
                      <small>Plays an audio cue when the alert triggers.</small>
                    </span>
                  </label>
                  {notificationsDraft.notifications.sound.enabled ? (
                    <label className="chart-alert-inline-field">
                      <span>Cadence</span>
                      <select
                        className="chart-alert-select"
                        onChange={(event) =>
                          setNotificationsDraft((current) => ({
                            ...current,
                            notifications: {
                              ...current.notifications,
                              sound: {
                                ...current.notifications.sound,
                                cadence: event.target
                                  .value as ChartAlertNotifications['sound']['cadence'],
                              },
                            },
                          }))
                        }
                        value={notificationsDraft.notifications.sound.cadence}
                      >
                        <option value="once">Once</option>
                        <option value="every-trigger">Every trigger</option>
                        <option value="every-minute">Every minute while true</option>
                      </select>
                    </label>
                  ) : null}
                </div>

                <label className="chart-alert-check-row chart-alert-unavailable">
                  <input
                    checked={notificationsDraft.notifications.alternativeEmail}
                    disabled
                    readOnly
                    type="checkbox"
                  />
                  <span>
                    <strong>Alternative email — unavailable</strong>
                    <small>
                      Alternate recipients cannot be verified by this client-only alert runner.
                    </small>
                  </span>
                </label>

                <div className="chart-alert-schedule">
                  <label className="chart-alert-inline-field">
                    <span>Notification schedule</span>
                    <select
                      className="chart-alert-select"
                      onChange={(event) => {
                        const preset = event.target.value as SchedulePreset;
                        setError(null);
                        setNotificationsDraft((current) => ({
                          ...current,
                          schedulePreset: preset,
                          schedule: scheduleFromPreset(preset, current.schedule),
                        }));
                      }}
                      value={notificationsDraft.schedulePreset}
                    >
                      <option value="always">24/7</option>
                      <option value="weekdays">Weekdays</option>
                      <option value="working-hours">Standard working hours</option>
                      <option value="custom">Custom schedule</option>
                    </select>
                  </label>
                  <p className="chart-alert-hint">Notifications are muted outside this schedule.</p>

                  {notificationsDraft.schedulePreset === 'custom' &&
                  notificationsDraft.schedule.kind === 'weekly' ? (
                    <div className="chart-alert-custom-schedule">
                      <fieldset className="chart-alert-days">
                        <legend>Active days</legend>
                        <div className="chart-alert-day-list">
                          {WEEKDAYS.map((weekday) => (
                            <label key={weekday.value} title={weekday.label}>
                              <input
                                aria-label={weekday.label}
                                checked={
                                  notificationsDraft.schedule.kind === 'weekly' &&
                                  notificationsDraft.schedule.days.includes(weekday.value)
                                }
                                onChange={(event) => {
                                  if (notificationsDraft.schedule.kind !== 'weekly') return;
                                  const selected = new Set(notificationsDraft.schedule.days);
                                  if (event.target.checked) selected.add(weekday.value);
                                  else selected.delete(weekday.value);
                                  setError(null);
                                  setNotificationsDraft((current) => ({
                                    ...current,
                                    schedule:
                                      current.schedule.kind === 'weekly'
                                        ? {
                                            ...current.schedule,
                                            days: WEEKDAYS.map((option) => option.value).filter(
                                              (day) => selected.has(day),
                                            ),
                                          }
                                        : current.schedule,
                                  }));
                                }}
                                type="checkbox"
                              />
                              <span aria-hidden="true">{weekday.short}</span>
                            </label>
                          ))}
                        </div>
                      </fieldset>
                      <div className="chart-alert-time-range">
                        <label className="chart-alert-field">
                          <span>From</span>
                          <input
                            className="chart-alert-input"
                            onChange={(event) =>
                              setNotificationsDraft((current) => ({
                                ...current,
                                schedule:
                                  current.schedule.kind === 'weekly'
                                    ? {
                                        ...current.schedule,
                                        startMinute: timeToMinute(event.target.value),
                                      }
                                    : current.schedule,
                              }))
                            }
                            type="time"
                            value={minuteToTime(notificationsDraft.schedule.startMinute)}
                          />
                        </label>
                        <label className="chart-alert-field">
                          <span>Until</span>
                          <input
                            className="chart-alert-input"
                            onChange={(event) =>
                              setNotificationsDraft((current) => ({
                                ...current,
                                schedule:
                                  current.schedule.kind === 'weekly'
                                    ? {
                                        ...current.schedule,
                                        endMinute: timeToMinute(event.target.value),
                                      }
                                    : current.schedule,
                              }))
                            }
                            type="time"
                            value={minuteToTime(notificationsDraft.schedule.endMinute)}
                          />
                        </label>
                      </div>
                    </div>
                  ) : null}
                </div>
              </section>
            ) : null}

            {error ? (
              <div className="chart-alert-error" id={errorId} role="alert">
                {error}
              </div>
            ) : null}
          </div>

          <footer className="chart-alert-footer">
            <button
              className="chart-alert-btn chart-alert-btn--secondary"
              disabled={isSaving}
              onClick={screen === 'main' ? closeDialog : returnToMain}
              type="button"
            >
              Cancel
            </button>
            {screen === 'main' ? (
              <button
                className="chart-alert-btn chart-alert-btn--primary"
                disabled={isSaving}
                type="submit"
              >
                {isSaving ? 'Saving…' : existingAlert ? 'Save' : 'Create'}
              </button>
            ) : null}
            {screen === 'add-condition' ? (
              <button
                className="chart-alert-btn chart-alert-btn--primary"
                onClick={addCondition}
                type="button"
              >
                Add
              </button>
            ) : null}
            {screen === 'message' ? (
              <button
                className="chart-alert-btn chart-alert-btn--primary"
                onClick={applyMessage}
                type="button"
              >
                Apply
              </button>
            ) : null}
            {screen === 'notifications' ? (
              <button
                className="chart-alert-btn chart-alert-btn--primary"
                onClick={applyNotifications}
                type="button"
              >
                Apply
              </button>
            ) : null}
          </footer>
        </form>
      </div>
    </div>
  );
}
