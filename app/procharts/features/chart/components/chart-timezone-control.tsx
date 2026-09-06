'use client';

import { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { Check } from 'lucide-react';

import { formatChartClock } from '@/features/chart/lib/time-format';
import { useChartTimezoneMenuController } from '@/features/chart/lib/use-chart-timezone-menu-controller';
import {
  buildChartTimezoneOptions,
  formatTimeZoneOffsetLabel,
  getTimeZoneOffsetMinutes,
  resolveChartTimeZone,
} from '@/features/chart/lib/timezones';

interface ChartTimezoneControlProps {
  /** The stored preference — an IANA id, or the `exchange` sentinel. */
  timezone: string;
  /** The charted symbol's exchange clock, which `Exchange` resolves to. */
  exchangeTimeZone: string;
  /** Mirrors the sibling gear so the pair stays on the same side of the plot. */
  priceScalePosition: 'left' | 'right';
  /** Extra distance from the pane's bottom edge when a stacked pane owns the time axis. */
  bottomOffset: number;
  onSelect: (timezone: string) => void;
}

/**
 * The chart clock and its time-zone picker, docked beside the price-scale gear.
 *
 * Spec: `design/DESIGN.md` → "Chart time zone"; drawn in
 * `design/gallery/components/chart-timezone.html`.
 *
 * Self-contained on purpose: the workspace hands it a preference and a setter, and
 * everything else — the ticking readout, the 99-row catalogue and the menu's placement —
 * lives here rather than adding four more props to `ChartStage`.
 */
export const ChartTimezoneControl = ({
  timezone,
  exchangeTimeZone,
  priceScalePosition,
  bottomOffset,
  onSelect,
}: ChartTimezoneControlProps) => {
  const {
    timezoneMenuOpen,
    timezoneMenuPlacement,
    timezoneTriggerRef,
    timezoneMenuRef,
    openTimezoneMenu,
    closeTimezoneMenu,
    handleTimezoneMenuKeyDown,
  } = useChartTimezoneMenuController();

  // The clock starts null and is filled by the effect below rather than by `Date.now()` at
  // first render: the server has no idea what second it is on the client, and rendering one
  // would be a guaranteed hydration mismatch.
  const [now, setNow] = useState<number | null>(null);

  useEffect(() => {
    setNow(Date.now());
    const handle = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(handle);
  }, []);

  const resolvedZone = resolveChartTimeZone(timezone, exchangeTimeZone);
  const offsetLabel = formatTimeZoneOffsetLabel(
    getTimeZoneOffsetMinutes(resolvedZone, now ?? Date.now()),
  );

  // Offsets are recomputed each time the menu opens, so a row that crossed a DST boundary
  // while the tab sat open relabels itself instead of going stale.
  const options = useMemo(
    () => (timezoneMenuOpen ? buildChartTimezoneOptions(Date.now(), exchangeTimeZone) : []),
    [timezoneMenuOpen, exchangeTimeZone],
  );

  return (
    <div
      className="chart-timezone-control"
      data-chart-timezone="true"
      data-price-scale-position={priceScalePosition}
      style={{ bottom: 4 + bottomOffset }}
    >
      <button
        ref={timezoneTriggerRef}
        type="button"
        className="chart-clock"
        aria-expanded={timezoneMenuOpen}
        aria-haspopup="menu"
        aria-label="Time zone"
        title="Time zone"
        onClick={() => (timezoneMenuOpen ? closeTimezoneMenu(false) : openTimezoneMenu())}
        onKeyDown={(event) => {
          if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
          event.preventDefault();
          openTimezoneMenu();
        }}
      >
        {now === null ? `--:--:-- ${offsetLabel}` : formatChartClock(now, resolvedZone, offsetLabel)}
      </button>
      {timezoneMenuOpen &&
        createPortal(
          <div
            ref={timezoneMenuRef}
            className="chart-timezone-menu"
            data-chart-timezone-overlay="true"
            role="menu"
            aria-label="Time zone"
            style={
              timezoneMenuPlacement
                ? {
                    left: timezoneMenuPlacement.left,
                    top: timezoneMenuPlacement.top,
                    maxHeight: timezoneMenuPlacement.maxHeight,
                  }
                : // Rendered but invisible for one frame: the placement effect needs the
                  // menu's real scrollHeight before it can decide which way to open.
                  { visibility: 'hidden' }
            }
            onKeyDown={handleTimezoneMenuKeyDown}
          >
            {options.map((option) => {
              const selected = option.id === timezone;

              return (
                <button
                  key={option.id}
                  type="button"
                  className="chart-timezone-item"
                  role="menuitemradio"
                  aria-checked={selected}
                  tabIndex={selected ? 0 : -1}
                  onClick={() => {
                    onSelect(option.id);
                    closeTimezoneMenu();
                  }}
                >
                  <span className="chart-timezone-check" aria-hidden="true">
                    {selected && <Check size={17} strokeWidth={1.8} />}
                  </span>
                  <span className="chart-timezone-label">{option.label}</span>
                </button>
              );
            })}
          </div>,
          // Portalled into `.chart-terminal`, not `document.body`: the design tokens are
          // declared on that element, and a menu parented outside it renders with no
          // surface and no shadow. Same target the price-scale menu beside it uses.
          document.querySelector('.chart-terminal') ?? document.body,
        )}
    </div>
  );
};
