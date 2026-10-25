import { useId, useMemo } from 'react';
import { Platform, StyleSheet, View } from 'react-native';
import Svg, { Defs, G, Path, Text as SvgText, TextPath } from 'react-native-svg';

import type {
  FundExposureGroup,
  FundExposureMember,
  FundExposureModel,
} from '../../../../../procharts/features/financials/lib/fund/fund-exposure.ts';
import { buildArcPath } from '../../lib/chart-arcs';
import { FIN_COLORS, mixColors, resolveFinancialsColor } from '../../lib/financials-colors';
import { finLayout } from '../../lib/financials-layout';
import {
  buildFundArcLabelPath,
  describeFundExposure,
  findFundSunburstMember,
  FUND_SUNBURST,
  FUND_SUNBURST_ARC_LABEL_MIN_LENGTH,
  FUND_SUNBURST_BOX_HEIGHT,
  FUND_SUNBURST_PHONE_LABEL_LEADING,
  layoutFundSunburstLabels,
} from '../../lib/financials-view-models';
import { ChartPressLayer } from './chart-press-layer';
import { useChartSelection } from './chart-selection';
import { ChartTooltip, TooltipSeriesRow } from './chart-tooltip';
import { useChartContentWidth } from './use-chart-geometry';

/** The drawing's width on screen: the 320 × 344 box at 200 × 215. */
const DRAWING_WIDTH = finLayout.sunburstWidth;
/** The 320 × 344 box's centre, in its own units. */
const CENTRE = FUND_SUNBURST.size / 2;
/** Box units per screen point: the 320-unit box draws 200 wide (× 0.625). */
const BOX_UNITS_PER_POINT = FUND_SUNBURST.size / DRAWING_WIDTH;
/** The ring's centre on screen, from the drawing's top-left: (100, 100). */
const CENTRE_POINT = CENTRE / BOX_UNITS_PER_POINT;

/**
 * The sunburst's text in box units (gallery `.pc-native-fin-fund-sunburst`): member names 16, the
 * group's name along its arc 13 tracked 1, the centre title 19.2 at 600, all in ink.
 */
const SUNBURST_TEXT = {
  memberSize: 16,
  arcSize: 13,
  arcTracking: 1,
  centreSize: 19.2,
} as const;

/**
 * "Exposure type" sits on its alphabetic baseline this far under the centre (box units), so its
 * ink lands where the gallery's `dominant-baseline="central"` text does (react-native-svg draws no
 * baseline props on iOS): measured on Expo web against the gallery, ink rows and centroid equal.
 */
const CENTRE_TITLE_BASELINE_SHIFT = 8.4;

/**
 * SVG text on the web inherits no font from the app and falls back to the browser's serif; native
 * draws the system face on its own (`--mobile-font-family`, as the price chart's axis does).
 */
const SVG_FONT_FAMILY = Platform.select({
  web: '-apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif',
  default: undefined,
});

/** A selected member arc, by its id, and the tap that selected it, from the drawing's top-left. */
interface SunburstSelection {
  id: string;
  x: number;
  y: number;
}

/**
 * The exposure sunburst (the web's `FundSunburst`, gallery `?view=profile`): the 320 × 344 box drawn
 * 200 × 215 and centred, its empty foot (15) taken back by the list under it. The group ring inside
 * in a 32% tint of each group's colour, the member ring outside in the full colour, each arc a path
 * (`buildArcPath`, no `pathLength` on iOS); "Exposure type" in the centre, a group's name along its
 * inner arc when the arc spans a quarter or more, the three largest members named outside. Those
 * names reach past the box's sides, as the gallery's `overflow: visible` drawing lets them; an
 * `Svg` clips to its own frame, so it takes the content width and its view box widens by the same
 * box units a side, the ring staying where the 200 box puts it. A tap on a member arc selects it
 * (DESIGN.md Selection and tooltips): the arc darkens to 80% on ink and the tooltip names the
 * member, its group's dot and its weight, its notch on the tap.
 */
export function FundSunburst({ model }: { model: FundExposureModel }): React.JSX.Element {
  const chartId = useId();
  const pathIdBase = `sunburst${chartId.replace(/[^a-zA-Z0-9]/g, '')}`;
  const contentWidth = useChartContentWidth();
  const canvasWidth = Math.max(contentWidth, DRAWING_WIDTH);
  /** The 200 drawing's left edge in the content width (85 at a 402 window). */
  const drawingLeft = (canvasWidth - DRAWING_WIDTH) / 2;
  const viewBox = [
    -drawingLeft * BOX_UNITS_PER_POINT,
    0,
    canvasWidth * BOX_UNITS_PER_POINT,
    FUND_SUNBURST_BOX_HEIGHT,
  ].join(' ');

  const groupsById = useMemo(
    () => new Map(model.groups.map((group) => [group.id, group])),
    [model],
  );
  const membersById = useMemo(
    () =>
      new Map(
        model.groups.flatMap((group) =>
          group.members.map((member): [string, { group: FundExposureGroup; member: FundExposureMember }] => [
            member.id,
            { group, member },
          ]),
        ),
      ),
    [model],
  );

  const [selection, setSelection] = useChartSelection<SunburstSelection>(chartId);
  const selected = selection === null ? null : (membersById.get(selection.id) ?? null);
  const selectedId = selected === null ? null : selected.member.id;

  // The arcs draw again on a selection (the selected one darkens); the text does not.
  const arcs = useMemo(
    () =>
      model.arcs.map((arc) => {
        const ring = arc.ring === 'inner' ? FUND_SUNBURST.inner : FUND_SUNBURST.outer;
        const color = resolveFinancialsColor(groupsById.get(arc.group)?.colorVar ?? '--viz-series-3');
        const stroke =
          arc.ring === 'inner'
            ? mixColors(color, FIN_COLORS.bg, 0.32)
            : arc.id === selectedId
              ? mixColors(color, FIN_COLORS.ink, 0.8)
              : color;
        const path = buildArcPath(CENTRE, CENTRE, ring.radius, arc.start, arc.length);
        return path ? (
          <Path
            key={`${arc.ring}:${arc.id}`}
            d={path}
            fill="none"
            stroke={stroke}
            strokeWidth={ring.width}
          />
        ) : null;
      }),
    [model, groupsById, selectedId],
  );

  const text = useMemo(() => {
    const leading = FUND_SUNBURST_PHONE_LABEL_LEADING;
    return (
      <>
        {model.arcs
          .filter((arc) => arc.ring === 'inner' && arc.length >= FUND_SUNBURST_ARC_LABEL_MIN_LENGTH)
          .map((arc) => {
            const pathId = `${pathIdBase}${arc.id.replace(/[^a-zA-Z0-9]/g, '')}`;
            return (
              <G key={arc.id}>
                <Defs>
                  <Path id={pathId} d={buildFundArcLabelPath(arc)} />
                </Defs>
                <SvgText
                  fill={FIN_COLORS.ink}
                  fontFamily={SVG_FONT_FAMILY}
                  fontSize={SUNBURST_TEXT.arcSize}
                  letterSpacing={SUNBURST_TEXT.arcTracking}
                  textAnchor="middle"
                >
                  <TextPath href={`#${pathId}`} startOffset="50%">
                    {groupsById.get(arc.group)?.label ?? ''}
                  </TextPath>
                </SvgText>
              </G>
            );
          })}
        <SvgText
          x={CENTRE}
          y={CENTRE + CENTRE_TITLE_BASELINE_SHIFT}
          fill={FIN_COLORS.ink}
          fontFamily={SVG_FONT_FAMILY}
          fontSize={SUNBURST_TEXT.centreSize}
          fontWeight="600"
          textAnchor="middle"
        >
          Exposure type
        </SvgText>
        {layoutFundSunburstLabels(model, leading).flatMap((label) =>
          label.lines.map((line, index) => (
            <SvgText
              key={`${label.id}:${index}`}
              x={label.x}
              y={label.y + index * leading}
              fill={FIN_COLORS.ink}
              fontFamily={SVG_FONT_FAMILY}
              fontSize={SUNBURST_TEXT.memberSize}
              textAnchor={label.anchor}
            >
              {line}
            </SvgText>
          )),
        )}
      </>
    );
  }, [model, groupsById, pathIdBase]);

  const handlePress = (x: number, y: number): void => {
    const arc = findFundSunburstMember(
      model,
      (x - CENTRE_POINT) * BOX_UNITS_PER_POINT,
      (y - CENTRE_POINT) * BOX_UNITS_PER_POINT,
    );
    setSelection(arc === null || arc.id === selectedId ? null : { id: arc.id, x, y });
  };

  return (
    <View testID="fund-sunburst" style={styles.box}>
      <View
        accessible={true}
        accessibilityRole="image"
        accessibilityLabel={describeFundExposure(model)}
        style={styles.drawing}
      >
        <View pointerEvents="none" style={[styles.canvas, { left: -drawingLeft }]}>
          <Svg width={canvasWidth} height={finLayout.sunburstHeight} viewBox={viewBox}>
            {arcs}
            {text}
          </Svg>
        </View>
        <ChartPressLayer
          left={0}
          top={0}
          width={DRAWING_WIDTH}
          height={finLayout.sunburstHeight}
          onPress={handlePress}
        />
      </View>
      {selection === null || selected === null ? null : (
        <ChartTooltip
          key={selected.member.id}
          testID="chart-tooltip"
          anchor={{ x: drawingLeft + selection.x, y: selection.y }}
          boxWidth={canvasWidth}
        >
          <TooltipSeriesRow
            label={selected.member.name}
            colorVar={selected.group.colorVar}
            text={selected.member.text}
            unit={null}
          />
        </ChartTooltip>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  box: { alignItems: 'center', marginBottom: finLayout.sunburstBottom },
  drawing: { width: DRAWING_WIDTH, height: finLayout.sunburstHeight },
  canvas: { position: 'absolute', top: 0 },
});
