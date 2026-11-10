'use client';

import { useId, useRef, type CSSProperties } from 'react';

import type {
  ChartEarningsCardModel,
  ChartEarningsSession,
} from '@/features/chart/lib/chart-earnings';
import {
  EARNINGS_ICON_UNITS,
  EARNINGS_RING_WIDTH,
  EARNINGS_WAVE_GAP,
  EARNINGS_WAVE_PATHS,
  EARNINGS_WAVE_WIDTH,
  getEarningsGlyphRects,
  getEarningsSilhouettePath,
  type EarningsMarkerShape,
} from '@/features/chart/lib/earnings-marker-shape';
import { useDismissLayer } from '@/lib/useDismissLayer';

const SESSION_LABELS: Record<ChartEarningsSession, string> = {
  'before-open': 'Before market open',
  'after-close': 'After market close',
};

/** The session chip's glyphs: a crescent after the close, a rising sun before the open. */
function SessionGlyph({ session }: { session: ChartEarningsSession }) {
  return (
    <svg viewBox="0 0 18 18" aria-hidden="true" focusable="false">
      {session === 'after-close' ? (
        <path fill="currentColor" d="M12.6 5.5A5 5 0 1 0 12.6 12.5A3.5 3.5 0 0 1 12.6 5.5Z" />
      ) : (
        <>
          <path fill="currentColor" d="M5.6 11.6A3.4 3.4 0 0 1 12.4 11.6Z" />
          <path
            fill="none"
            stroke="currentColor"
            strokeWidth="1.3"
            d="M4.39 9.92L2.8 9.34M6.93 7.16L6.21 5.62M11.07 7.16L11.79 5.62M13.61 9.92L15.2 9.34"
          />
        </>
      )}
    </svg>
  );
}

/** The marker as the title's 28px icon: its ring, "E" and waves on the card's own colour. */
function EarningsMarkerIcon({
  shape,
  isDateProjected,
}: {
  shape: EarningsMarkerShape;
  isDateProjected: boolean;
}) {
  const clipId = `earnings-card-clip-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const silhouette = getEarningsSilhouettePath(shape);
  return (
    <svg
      className="earnings-card-icon"
      viewBox={`0 0 ${EARNINGS_ICON_UNITS} ${EARNINGS_ICON_UNITS}`}
      aria-hidden="true"
      focusable="false"
    >
      <defs>
        <clipPath id={clipId}>
          <path d={silhouette} />
        </clipPath>
      </defs>
      <path
        className="earnings-card-icon-ring"
        d={silhouette}
        clipPath={`url(#${clipId})`}
        strokeWidth={EARNINGS_RING_WIDTH * 2}
      />
      {isDateProjected ? (
        <rect
          className="earnings-card-icon-gap"
          x={EARNINGS_WAVE_GAP[0]}
          y={EARNINGS_WAVE_GAP[1]}
          width={EARNINGS_WAVE_GAP[2]}
          height={EARNINGS_WAVE_GAP[3]}
        />
      ) : null}
      {getEarningsGlyphRects(shape).map(([x, y, width, height]) => (
        <rect
          key={`${x}:${y}`}
          className="earnings-card-icon-glyph"
          x={x}
          y={y}
          width={width}
          height={height}
        />
      ))}
      {isDateProjected
        ? EARNINGS_WAVE_PATHS.map((path) => (
            <path
              key={path}
              className="earnings-card-icon-wave"
              d={path}
              strokeWidth={EARNINGS_WAVE_WIDTH}
            />
          ))
        : null}
    </svg>
  );
}

interface EarningsCardProps {
  model: ChartEarningsCardModel;
  /** The ticker as the chart prints it, for "See all AAPL earnings". */
  displaySymbol: string;
  /** Its position over the pane: the marker's centre and the card's bottom edge. */
  style: CSSProperties;
  onSeeAll: () => void;
  onClose: () => void;
}

/**
 * TradingView's "Earnings & Revenue" card over a clicked earnings marker
 * (design/DESIGN.md § Chart earnings markers). Escape or a press anywhere outside it closes it.
 */
export function EarningsCard({
  model,
  displaySymbol,
  style,
  onSeeAll,
  onClose,
}: EarningsCardProps) {
  const cardRef = useRef<HTMLDivElement>(null);
  useDismissLayer({
    onEscape: onClose,
    onOutsidePointer: (event) => {
      if (!(event.target instanceof Node) || !cardRef.current?.contains(event.target)) onClose();
    },
  });

  return (
    <div
      ref={cardRef}
      className="earnings-card"
      data-tone={model.tone}
      role="dialog"
      aria-label="Earnings & Revenue"
      style={style}
    >
      <div className="earnings-card-title">
        <EarningsMarkerIcon shape={model.shape} isDateProjected={model.isDateProjected} />
        <h2>Earnings &amp; Revenue</h2>
      </div>
      <dl className="earnings-card-facts">
        <div className="earnings-card-row">
          <dt>{model.dateLabel}</dt>
          <dd>
            {model.isDateProjected ? (
              <>
                <span aria-hidden="true">≈ </span>
                <span className="sr-only">approximately </span>
              </>
            ) : null}
            {model.dateText}
            {model.session ? (
              <span
                className="earnings-card-session"
                data-session={model.session}
                role="img"
                aria-label={SESSION_LABELS[model.session]}
                title={SESSION_LABELS[model.session]}
              >
                <SessionGlyph session={model.session} />
              </span>
            ) : null}
          </dd>
        </div>
        {model.periodEndText === null ? null : (
          <div className="earnings-card-row">
            <dt>Period Ending</dt>
            <dd>{model.periodEndText}</dd>
          </div>
        )}
      </dl>
      {model.groups.map((group) => (
        <section key={group.title} className="earnings-card-group" aria-label={group.title}>
          <h3>{group.title}</h3>
          <dl>
            {group.rows.map((row) => (
              <div key={row.label} className="earnings-card-row" data-tone={row.tone ?? undefined}>
                <dt>{row.label}</dt>
                <dd>{row.value}</dd>
              </div>
            ))}
          </dl>
        </section>
      ))}
      <button type="button" className="earnings-card-link" onClick={onSeeAll}>
        See all {displaySymbol} earnings
      </button>
    </div>
  );
}
