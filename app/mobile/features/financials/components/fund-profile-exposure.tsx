import { Pressable, StyleSheet, Text, View } from 'react-native';

import type { FundDocumentState } from '../../../../procharts/features/financials/lib/fund/fund-document.ts';
import type { TradingViewFundDocument } from '../../../../../packages/scanner-core/src/financials/document.ts';
import { layout } from '../../../theme/tokens';
import { FIN_COLORS, resolveFinancialsColor } from '../lib/financials-colors';
import { finLayout, finType } from '../lib/financials-layout';
import {
  buildFundExposure,
  buildFundHoldingRows,
  buildFundRegionRows,
  describeFundHoldingsAsOf,
  describeFundHoldingsTotal,
  formatPercentFigure,
} from '../lib/financials-view-models';
import { FundSunburst } from './charts/fund-sunburst';
import { FinSection } from './fin-section';
import { FinancialsGlyph } from './financials-glyph';
import { UnavailableLine } from './financials-state';
import { FUND_DATA_UNAVAILABLE, FundSectionSpinner } from './fund-profile-states';

const TITLE = "What's in the fund";
const TOP_HOLDINGS = 10;
const TOP_WEIGHT_COLOR = resolveFinancialsColor('--viz-series-4');

/**
 * One row of an exposure or region list (`.pc-native-fin-fund-list-row`): 40 tall, the label and
 * its value on one line, ruled under but the last. A group row leads with its 8px dot and is set
 * at 600; a member row starts 16 in.
 */
function ListRow({
  label,
  value,
  dotColor = null,
  isLast,
}: {
  label: string;
  value: string;
  /** A group's series colour: the row is the group's own, with its dot. */
  dotColor?: string | null;
  isLast: boolean;
}): React.JSX.Element {
  const isGroup = dotColor !== null;
  return (
    <View
      style={[styles.listRow, isGroup ? styles.groupRow : styles.memberRow, isLast && styles.lastRow]}
    >
      {isGroup ? <View style={[styles.dot, { backgroundColor: dotColor }]} /> : null}
      <Text style={[styles.listLabel, isGroup && styles.groupText]} numberOfLines={1}>
        {label}
      </Text>
      <Text style={[styles.listValue, isGroup && styles.groupText]}>{value}</Text>
    </View>
  );
}

/** "Breakdown by region", "Top 10 holdings": 16/600, 32 above and 12 below. */
function Subhead({ text, isFirst }: { text: string; isFirst: boolean }): React.JSX.Element {
  return (
    <Text style={[styles.subhead, isFirst && styles.firstSubhead]} accessibilityRole="header">
      {text}
    </Text>
  );
}

/**
 * Top 10 holdings (`.pc-native-fin-fund-top10`): one table ruled 8 past the content, the Symbol and
 * Weight head over ten 49px rows (logo letter, name, ticker chip); the Top 10 weight meter, its
 * caption and the total; "See all holdings", which opens the Holdings tab.
 */
function TopHoldings({
  document,
  isFirst,
  onHoldingsOpen,
}: {
  document: TradingViewFundDocument;
  isFirst: boolean;
  onHoldingsOpen: () => void;
}): React.JSX.Element {
  const { holdings } = document;
  const rows = buildFundHoldingRows(holdings).slice(0, TOP_HOLDINGS);
  const weight = holdings.weightTop10;
  return (
    <>
      <Subhead text="Top 10 holdings" isFirst={isFirst} />
      <View style={styles.top10} accessibilityLabel="Top 10 holdings">
        <View style={[styles.top10Row, styles.top10Head]}>
          <Text style={styles.headText}>Symbol</Text>
          <Text style={styles.headText}>Weight</Text>
        </View>
        {rows.map((row) => (
          <View key={row.index} style={[styles.top10Row, styles.holdingRow]}>
            <View style={styles.symbol}>
              <View
                style={styles.logo}
                accessibilityElementsHidden
                importantForAccessibility="no-hide-descendants"
              >
                <Text style={styles.logoLetter}>{row.logo}</Text>
              </View>
              <Text style={styles.name} numberOfLines={1}>
                {row.name}
              </Text>
              {row.ticker === null ? null : (
                <View style={styles.ticker}>
                  <Text style={styles.tickerText}>{row.ticker}</Text>
                </View>
              )}
            </View>
            <Text style={styles.weight}>{row.weightText}</Text>
          </View>
        ))}
      </View>
      {weight === null ? null : (
        <View
          style={styles.meter}
          accessibilityRole="progressbar"
          accessibilityLabel="Top 10 weight"
          accessibilityValue={{ min: 0, max: 100, now: weight }}
        >
          <View style={[styles.meterFill, { width: `${Math.min(100, Math.max(0, weight))}%` }]} />
        </View>
      )}
      <View style={[styles.caption, weight === null && styles.captionWithoutMeter]}>
        <View style={[styles.dot, styles.captionDot]} />
        <Text style={styles.captionText}>
          {'Top 10 weight '}
          <Text style={styles.captionValue}>{formatPercentFigure(weight)}</Text>
        </Text>
      </View>
      <Text style={[styles.captionText, styles.total]}>{describeFundHoldingsTotal(holdings)}</Text>
      <Pressable
        testID="fund-see-all-holdings"
        accessibilityRole="button"
        onPress={onHoldingsOpen}
        style={styles.seeAll}
      >
        {({ pressed }) => (
          <>
            <Text style={[styles.seeAllText, pressed && styles.seeAllPressed]}>See all holdings</Text>
            <FinancialsGlyph name="see-all-chev" size={18} color={FIN_COLORS.link} />
          </>
        )}
      </Pressable>
    </>
  );
}

/**
 * What's in the fund (`.pc-native-fin-fund-*`): under the holdings date, the exposure sunburst and
 * its lists (the first 32 under the drawing's ring), then Breakdown by region and Top 10 holdings.
 * A block the socket did not publish is left out; with none of the three the section goes. Loading
 * keeps the title over a spinner; an unavailable fund document keeps it over the website's line.
 */
export function FundExposureSection({
  fund,
  onHoldingsOpen,
}: {
  fund: FundDocumentState<TradingViewFundDocument>;
  onHoldingsOpen: () => void;
}): React.JSX.Element | null {
  if (fund.status !== 'ready') {
    return (
      <FinSection testID="fund-exposure" title={TITLE} variant="fund">
        {fund.status === 'loading' ? (
          <FundSectionSpinner label={TITLE} />
        ) : (
          <UnavailableLine text={FUND_DATA_UNAVAILABLE} />
        )}
      </FinSection>
    );
  }
  const { document } = fund;
  const exposure = buildFundExposure(document.exposure);
  const regions = buildFundRegionRows(document.regions);
  const hasHoldings = document.holdings.status === 'ok' && document.holdings.rows.length > 0;
  if (exposure === null && regions === null && !hasHoldings) return null;
  const asOf = describeFundHoldingsAsOf(document.holdings);
  return (
    <FinSection testID="fund-exposure" title={TITLE} sub={asOf ?? undefined} variant="fund">
      <>
        {exposure === null ? null : <FundSunburst model={exposure} />}
        {exposure?.groups.map((group, index) => (
          <View
            key={group.id}
            style={index > 0 ? styles.nextList : styles.firstList}
            accessibilityRole="list"
            accessibilityLabel={group.label}
          >
            <ListRow
              label={group.label}
              value={group.text}
              dotColor={resolveFinancialsColor(group.colorVar)}
              isLast={group.members.length === 0}
            />
            {group.members.map((member, memberIndex) => (
              <ListRow
                key={member.id}
                label={member.name}
                value={member.text}
                isLast={memberIndex === group.members.length - 1}
              />
            ))}
          </View>
        ))}
        {regions === null ? null : (
          <>
            <Subhead text="Breakdown by region" isFirst={exposure === null} />
            <View accessibilityRole="list" accessibilityLabel="Breakdown by region">
              {regions.map((region, index) => (
                <ListRow
                  key={region.region}
                  label={region.label}
                  value={region.text}
                  isLast={index === regions.length - 1}
                />
              ))}
            </View>
          </>
        )}
        {hasHoldings ? (
          <TopHoldings
            document={document}
            isFirst={exposure === null && regions === null}
            onHoldingsOpen={onHoldingsOpen}
          />
        ) : null}
      </>
    </FinSection>
  );
}

const styles = StyleSheet.create({
  firstList: { marginTop: finLayout.sunburstListTop },
  nextList: { marginTop: finLayout.fundListGap },
  listRow: {
    height: finLayout.fundListRow,
    flexDirection: 'row',
    alignItems: 'center',
    columnGap: 8,
    borderBottomWidth: 1,
    borderBottomColor: FIN_COLORS.rule,
  },
  groupRow: { paddingLeft: 0 },
  memberRow: { paddingLeft: finLayout.fundListIndent },
  lastRow: { borderBottomColor: 'transparent' },
  dot: {
    width: finLayout.fundDot,
    height: finLayout.fundDot,
    borderRadius: finLayout.fundDot / 2,
  },
  listLabel: { flex: 1, minWidth: 0, color: FIN_COLORS.ink, ...finType.cell },
  listValue: { color: FIN_COLORS.ink, fontVariant: ['tabular-nums'], ...finType.cell },
  groupText: { fontWeight: '600' },
  subhead: {
    marginTop: finLayout.fundSubheadTop,
    marginBottom: finLayout.fundSubheadBottom,
    color: FIN_COLORS.ink,
    fontWeight: '600',
    ...finType.cardTitle,
  },
  // First under the head, the sub-head's 32 and the head's 24 collapse to 32, as in CSS.
  firstSubhead: { marginTop: finLayout.fundSubheadTop - finLayout.fundSectionHeadBottom },
  top10: { marginHorizontal: -finLayout.top10Bleed },
  top10Row: {
    flexDirection: 'row',
    alignItems: 'center',
    columnGap: 8,
    paddingHorizontal: finLayout.top10Bleed,
    borderBottomWidth: 1,
    borderBottomColor: FIN_COLORS.rule,
  },
  top10Head: { height: finLayout.top10HeadRow, justifyContent: 'space-between' },
  holdingRow: { height: finLayout.top10Row },
  headText: { color: FIN_COLORS.inkMuted, ...finType.cell },
  symbol: {
    flex: 1,
    minWidth: 0,
    flexDirection: 'row',
    alignItems: 'center',
    gap: finLayout.holdingsSymbolGap,
  },
  logo: {
    width: finLayout.holdingsLogo,
    height: finLayout.holdingsLogo,
    borderRadius: finLayout.holdingsLogo / 2,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: FIN_COLORS.fill,
  },
  logoLetter: { color: FIN_COLORS.inkMuted, fontWeight: '600', ...finType.holdingsLogo },
  name: { flexShrink: 1, color: FIN_COLORS.ink, ...finType.cell },
  ticker: {
    flexShrink: 0,
    paddingHorizontal: finLayout.holdingsTickerPaddingX,
    paddingVertical: finLayout.holdingsTickerPaddingY,
    borderRadius: finLayout.holdingsTickerRadius,
    backgroundColor: FIN_COLORS.fill,
  },
  tickerText: { color: FIN_COLORS.ink, fontWeight: '600', ...finType.holdingsTicker },
  weight: { color: FIN_COLORS.ink, fontVariant: ['tabular-nums'], ...finType.cell },
  meter: {
    height: finLayout.meterHeight,
    marginTop: finLayout.meterTop,
    borderRadius: finLayout.meterRadius,
    overflow: 'hidden',
    backgroundColor: FIN_COLORS.fill,
  },
  meterFill: { height: '100%', backgroundColor: TOP_WEIGHT_COLOR },
  caption: { flexDirection: 'row', alignItems: 'flex-start', marginTop: finLayout.meterLineTop },
  captionWithoutMeter: { marginTop: finLayout.meterTop },
  // The 8px dot sits on the 14px text's baseline: 6 under the line's top, 4 before the words.
  captionDot: { marginTop: 6, marginRight: 4, backgroundColor: TOP_WEIGHT_COLOR },
  captionText: { color: FIN_COLORS.ink, fontWeight: '500', ...finType.cell },
  captionValue: { color: TOP_WEIGHT_COLOR, fontVariant: ['tabular-nums'] },
  total: { marginTop: finLayout.meterLineTop },
  seeAll: {
    flexDirection: 'row',
    alignItems: 'center',
    alignSelf: 'flex-start',
    gap: 2,
    minHeight: layout.touch,
    marginTop: finLayout.seeAllTop,
    marginBottom: -finLayout.fundControlOverhangY,
  },
  seeAllText: { color: FIN_COLORS.link, fontWeight: '600', ...finType.cardTitle },
  seeAllPressed: { textDecorationLine: 'underline' },
});
