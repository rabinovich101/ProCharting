import type { Dispatch, RefObject, SetStateAction } from 'react';
import { Check, ChevronLeft, ChevronRight } from 'lucide-react';

import { DAY_MS, HOUR_MS, MINUTE_MS } from '@/features/chart/lib/timeframes';
import type { Candle } from '@/features/chart/types/market';
import type { ReplayDateDraft } from '@/features/chart/types/rendering';
import type { ReplayState } from '@/lib/replay';
import { useDismissLayer } from '@/lib/useDismissLayer';

import { REPLAY_WEEKDAY_LABELS } from './replay-icons';

/**
 * The panes as the feed last left them. Structural on purpose: the date picker reads only
 * `candles` off a pane, so it never names `ChartPaneState`, which still lives in
 * `chart-workspace.tsx`.
 */
type LivePaneCandlesRef = RefObject<Array<{ candles: Candle[] }>>;

interface ReplayDatePickerProps {
  draft: ReplayDateDraft;
  activePaneIndex: number;
  livePaneStatesRef: LivePaneCandlesRef;
  setReplayDateDraft: Dispatch<SetStateAction<ReplayDateDraft | null>>;
  startReplayAtDate: (timestamp: number) => void;
  formatReplayDateInput: (timestamp: number) => string;
}

interface ReplayDialogsProps {
  replay: ReplayState | null;
  replayDateDraft: ReplayDateDraft | null;
  setReplayDateDraft: Dispatch<SetStateAction<ReplayDateDraft | null>>;
  replayLeaveOpen: boolean;
  setReplayLeaveOpen: Dispatch<SetStateAction<boolean>>;
  replaySaveOnLeave: boolean;
  setReplaySaveOnLeave: Dispatch<SetStateAction<boolean>>;
  closeReplay: (save: boolean) => void;
  activePaneIndex: number;
  livePaneStatesRef: LivePaneCandlesRef;
  startReplayAtDate: (timestamp: number) => void;
  /** `YYYY-MM-DD` in UTC; stays in `chart-workspace.tsx`, which still calls it when seeding. */
  formatReplayDateInput: (timestamp: number) => string;
}

/**
 * Replay's two modal surfaces: the calendar that picks a start date, and the confirmation
 * shown when leaving a replay that has already run. State stays in `ChartWorkspace` and the
 * setters arrive as props, so a click here still re-renders the workspace and the render
 * loop's "any render marks dirty" catch-all keeps firing.
 */
export function ReplayDialogs({
  replay,
  replayDateDraft,
  setReplayDateDraft,
  replayLeaveOpen,
  setReplayLeaveOpen,
  replaySaveOnLeave,
  setReplaySaveOnLeave,
  closeReplay,
  activePaneIndex,
  livePaneStatesRef,
  startReplayAtDate,
  formatReplayDateInput,
}: ReplayDialogsProps) {
  // Both surfaces are aria-modal dialogs, so Escape has to close them. They register on the
  // shared dismiss stack rather than adding local listeners: `modal` outranks the workspace
  // `base` sweep in ChartWorkspace, so dismissing one of these does not also disarm the active
  // drawing tool or clear the search query. Registered before the early return below because
  // hooks cannot be conditional; `active` does the gating.
  useDismissLayer({
    active: Boolean(replay) && replayLeaveOpen,
    priority: 'modal',
    onEscape: (event) => {
      event.preventDefault();
      setReplayLeaveOpen(false);
    },
  });

  if (!replay) return null;

  return (
    <>
      {replayDateDraft && (
        <ReplayDatePicker
          draft={replayDateDraft}
          activePaneIndex={activePaneIndex}
          livePaneStatesRef={livePaneStatesRef}
          setReplayDateDraft={setReplayDateDraft}
          startReplayAtDate={startReplayAtDate}
          formatReplayDateInput={formatReplayDateInput}
        />
      )}
      {replayLeaveOpen && (
        <div className="header-modal-backdrop" onMouseDown={() => setReplayLeaveOpen(false)}>
          <div
            className="header-modal replay-dialog"
            role="dialog"
            aria-modal="true"
            aria-label="Leave current replay?"
            onMouseDown={(event) => event.stopPropagation()}
          >
            <div className="header-modal-title">
              <strong>Leave current replay?</strong>
              <button type="button" aria-label="Close menu" onClick={() => setReplayLeaveOpen(false)}>
                ×
              </button>
            </div>
            <div className="replay-dialog-body">
              <span>You can continue this replay later by saving it.</span>
              <label className="replay-check" data-checked={replaySaveOnLeave ? 'true' : 'false'}>
                <input
                  type="checkbox"
                  checked={replaySaveOnLeave}
                  onChange={(event) => setReplaySaveOnLeave(event.target.checked)}
                />
                <span className="replay-check-box" aria-hidden="true">
                  {replaySaveOnLeave && <Check size={11} strokeWidth={2.6} />}
                </span>
                Save this replay
              </label>
            </div>
            <div className="replay-dialog-actions">
              <button type="button" onClick={() => setReplayLeaveOpen(false)}>
                Stay
              </button>
              <button type="button" className="settings-ok" onClick={() => closeReplay(replaySaveOnLeave)}>
                Leave
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

/** Private: `ReplayDialogs` is its only caller. */
function ReplayDatePicker({
  draft,
  activePaneIndex,
  livePaneStatesRef,
  setReplayDateDraft,
  startReplayAtDate,
  formatReplayDateInput,
}: ReplayDatePickerProps) {
  // Only mounted while the draft exists, so the layer is always live here.
  useDismissLayer({
    priority: 'modal',
    onEscape: (event) => {
      event.preventDefault();
      setReplayDateDraft(null);
    },
  });

  const pane = livePaneStatesRef.current[activePaneIndex] ?? livePaneStatesRef.current[0];
  const firstAvailable = pane?.candles[0]?.time ?? null;
  const lastAvailable = pane?.candles[pane.candles.length - 1]?.time ?? null;
  const monthDate = new Date(draft.month);
  const year = monthDate.getUTCFullYear();
  const month = monthDate.getUTCMonth();
  const daysInMonth = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  // Monday-first, matching the reference's Mo–Su header.
  const leadingBlanks = (new Date(Date.UTC(year, month, 1)).getUTCDay() + 6) % 7;
  const shiftMonth = (delta: number) =>
    setReplayDateDraft((current) =>
      current ? { ...current, month: Date.UTC(year, month + delta, 1) } : current
    );
  const commit = (timestamp: number) => {
    setReplayDateDraft(null);
    startReplayAtDate(timestamp);
  };
  const parseDraft = () => {
    const [hours, minutes] = draft.time.split(':').map((part) => Number.parseInt(part, 10));
    const parsed = Date.parse(`${draft.date}T00:00:00Z`);
    if (!Number.isFinite(parsed)) return null;

    return (
      parsed +
      (Number.isFinite(hours) ? hours * HOUR_MS : 0) +
      (Number.isFinite(minutes) ? minutes * MINUTE_MS : 0)
    );
  };

  return (
    <div className="header-modal-backdrop" onMouseDown={() => setReplayDateDraft(null)}>
      <div
        className="header-modal replay-date-dialog"
        role="dialog"
        aria-modal="true"
        aria-label="Select date"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="header-modal-title">
          <strong>Select date</strong>
          <button type="button" aria-label="Close menu" onClick={() => setReplayDateDraft(null)}>
            ×
          </button>
        </div>
        <div className="replay-calendar">
          <div className="replay-calendar-fields">
            <input
              className="replay-calendar-date"
              type="text"
              inputMode="numeric"
              aria-label="Date"
              value={draft.date}
              onChange={(event) =>
                setReplayDateDraft((current) => (current ? { ...current, date: event.target.value } : current))
              }
            />
            <input
              className="replay-calendar-time"
              type="text"
              inputMode="numeric"
              aria-label="Time"
              value={draft.time}
              onChange={(event) =>
                setReplayDateDraft((current) => (current ? { ...current, time: event.target.value } : current))
              }
            />
          </div>
          <div className="replay-calendar-nav">
            <button type="button" aria-label="Previous month" onClick={() => shiftMonth(-1)}>
              <ChevronLeft aria-hidden="true" size={16} strokeWidth={2} />
            </button>
            <strong>
              {monthDate.toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' })}
            </strong>
            <button type="button" aria-label="Next month" onClick={() => shiftMonth(1)}>
              <ChevronRight aria-hidden="true" size={16} strokeWidth={2} />
            </button>
          </div>
          <div className="replay-calendar-grid">
            {REPLAY_WEEKDAY_LABELS.map((label) => (
              <span key={label} className="replay-calendar-dow">
                {label}
              </span>
            ))}
            {Array.from({ length: leadingBlanks }, (_unused, index) => (
              <span key={`blank-${index}`} />
            ))}
            {Array.from({ length: daysInMonth }, (_unused, index) => {
              const day = index + 1;
              const timestamp = Date.UTC(year, month, day);
              // Only days the feed actually covers can start a replay.
              const unavailable =
                firstAvailable === null ||
                lastAvailable === null ||
                timestamp < firstAvailable - DAY_MS ||
                timestamp > lastAvailable;
              const selected = draft.date === formatReplayDateInput(timestamp);

              return (
                <button
                  key={day}
                  type="button"
                  className="replay-calendar-day"
                  data-active={selected ? 'true' : 'false'}
                  disabled={unavailable}
                  onClick={() =>
                    setReplayDateDraft((current) =>
                      current ? { ...current, date: formatReplayDateInput(timestamp) } : current
                    )
                  }
                >
                  {day}
                </button>
              );
            })}
          </div>
          <button
            type="button"
            className="replay-calendar-firstday"
            disabled={firstAvailable === null}
            onClick={() => firstAvailable !== null && commit(firstAvailable)}
          >
            Select the first available day
          </button>
        </div>
        <div className="replay-dialog-actions">
          <button type="button" onClick={() => setReplayDateDraft(null)}>
            Cancel
          </button>
          <button
            type="button"
            className="settings-ok"
            onClick={() => {
              const timestamp = parseDraft();
              if (timestamp !== null) commit(timestamp);
            }}
          >
            Select
          </button>
        </div>
      </div>
    </div>
  );
}
