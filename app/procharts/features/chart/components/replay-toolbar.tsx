import type { Dispatch, SetStateAction } from 'react';
import { ChevronDown, X } from 'lucide-react';

import type { ReplayMenuKey } from '@/features/chart/types/rendering';
import {
  getReplaySpeedLabel,
  REPLAY_SPEEDS,
  REPLAY_START_POINT_LABELS,
  type ReplayStartPointMode,
  type ReplayState,
} from '@/lib/replay';

import {
  REPLAY_START_POINT_ICONS,
  REPLAY_START_POINT_MENU_LABELS,
  REPLAY_START_POINT_ORDER,
  ReplayIcon,
} from './replay-icons';
import type { MenuOption } from './toolbar-dropdown';

interface ReplayToolbarProps {
  replay: ReplayState | null;
  /**
   * `(displayPanes[activePaneIndex] ?? activePane).timeframe`, resolved by the caller. The
   * toolbar reads exactly this one field off the pane, so it never names `ChartPaneState`,
   * which still lives in `chart-workspace.tsx`.
   */
  paneTimeframe: string;
  replayMenu: ReplayMenuKey | null;
  setReplayMenu: Dispatch<SetStateAction<ReplayMenuKey | null>>;
  /** `TIMEFRAME_OPTIONS`, which stays in `chart-workspace.tsx` — it has six callers there. */
  timeframeOptions: Array<MenuOption<string>>;
  getReplayIntervalOptions: (timeframe: string) => string[];
  getReplayUpdateIntervalLabel: (timeframe: string) => string;
  formatTimeframeLabel: (timeframe: string) => string;
  rearmReplayStartPoint: () => void;
  setReplayStartPointMode: (mode: ReplayStartPointMode) => void;
  toggleReplayPlaying: () => void;
  stepReplayForward: () => void;
  setReplaySpeed: (speedMs: number) => void;
  setReplayUpdateInterval: (paneTimeframe: string, interval: string) => void;
  closeReplay: (save: boolean) => void;
  requestCloseReplay: () => void;
}

/**
 * The bar-replay transport: start-point mode, play/pause/step, speed and update interval,
 * plus the three dropdowns those last three open. State stays in `ChartWorkspace` and the
 * setters arrive as props, so a click here still re-renders the workspace and the render
 * loop's "any render marks dirty" catch-all keeps firing.
 */
export function ReplayToolbar({
  replay,
  paneTimeframe,
  replayMenu,
  setReplayMenu,
  timeframeOptions,
  getReplayIntervalOptions,
  getReplayUpdateIntervalLabel,
  formatTimeframeLabel,
  rearmReplayStartPoint,
  setReplayStartPointMode,
  toggleReplayPlaying,
  stepReplayForward,
  setReplaySpeed,
  setReplayUpdateInterval,
  closeReplay,
  requestCloseReplay,
}: ReplayToolbarProps) {
  if (!replay) return null;

  const hasStartPoint = replay.cursorTime !== null;
  const intervalOptions = getReplayIntervalOptions(paneTimeframe);
  const StartPointIcon = REPLAY_START_POINT_ICONS[replay.startPointMode];

  return (
    <div className="replay-bar" role="toolbar" aria-label="Bar replay">
      <button
        type="button"
        className="replay-btn replay-mode"
        data-active={replay.picking ? 'true' : 'false'}
        onClick={rearmReplayStartPoint}
      >
        <StartPointIcon size={16} strokeWidth={1.5} />
        <span>{REPLAY_START_POINT_LABELS[replay.startPointMode]}</span>
      </button>
      <button
        type="button"
        className="replay-btn replay-caret"
        aria-label="Select starting point"
        title="Select starting point"
        aria-haspopup="menu"
        aria-expanded={replayMenu === 'start'}
        onClick={() => setReplayMenu((current) => (current === 'start' ? null : 'start'))}
      >
        <ChevronDown aria-hidden="true" size={16} strokeWidth={1.6} />
      </button>

      <span className="replay-sep" aria-hidden="true" />

      <button
        type="button"
        className="replay-btn"
        aria-label={replay.playing ? 'Pause' : 'Play'}
        title={replay.playing ? 'Pause — Shift + ↓' : 'Play — Shift + ↓'}
        data-active={replay.playing ? 'true' : 'false'}
        disabled={!hasStartPoint}
        onClick={toggleReplayPlaying}
      >
        <ReplayIcon name={replay.playing ? 'pause' : 'play'} />
      </button>
      <button
        type="button"
        className="replay-btn"
        aria-label="Forward"
        title="Forward — Shift + →"
        disabled={!hasStartPoint}
        onClick={stepReplayForward}
      >
        <ReplayIcon name="forward" />
      </button>
      <button
        type="button"
        className="replay-btn replay-value"
        aria-label="Replay speed"
        title="Replay speed"
        aria-haspopup="menu"
        aria-expanded={replayMenu === 'speed'}
        disabled={!hasStartPoint}
        onClick={() => setReplayMenu((current) => (current === 'speed' ? null : 'speed'))}
      >
        {getReplaySpeedLabel(replay.speedMs)}
      </button>
      <button
        type="button"
        className="replay-btn replay-value"
        aria-label="Update interval"
        title="Update interval"
        aria-haspopup="menu"
        aria-expanded={replayMenu === 'interval'}
        disabled={!hasStartPoint || intervalOptions.length <= 1}
        onClick={() => setReplayMenu((current) => (current === 'interval' ? null : 'interval'))}
      >
        {getReplayUpdateIntervalLabel(paneTimeframe)}
      </button>

      <span className="replay-sep" aria-hidden="true" />

      <button
        type="button"
        className="replay-btn"
        aria-label="Jump to real-time chart"
        title="Jump to real-time chart"
        disabled={!hasStartPoint}
        onClick={() => closeReplay(false)}
      >
        <ReplayIcon name="realtime" />
      </button>
      <button
        type="button"
        className="replay-btn"
        aria-label="Close replay"
        title="Close replay"
        onClick={requestCloseReplay}
      >
        <X aria-hidden="true" size={16} strokeWidth={1.6} />
      </button>

      {replayMenu === 'start' && (
        <div className="replay-menu replay-menu-start" role="menu" aria-label="Select starting point">
          <div className="replay-menu-eyebrow">Select starting point</div>
          {REPLAY_START_POINT_ORDER.map((mode) => {
            const Icon = REPLAY_START_POINT_ICONS[mode];

            return (
              <button
                key={mode}
                type="button"
                className="replay-menu-item"
                role="menuitemradio"
                aria-checked={replay.startPointMode === mode}
                data-active={replay.startPointMode === mode ? 'true' : 'false'}
                onClick={() => setReplayStartPointMode(mode)}
              >
                <Icon className="replay-menu-glyph" size={16} strokeWidth={1.5} />
                <span className="replay-menu-label">{REPLAY_START_POINT_MENU_LABELS[mode]}</span>
              </button>
            );
          })}
        </div>
      )}

      {replayMenu === 'speed' && (
        <div className="replay-menu replay-menu-speed" role="menu" aria-label="Replay speed">
          <div className="replay-menu-eyebrow">Replay speed</div>
          {REPLAY_SPEEDS.map((speed) => (
            <button
              key={speed.label}
              type="button"
              className="replay-menu-item"
              role="menuitemradio"
              aria-checked={replay.speedMs === speed.ms}
              data-active={replay.speedMs === speed.ms ? 'true' : 'false'}
              onClick={() => setReplaySpeed(speed.ms)}
            >
              <span className="replay-menu-label">{speed.label}</span>
              <span className="replay-menu-hint">{speed.description}</span>
            </button>
          ))}
        </div>
      )}

      {replayMenu === 'interval' && (
        <div className="replay-menu replay-menu-interval" role="menu" aria-label="Update interval">
          <div className="replay-menu-eyebrow">Update interval</div>
          {intervalOptions.map((interval) => {
            const selected =
              interval === paneTimeframe
                ? replay.updateInterval === null
                : replay.updateInterval === interval;

            return (
              <button
                key={interval}
                type="button"
                className="replay-menu-item"
                role="menuitemradio"
                aria-checked={selected}
                data-active={selected ? 'true' : 'false'}
                onClick={() => setReplayUpdateInterval(paneTimeframe, interval)}
              >
                <span className="replay-menu-label">
                  {timeframeOptions.find((option) => option.value === interval)?.description ?? interval}
                </span>
                <span className="replay-menu-hint">{formatTimeframeLabel(interval)}</span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}
