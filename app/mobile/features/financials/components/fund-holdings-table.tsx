import { memo, useEffect, useMemo, useState } from 'react';
import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { layout } from '../../../theme/tokens';
import { FIN_COLORS } from '../lib/financials-colors';
import { finLayout, finType } from '../lib/financials-layout';
import {
  buildFundHoldingRows,
  DEFAULT_FUND_HOLDINGS_SORT,
  describeFundHoldingsCut,
  nextFundHoldingsSort,
  sortFundHoldingRows,
} from '../lib/financials-view-models';
import { FinancialsGlyph } from './financials-glyph';

type FundHoldings = Parameters<typeof buildFundHoldingRows>[0];
type FundHoldingRow = ReturnType<typeof buildFundHoldingRows>[number];
type FundHoldingsSort = Parameters<typeof sortFundHoldingRows>[1];
type FundHoldingsSortKey = FundHoldingsSort['key'];

/**
 * The tab opens on Weight %, largest first: the stored order (the web's
 * `DEFAULT_FUND_HOLDINGS_SORT`, which the shared view models do not re-export).
 */

const COLUMNS: readonly { key: FundHoldingsSortKey; label: string }[] = [
  { key: 'symbol', label: 'Symbol' },
  { key: 'weight', label: 'Weight %' },
  { key: 'shares', label: 'Shares' },
  { key: 'marketValue', label: 'Market value' },
];
const [SYMBOL_COLUMN, ...VALUE_COLUMNS] = COLUMNS;

/**
 * Rows drawn with the tab: more than a phone shows. The rest (a fund has up to 1,000) mount the
 * next frame, so opening Holdings paints at once (SPY's 505 rows take about 440 ms to mount in an
 * iOS Release build).
 */
const FIRST_PAINT_ROWS = 40;

/** `box-shadow: 6px 0 6px -6px var(--fin-seam)` on every frozen cell. */
const SEAM_SHADOW = [
  { offsetX: 6, offsetY: 0, blurRadius: 6, spreadDistance: -6, color: FIN_COLORS.seam },
];

/**
 * The Holdings table (`.pc-native-fin-fund-holdings`): a frozen 160px Symbol column with the seam
 * shade beside three 140px figure columns that scroll sideways as one, run to the screen's edges.
 * Every stored row (up to 1,000), Weight % descending; a head button sorts by its column as on the
 * web, the sorted one in ink at 500 with its arrow. A list cut at 1,000 ends with its note.
 */
function FundHoldingsTableComponent({ holdings }: { holdings: FundHoldings }): React.JSX.Element {
  const [sort, setSort] = useState<FundHoldingsSort>(DEFAULT_FUND_HOLDINGS_SORT);
  const rows = useMemo(() => buildFundHoldingRows(holdings), [holdings]);
  const sortedRows = useMemo(() => sortFundHoldingRows(rows, sort), [rows, sort]);
  const [isComplete, setIsComplete] = useState(rows.length <= FIRST_PAINT_ROWS);
  useEffect(() => {
    if (isComplete) return undefined;
    const frame = requestAnimationFrame(() => setIsComplete(true));
    return (): void => cancelAnimationFrame(frame);
  }, [isComplete]);
  const shownRows = isComplete ? sortedRows : sortedRows.slice(0, FIRST_PAINT_ROWS);
  const cut = describeFundHoldingsCut(holdings);
  const unit = holdings.currency;
  const handleSortPress = (key: FundHoldingsSortKey): void =>
    setSort((current) => nextFundHoldingsSort(current, key));
  const name =
    cut === null
      ? 'Fund composition'
      : `Fund composition, the ${rows.length.toLocaleString('en-US')} largest of ${(holdings.total ?? rows.length).toLocaleString('en-US')} holdings`;

  return (
    <View>
      <View testID="fund-holdings-table" accessibilityLabel={name} style={styles.table}>
        <View style={styles.frozen}>
          <View style={styles.headRow}>
            <View style={[styles.symbolCell, styles.frozenCell]}>
              {SYMBOL_COLUMN ? (
                <SortButton column={SYMBOL_COLUMN} sort={sort} onSortPress={handleSortPress} />
              ) : null}
            </View>
          </View>
          {shownRows.map((row) => (
            <View key={row.index} style={styles.row}>
              <SymbolCell row={row} />
            </View>
          ))}
        </View>
        <ScrollView
          testID="fund-holdings-scroll"
          horizontal
          showsHorizontalScrollIndicator={false}
          style={styles.values}
        >
          <View>
            <View style={[styles.headRow, styles.valueRow]}>
              {VALUE_COLUMNS.map((column, index) => (
                <View
                  key={column.key}
                  style={[styles.valueCell, index === VALUE_COLUMNS.length - 1 && styles.lastCell]}
                >
                  <SortButton column={column} sort={sort} onSortPress={handleSortPress} />
                </View>
              ))}
            </View>
            {shownRows.map((row) => (
              <View key={row.index} style={[styles.row, styles.valueRow]}>
                <View style={styles.valueCell}>
                  <Text style={styles.value} numberOfLines={1}>
                    {row.weightText}
                  </Text>
                </View>
                <View style={styles.valueCell}>
                  <Text style={styles.value} numberOfLines={1}>
                    {row.sharesText}
                  </Text>
                </View>
                <View style={[styles.valueCell, styles.lastCell, styles.unitCell]}>
                  <Text style={styles.value} numberOfLines={1}>
                    {row.marketValueText}
                  </Text>
                  {unit === null || row.marketValue === null ? null : (
                    <Text style={styles.unit}>{unit.toUpperCase()}</Text>
                  )}
                </View>
              </View>
            ))}
          </View>
        </ScrollView>
      </View>
      {cut === null ? null : <Text style={styles.note}>{cut}</Text>}
    </View>
  );
}

/** A head button: a 44px-tall touch area; the sorted column's arrow 4 before its label. */
function SortButton({
  column,
  sort,
  onSortPress,
}: {
  column: (typeof COLUMNS)[number];
  sort: FundHoldingsSort;
  onSortPress: (key: FundHoldingsSortKey) => void;
}): React.JSX.Element {
  const isActive = sort.key === column.key;
  return (
    <Pressable
      testID={`fund-holdings-sort-${column.key}`}
      accessibilityRole="button"
      accessibilityLabel={isActive ? `${column.label}, sorted ${sort.direction}` : column.label}
      onPress={() => onSortPress(column.key)}
      style={styles.sort}
    >
      {({ pressed }) => {
        const color = isActive || pressed ? FIN_COLORS.ink : FIN_COLORS.inkMuted;
        return (
          <>
            {isActive ? (
              <FinancialsGlyph
                name={sort.direction === 'descending' ? 'sort-down' : 'sort-up'}
                size={finLayout.holdingsSortIcon}
                color={color}
              />
            ) : null}
            <Text style={[styles.sortLabel, { color }, isActive && styles.sortLabelActive]}>
              {column.label}
            </Text>
          </>
        );
      }}
    </Pressable>
  );
}

/**
 * The frozen cell: the logo letter and the ticker chip, the name read after the ticker for screen
 * readers; a row without a ticker (cash, an unlisted right) shows its name.
 */
function SymbolCell({ row }: { row: FundHoldingRow }): React.JSX.Element {
  return (
    <View style={[styles.symbolCell, styles.frozenCell]}>
      <View style={styles.logo} aria-hidden={true}>
        <Text style={styles.logoLetter}>{row.logo}</Text>
      </View>
      {row.ticker === null ? (
        <Text testID="fund-holdings-symbol" style={styles.name} numberOfLines={1}>
          {row.name}
        </Text>
      ) : (
        <Text
          testID="fund-holdings-symbol"
          style={styles.ticker}
          numberOfLines={1}
          accessibilityLabel={`${row.ticker}, ${row.name}`}
        >
          {row.ticker}
        </Text>
      )}
    </View>
  );
}

/** Memoized: the page's scroll and tab state never re-render the 1,000 rows. */
export const FundHoldingsTable = memo(FundHoldingsTableComponent);

const styles = StyleSheet.create({
  table: { flexDirection: 'row', marginHorizontal: -layout.inset },
  frozen: { width: finLayout.holdingsSymbolColumn, zIndex: 1 },
  headRow: {
    height: finLayout.holdingsHeadRow,
    borderTopWidth: 1,
    borderBottomWidth: 1,
    borderColor: FIN_COLORS.ruleStrong,
  },
  row: {
    height: finLayout.holdingsRow,
    borderBottomWidth: 1,
    borderBottomColor: FIN_COLORS.rule,
  },
  frozenCell: { flex: 1, backgroundColor: FIN_COLORS.bg, boxShadow: SEAM_SHADOW },
  symbolCell: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: finLayout.holdingsSymbolGap,
    paddingLeft: layout.inset,
    paddingRight: finLayout.holdingsCellEnd,
  },
  values: { flex: 1 },
  valueRow: { flexDirection: 'row' },
  valueCell: {
    width: finLayout.holdingsValueColumn,
    paddingRight: finLayout.holdingsCellEnd,
    alignItems: 'flex-end',
    justifyContent: 'center',
  },
  lastCell: { paddingRight: layout.inset },
  unitCell: {
    flexDirection: 'row',
    alignItems: 'baseline',
    justifyContent: 'flex-end',
    alignSelf: 'center',
    gap: finLayout.holdingsUnitGap,
  },
  value: { color: FIN_COLORS.ink, fontVariant: ['tabular-nums'], ...finType.cell },
  unit: { color: FIN_COLORS.ink, ...finType.holdingsUnit },
  sort: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: finLayout.holdingsSortGap,
    minHeight: layout.touch,
  },
  sortLabel: finType.cell,
  sortLabelActive: { fontWeight: '500' },
  logo: {
    width: finLayout.holdingsLogo,
    height: finLayout.holdingsLogo,
    borderRadius: finLayout.holdingsLogo / 2,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: FIN_COLORS.fill,
  },
  logoLetter: { color: FIN_COLORS.inkMuted, fontWeight: '600', ...finType.holdingsLogo },
  ticker: {
    flexShrink: 1,
    paddingVertical: finLayout.holdingsTickerPaddingY,
    paddingHorizontal: finLayout.holdingsTickerPaddingX,
    borderRadius: finLayout.holdingsTickerRadius,
    overflow: 'hidden',
    backgroundColor: FIN_COLORS.fill,
    color: FIN_COLORS.ink,
    fontWeight: '600',
    ...finType.holdingsTicker,
  },
  name: { flexShrink: 1, color: FIN_COLORS.ink, ...finType.cell },
  note: { marginTop: finLayout.holdingsNoteTop, color: FIN_COLORS.inkMuted, ...finType.holdingsNote },
});
