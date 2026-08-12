import type { ReactNode } from 'react';

import type { ReplayStartPointMode } from '@/lib/replay';

// Replay transport glyphs. Drawn here rather than taken from lucide so the app matches
// the shapes approved in design/gallery/components/bar-replay.html exactly.
export type ReplayIconName = 'play' | 'pause' | 'forward' | 'realtime';

export const REPLAY_ICON_PATHS: Record<ReplayIconName, ReactNode> = {
  play: <path d="M4.6 2.8 12.8 8l-8.2 5.2z" strokeLinejoin="round" />,
  pause: <path d="M5.6 3v10M10.4 3v10" />,
  forward: (
    <>
      <path d="M3 2.8 10.4 8 3 13.2z" strokeLinejoin="round" />
      <path d="M13 3v10" strokeLinecap="round" />
    </>
  ),
  realtime: (
    <>
      <path d="M2 2.8 9.4 8 2 13.2z" strokeLinejoin="round" />
      <path d="M11.6 3v10M14.4 3v10" strokeLinecap="round" />
    </>
  ),
};

export function ReplayIcon({ name }: { name: ReplayIconName }) {
  return (
    <svg
      className="replay-icon"
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.3}
      aria-hidden="true"
      focusable="false"
    >
      {REPLAY_ICON_PATHS[name]}
    </svg>
  );
}

export type ReplayGlyphProps = { className?: string; size?: number; strokeWidth?: number };

export const createReplayGlyph = (paths: ReactNode) =>
  function ReplayGlyph({ className, size = 16, strokeWidth = 1.5 }: ReplayGlyphProps) {
    return (
      <svg
        className={className}
        viewBox="0 0 16 16"
        width={size}
        height={size}
        fill="none"
        stroke="currentColor"
        strokeWidth={strokeWidth}
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
        focusable="false"
      >
        {paths}
      </svg>
    );
  };

// One glyph per start-point mode: a bar with an arrow into it, a calendar, a flag for the
// first available date, and a die for the random pick.
export const REPLAY_START_POINT_ICONS: Record<ReplayStartPointMode, ReturnType<typeof createReplayGlyph>> = {
  bar: createReplayGlyph(
    <>
      <rect x="2.2" y="3" width="3" height="10" rx="1" />
      <path d="M14 8H8M8 8l2.4-2.4M8 8l2.4 2.4" />
    </>
  ),
  date: createReplayGlyph(
    <>
      <rect x="2.2" y="3.4" width="11.6" height="10.4" rx="1.6" />
      <path d="M5.2 2v2.6M10.8 2v2.6M11.2 9H5.8m0 0 1.8-1.8M5.8 9l1.8 1.8" />
    </>
  ),
  first: createReplayGlyph(
    <>
      <path d="M4.6 13.4V3.2M4.6 3.2h7.2l-1.7 2.4 1.7 2.4H4.6" />
      <circle cx="4.6" cy="13.4" r="1.1" />
    </>
  ),
  random: createReplayGlyph(
    <>
      <rect x="2.2" y="4.6" width="9.2" height="9.2" rx="1.8" />
      <circle cx="5" cy="7.4" r=".75" fill="currentColor" stroke="none" />
      <circle cx="8.6" cy="11" r=".75" fill="currentColor" stroke="none" />
      <path d="M12.4 1.6l.7 1.7 1.7.7-1.7.7-.7 1.7-.7-1.7-1.7-.7 1.7-.7z" />
    </>
  ),
};

export const REPLAY_START_POINT_ORDER: ReplayStartPointMode[] = ['bar', 'date', 'first', 'random'];
export const REPLAY_START_POINT_MENU_LABELS: Record<ReplayStartPointMode, string> = {
  bar: 'Bar',
  date: 'Date…',
  first: 'First available date',
  random: 'Random bar',
};
export const REPLAY_WEEKDAY_LABELS = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'];
