/**
 * What's in the fund (design/gallery/components/financials-profile.html, financials-charts.html
 * § sunburst): the exposure list and the two-ring sunburst beside it. Pure.
 *
 * - Groups are TradingView's: "Stocks" holds the socket's Stock type's members, "Bonds, Cash &
 *   Other" every other type's (Bond, Cash, Fund, Other). A group's weight is its types' weights
 *   added (BWQG: ETF 10.61 + mutual fund 0.25 + cash −0.01 = 10.86%). Members list largest first.
 * - Sunburst, in hundredths of the circle clockwise from 12 o'clock (`pathLength="100"`): each
 *   member arc is a 2° floor plus its share of the rest by weight, and a group arc spans its
 *   members, so a 0.00% member still draws (SPY's Electronic Technology 30.87% of 22 members →
 *   2° + 30.87% × 316° = 99.6°). Each arc is drawn 1px short at its ring's radius, the gap.
 */
import { formatPercentFigure } from '../../../../lib/financial-number-format.ts';
import { readPointerShare } from '../donut.ts';

import type { TradingViewFundExposure } from '../../../../../../packages/scanner-core/src/financials/document.ts';

export type FundExposureGroupId = 'stocks' | 'other';

export interface FundExposureMember {
  id: string;
  name: string;
  /** In percent, as published (negative possible). */
  weight: number | null;
  /** "29.08%", "−0.01%", "—". */
  text: string;
}

export interface FundExposureGroup {
  id: FundExposureGroupId;
  label: 'Stocks' | 'Bonds, Cash & Other';
  /** `--viz-series-3` (Stocks), `--viz-series-4` (Bonds, Cash & Other). */
  colorVar: string;
  weight: number;
  text: string;
  members: FundExposureMember[];
}

export interface FundSunburstArc {
  id: string;
  ring: 'inner' | 'outer';
  group: FundExposureGroupId;
  /** Hundredths of the circle, clockwise from 12 o'clock. */
  start: number;
  length: number;
}

export interface FundExposureModel {
  groups: FundExposureGroup[];
  arcs: FundSunburstArc[];
}

/** The two rings of the 320px sunburst: inner r 100–130, outer r 131–160. */
export const FUND_SUNBURST = {
  size: 320,
  inner: { radius: 115, width: 30 },
  outer: { radius: 145.5, width: 29 },
} as const;

const MEMBER_FLOOR_DEGREES = 2;
const GROUP_ORDER: readonly FundExposureGroupId[] = ['stocks', 'other'];
const GROUP_META: Readonly<
  Record<FundExposureGroupId, { label: FundExposureGroup['label']; colorVar: string }>
> = {
  stocks: { label: 'Stocks', colorVar: '--viz-series-3' },
  other: { label: 'Bonds, Cash & Other', colorVar: '--viz-series-4' },
};

/** 1px of arc at a ring's radius, in hundredths of the circle. */
const gapShare = (radius: number): number => (100 / (2 * Math.PI * radius)) * 1;

const byWeight = (left: FundExposureMember, right: FundExposureMember): number =>
  (right.weight ?? Number.NEGATIVE_INFINITY) - (left.weight ?? Number.NEGATIVE_INFINITY);

/** The list's groups and the sunburst's arcs, or `null` when the fund published no exposure. */
export const buildFundExposure = (exposure: TradingViewFundExposure): FundExposureModel | null => {
  if (exposure.status !== 'ok') return null;
  const collected = new Map<FundExposureGroupId, { weight: number; members: FundExposureMember[] }>();
  for (const type of exposure.types) {
    const id: FundExposureGroupId = type.name === 'Stock' ? 'stocks' : 'other';
    const group = collected.get(id) ?? { weight: 0, members: [] };
    group.weight += type.weight ?? 0;
    for (const member of type.members) {
      group.members.push({
        id: `${id}:${type.name}:${member.name}`,
        name: member.name,
        weight: member.weight,
        text: formatPercentFigure(member.weight),
      });
    }
    collected.set(id, group);
  }
  const groups = GROUP_ORDER.flatMap((id): FundExposureGroup[] => {
    const group = collected.get(id);
    if (!group || group.members.length === 0) return [];
    return [
      {
        id,
        ...GROUP_META[id],
        weight: group.weight,
        text: formatPercentFigure(group.weight),
        members: [...group.members].sort(byWeight),
      },
    ];
  });
  if (groups.length === 0) return null;

  const members = groups.flatMap((group) => group.members.map((member) => ({ group, member })));
  const totalWeight = members.reduce((sum, { member }) => sum + Math.max(0, member.weight ?? 0), 0);
  const spreadDegrees = 360 - MEMBER_FLOOR_DEGREES * members.length;
  const outerGap = gapShare(FUND_SUNBURST.outer.radius);
  const innerGap = gapShare(FUND_SUNBURST.inner.radius);
  const arcs: FundSunburstArc[] = [];
  let cursor = 0;
  for (const group of groups) {
    const groupStart = cursor;
    for (const member of group.members) {
      const weightShare = totalWeight > 0 ? Math.max(0, member.weight ?? 0) / totalWeight : 0;
      const degrees = MEMBER_FLOOR_DEGREES + weightShare * Math.max(0, spreadDegrees);
      const length = (degrees / 360) * 100;
      arcs.push({
        id: member.id,
        ring: 'outer',
        group: group.id,
        start: cursor,
        length: Math.max(0, length - outerGap),
      });
      cursor += length;
    }
    arcs.push({
      id: group.id,
      ring: 'inner',
      group: group.id,
      start: groupStart,
      length: Math.max(0, cursor - groupStart - innerGap),
    });
  }
  return { groups, arcs };
};

export interface FundSunburstLabel {
  id: string;
  /** One or two lines: a label over 12 characters breaks at its first space. */
  lines: string[];
  x: number;
  y: number;
  anchor: 'start' | 'middle' | 'end';
}

const LABEL_RADIUS = 176;
/** The label leading in the box's units. */
export const FUND_SUNBURST_LABEL_LEADING = 18;
/**
 * At phone width the box draws at 200 (× 0.625), so 25.6 units are TradingView's phone 16px line.
 */
export const FUND_SUNBURST_PHONE_LABEL_LEADING = 25.6;
const LABEL_COUNT = 3;

/**
 * The three largest members' names outside the ring at their arcs' mid-angles, in the 320 × 344
 * box (the labels hang below the ring, so the box is taller than the circle), each centred on its
 * point at `leading` per line.
 */
export const layoutFundSunburstLabels = (
  model: FundExposureModel,
  leading: number = FUND_SUNBURST_LABEL_LEADING,
): FundSunburstLabel[] => {
  const outer = new Map(
    model.arcs.filter((arc) => arc.ring === 'outer').map((arc) => [arc.id, arc]),
  );
  const center = FUND_SUNBURST.size / 2;
  return model.groups
    .flatMap((group) => group.members)
    .filter((member) => outer.has(member.id))
    .sort((left, right) => (right.weight ?? 0) - (left.weight ?? 0))
    .slice(0, LABEL_COUNT)
    .map((member) => {
      const arc = outer.get(member.id)!;
      const angle = ((arc.start + arc.length / 2) / 100) * 2 * Math.PI;
      const x = center + Math.sin(angle) * LABEL_RADIUS;
      const y = center - Math.cos(angle) * LABEL_RADIUS;
      const space = member.name.indexOf(' ');
      const lines =
        member.name.length > 12 && space > 0
          ? [member.name.slice(0, space), member.name.slice(space + 1)]
          : [member.name];
      const anchor = Math.abs(x - center) < 24 ? 'middle' : x > center ? 'start' : 'end';
      return {
        id: member.id,
        lines,
        x: Math.round(x),
        y: Math.round(y - ((lines.length - 1) * leading) / 2),
        anchor,
      };
    });
};

/** The box holds the labels that hang 24px under the ring. */
export const FUND_SUNBURST_BOX_HEIGHT = 344;
const CENTER = FUND_SUNBURST.size / 2;
/** A group's name runs along its inner arc when the arc spans at least a quarter of the circle. */
export const FUND_SUNBURST_ARC_LABEL_MIN_LENGTH = 25;
/** The arc label's baseline: inside the inner ring, under the glyphs on the lower half. */
const ARC_LABEL_RADIUS_LOWER = 120.5;
const ARC_LABEL_RADIUS_UPPER = 110.5;

/** A point on a circle, `share` in hundredths clockwise from 12 o'clock. */
const pointAt = (radius: number, share: number) => {
  const angle = (share / 100) * 2 * Math.PI;
  return {
    x: Math.round((CENTER + Math.sin(angle) * radius) * 10) / 10,
    y: Math.round((CENTER - Math.cos(angle) * radius) * 10) / 10,
  };
};

/**
 * A half-circle path centred on the arc's middle, drawn so its text stays upright: through the
 * bottom from left to right on the lower half (SPY's "Stocks"), through the top on the upper.
 */
export const buildFundArcLabelPath = (arc: FundSunburstArc): string => {
  const middle = arc.start + arc.length / 2;
  const isLower = middle > 25 && middle < 75;
  const radius = isLower ? ARC_LABEL_RADIUS_LOWER : ARC_LABEL_RADIUS_UPPER;
  const from = pointAt(radius, isLower ? middle + 25 : middle - 25);
  const to = pointAt(radius, isLower ? middle - 25 : middle + 25);
  return `M ${from.x} ${from.y} A ${radius} ${radius} 0 0 ${isLower ? 0 : 1} ${to.x} ${to.y}`;
};

/**
 * The sunburst's accessible name: SPY's "Exposure type: stocks 99.72%, bonds, cash & other
 * 0.28%".
 */
export const describeFundExposure = (model: FundExposureModel): string =>
  `Exposure type: ${model.groups
    .map((group) => `${group.label.toLowerCase()} ${group.text}`)
    .join(', ')}`;

/**
 * The member arc under a point (dx, dy) from the centre, in the box's units: on the outer ring
 * (its radius ± half its width) and within the arc's share, as the drawn stroke covers it; `null`
 * off the ring or in a gap between arcs.
 */
export const findFundSunburstMember = (
  model: FundExposureModel,
  dx: number,
  dy: number,
): FundSunburstArc | null => {
  const { outer } = FUND_SUNBURST;
  if (Math.abs(Math.hypot(dx, dy) - outer.radius) > outer.width / 2) return null;
  const share = readPointerShare(dx, dy);
  return (
    model.arcs.find(
      (arc) => arc.ring === 'outer' && share >= arc.start && share < arc.start + arc.length,
    ) ?? null
  );
};
