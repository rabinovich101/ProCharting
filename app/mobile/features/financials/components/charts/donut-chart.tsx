import { useId, useMemo } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import Svg, { Circle, Path } from 'react-native-svg';

import type {
  DonutArcInput,
  DonutTrackInput,
} from '../../../../../procharts/features/financials/types.ts';
import { buildArcPath } from '../../lib/chart-arcs';
import { FIN_COLORS, resolveFinancialsColor } from '../../lib/financials-colors';
import {
  DONUT_TRACK_COLOR_VAR,
  findDonutHit,
  layoutDonutArcs,
  MIN_ARC_SHARE,
  resolveDonutGeometry,
} from '../../lib/financials-view-models';
import { ChartPressLayer } from './chart-press-layer';
import { useChartSelection } from './chart-selection';
import type { ChartFont } from './chart-style';
import { toChartTextStyle } from './chart-text';
import { ChartTooltip, TooltipSeriesRow } from './chart-tooltip';
import { useChartContentWidth } from './use-chart-geometry';

export interface DonutChartProps {
  /** The accessible name: "Ownership: Free Float shares 80.53 M (94.85%), …". */
  title: string;
  /**
   * `segments`: consecutive arcs on one ring (Ownership, Dividend payout, Segment revenue).
   * `rings`: one arc per band on a track (Valuation summary).
   */
  layout: 'segments' | 'rings';
  size: 160 | 120;
  arcs: readonly DonutArcInput[];
  /** The centre text; absent draws none (Segment revenue). */
  centerText?: string;
  /** A centre in its series colour at 600 (Dividend payout: `--viz-beat`). */
  centerColorVar?: string;
  /** Rings layout: the track's tooltip ("Market Cap", "8.99 B" and the unit "USD"). */
  track?: DonutTrackInput;
  /** Draws the track circle under the arcs; default `true`, `false` for Segment revenue. */
  hasTrack?: boolean;
  /** The shortest arc a non-zero share draws, in percent; default 1, 0 for Segment revenue. */
  minArcShare?: number;
  testID?: string;
}

/**
 * The centre figure (`.pc-fin-donut-center`): 16px, tabular, its glyphs centred on the donut's
 * centre. The 20px box leaves the system font's 18px content area an even leading (Chromium
 * floors an odd one), so the box's centre is the content's, where SVG's
 * `dominant-baseline="central"` puts it.
 */
const CENTRE_FONT: ChartFont = { fontSize: 16, lineHeight: 20, fontWeight: '400', isTabular: true };

/** What a tap selected: an arc (by id) or the track, and the tap's point in the donut box. */
interface DonutSelection {
  key: string;
  target: string;
  x: number;
  y: number;
}

/** The selection target of the track; an arc's is its id. */
const TRACK_TARGET = '\u0000track';

/**
 * A donut (the web's `DonutChart`; financials-charts.html § donuts), centred in a row as wide as
 * the content: `segments` lays its arcs end to end on one ring from 12 o'clock, `rings` draws one
 * arc per ring on a wide track, a negative share running counter-clockwise. A non-zero share draws
 * at least `minArcShare`. Each arc is its own `Path` arc (`buildArcPath`), never a dashed circle
 * (R4); the centre figure is React Native text. A tap on an arc, or on a track that has a
 * tooltip, selects it: the tooltip's notch points at the finger and its box is clamped inside the
 * row (DESIGN.md Selection and tooltips). A second tap on the same mark, or a tap on nothing,
 * drops it. The accessible name is `title`; the legend beside it is the card's.
 */
export function DonutChart({
  title,
  layout,
  size,
  arcs,
  centerText,
  centerColorVar,
  track,
  hasTrack = true,
  minArcShare = MIN_ARC_SHARE,
  testID,
}: DonutChartProps): React.JSX.Element {
  const chartId = useId();
  const rowWidth = useChartContentWidth();
  const donutLeft = (rowWidth - size) / 2;
  const geometry = useMemo(() => resolveDonutGeometry(layout, size), [layout, size]);
  const center = geometry.center;
  const placed = useMemo(
    () => layoutDonutArcs(arcs, layout, minArcShare),
    [arcs, layout, minArcShare],
  );
  const dataKey = `${title}|${arcs.map((arc) => arc.id).join(',')}`;

  const marks = useMemo(
    () => (
      <>
        {hasTrack ? (
          <Circle
            cx={center}
            cy={center}
            r={geometry.track.radius}
            fill="none"
            stroke={FIN_COLORS.fill}
            strokeWidth={geometry.track.width}
          />
        ) : null}
        {placed.map((arc) => {
          const ring = geometry.rings[layout === 'rings' ? arc.index : 0];
          const input = arcs[arc.index];
          if (ring === undefined || input === undefined) return null;
          const path = buildArcPath(center, center, ring.radius, arc.start, arc.length);
          return path ? (
            <Path
              key={arc.id}
              d={path}
              fill="none"
              stroke={resolveFinancialsColor(input.colorVar)}
              strokeWidth={ring.width}
            />
          ) : null;
        })}
      </>
    ),
    [hasTrack, center, geometry, placed, layout, arcs],
  );

  const [selection, setSelection] = useChartSelection<DonutSelection>(chartId);
  const shown = selection !== null && selection.key === dataKey ? selection : null;
  const selectedArc =
    shown === null || shown.target === TRACK_TARGET
      ? null
      : (arcs.find((arc) => arc.id === shown.target) ?? null);
  const isTrackSelected = shown !== null && shown.target === TRACK_TARGET && track !== undefined;

  const handlePress = (x: number, y: number): void => {
    const hit = findDonutHit(geometry, layout, placed, x - center, y - center, track !== undefined);
    const target = hit === null ? null : hit.kind === 'track' ? TRACK_TARGET : hit.arc.id;
    setSelection(
      target === null || target === shown?.target ? null : { key: dataKey, target, x, y },
    );
  };

  const centreColor =
    centerColorVar === undefined ? FIN_COLORS.ink : resolveFinancialsColor(centerColorVar);
  return (
    <View testID={testID} style={[styles.row, { width: rowWidth, height: size }]}>
      <View
        accessible={true}
        accessibilityRole="image"
        accessibilityLabel={title}
        style={[styles.donut, { left: donutLeft, width: size, height: size }]}
      >
        <Svg width={size} height={size}>
          {marks}
        </Svg>
        {centerText === undefined ? null : (
          <View pointerEvents="none" style={styles.centre}>
            <Text
              allowFontScaling={false}
              numberOfLines={1}
              style={[
                toChartTextStyle(CENTRE_FONT),
                { color: centreColor },
                centerColorVar === undefined ? null : styles.centreSeries,
              ]}
            >
              {centerText}
            </Text>
          </View>
        )}
        <ChartPressLayer left={0} top={0} width={size} height={size} onPress={handlePress} />
      </View>
      {shown === null || (selectedArc === null && !isTrackSelected) ? null : (
        <ChartTooltip
          key={shown.target}
          testID="chart-tooltip"
          anchor={{ x: donutLeft + shown.x, y: shown.y }}
          boxWidth={rowWidth}
        >
          {selectedArc !== null ? (
            <TooltipSeriesRow
              label={selectedArc.label}
              colorVar={selectedArc.swatchColorVar ?? selectedArc.colorVar}
              text={selectedArc.valueText}
              unit={selectedArc.unit ?? null}
              shareText={selectedArc.shareText ?? null}
            />
          ) : track !== undefined ? (
            <TooltipSeriesRow
              label={track.label}
              colorVar={DONUT_TRACK_COLOR_VAR}
              text={track.valueText}
              unit={track.unit ?? null}
            />
          ) : null}
        </ChartTooltip>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  row: { position: 'relative' },
  donut: { position: 'absolute', top: 0 },
  centre: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    alignItems: 'center',
    justifyContent: 'center',
  },
  centreSeries: { fontWeight: '600' },
});
