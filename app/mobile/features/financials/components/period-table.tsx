import { memo, useEffect, useRef, useState } from 'react';
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from 'react-native';
import Svg, { Defs, LinearGradient, Rect, Stop } from 'react-native-svg';

import { layout } from '../../../theme/tokens';
import { FIN_COLORS } from '../lib/financials-colors';
import { finLayout, finType } from '../lib/financials-layout';
import { FinancialsGlyph } from './financials-glyph';

export interface PeriodTableColumn {
  id: string;
  label: string;
  /** The period's end date under its name ("Dec 2025"). */
  dateLabel?: string | null;
  /** What a screen reader hears for the date line ("Price as of Oct 9, 2026" under Current). */
  dateAccessibilityLabel?: string;
  /** The filing document glyph before the name. */
  hasDocument?: boolean;
}

export interface PeriodTableCell {
  text: string;
  /** The year-over-year line under the value (13px, in its tone). */
  change?: { text: string; tone: 'up' | 'down' | 'flat' } | null;
  /** The value's own tone (a fund's returns); ink when absent. */
  tone?: 'up' | 'down' | 'flat' | null;
}

export interface PeriodTableRow {
  id: string;
  label: string;
  /**
   * 40, 56 with a change line, 88 for a group title after the first: from the model. A note row's
   * text wraps, never ellipsed, and the row grows to fit it.
   */
  height: number;
  /** A group title row: the row before it draws no rule (each group ends without one). */
  kind?: 'row' | 'group' | 'note';
  /** Breakdown depth: the label 38 or 60 in. */
  depth?: number;
  /** An expandable row: the chevron before the label. */
  expansion?: { isExpanded: boolean; onToggle: () => void } | null;
  /** The TradingView source badge after the label. */
  hasSourceBadge?: boolean;
  /** The badge's accessible name; "Source: TradingView" when absent. */
  sourceBadgeLabel?: string;
  /** The charted series' colour: the row takes the highlight fill and a 4px accent in it. */
  accentColor?: string | null;
  /** The row above a charted one: its rule is page-coloured. */
  isBeforeCharted?: boolean;
  /** A charted quarterly row's "YoY growth" line under the label. */
  showsYoyLabel?: boolean;
  cells: readonly PeriodTableCell[];
}

const TONE_COLORS = { up: FIN_COLORS.up, down: FIN_COLORS.down, flat: FIN_COLORS.ink } as const;
const SEAM_WIDTH = 6;
/** A note row keeps 13 under its last line: 40 = 9 above + one 18px line + 13. */
const NOTE_ROW_FOOT = finLayout.row - finLayout.rowTextTop - finType.change.lineHeight;

/**
 * A period table (DESIGN.md "Native app financials and fund Profile", Period tables): a frozen
 * label column beside the value columns, which scroll sideways as one under the header. React
 * Native has no sticky cells, so the two halves are separate columns whose rows take their height
 * from the model. A short history ends at the right edge; the table opens on its newest columns
 * (or its first, `opensAt: 'start'`), and again whenever `resetKey` changes. Once scrolled, a seam
 * shadow marks the frozen edge. A note row (a unit or guard note) wraps in the label column and
 * grows to its text, both halves taking the measured height. `returns` is a fund's Returns
 * (`.pc-native-fin-table.is-returns`): a 41px head with no top rule, the text centred in its row,
 * every value ending 20 inside its column, and the seam always shown.
 */
function PeriodTableComponent({
  name,
  leadHead,
  columns,
  rows,
  labelWidth = finLayout.labelColumn,
  columnWidth = finLayout.valueColumn,
  lastColumnWidth = finLayout.lastValueColumn,
  opensAt = 'end',
  variant = 'period',
  resetKey,
  testID,
}: {
  name: string;
  /** The label column's head: "Metrics" over "Currency: USD". */
  leadHead: { title: string; sub?: string | null };
  columns: readonly PeriodTableColumn[];
  rows: readonly PeriodTableRow[];
  labelWidth?: number;
  columnWidth?: number;
  lastColumnWidth?: number;
  opensAt?: 'end' | 'start';
  variant?: 'period' | 'returns';
  resetKey?: string;
  testID?: string;
}): React.JSX.Element {
  const isReturns = variant === 'returns';
  const headHeight = isReturns ? finLayout.returnsRow : finLayout.headerRow;
  const scrollRef = useRef<ScrollView>(null);
  const contentWidthRef = useRef(0);
  const [isScrolled, setIsScrolled] = useState(false);
  const isScrolledRef = useRef(false);
  // A note row's measured text height, by row id: both halves of the table read it.
  const [noteTextHeights, setNoteTextHeights] = useState<ReadonlyMap<string, number>>(
    () => new Map(),
  );

  const columnWidthAt = (index: number): number =>
    index === columns.length - 1 ? lastColumnWidth : columnWidth;

  const openEdge = (): void => {
    if (opensAt === 'end') scrollRef.current?.scrollToEnd({ animated: false });
    else scrollRef.current?.scrollTo({ x: 0, animated: false });
  };

  useEffect(() => {
    openEdge();
    // The open edge follows the statement, period or column set, never a re-render.
  }, [resetKey, columns.length]);

  // A new width (the first layout, another column set) opens the edge again; a row expanding or
  // collapsing changes only the height and keeps the reader's place.
  const handleContentSizeChange = (width: number): void => {
    if (width === contentWidthRef.current) return;
    contentWidthRef.current = width;
    openEdge();
  };

  const handleScroll = (event: NativeSyntheticEvent<NativeScrollEvent>): void => {
    const scrolled = event.nativeEvent.contentOffset.x > 0;
    if (scrolled !== isScrolledRef.current) {
      isScrolledRef.current = scrolled;
      setIsScrolled(scrolled);
    }
  };

  const handleNoteLayout = (rowId: string, textHeight: number): void => {
    setNoteTextHeights((heights) =>
      heights.get(rowId) === textHeight ? heights : new Map(heights).set(rowId, textHeight),
    );
  };

  const rowHeight = (row: PeriodTableRow): number => {
    const textHeight = row.kind === 'note' ? noteTextHeights.get(row.id) : undefined;
    return textHeight === undefined
      ? row.height
      : Math.max(row.height, finLayout.rowTextTop + textHeight + NOTE_ROW_FOOT);
  };
  const rowFill = (row: PeriodTableRow): object | null =>
    row.accentColor ? styles.charted : null;
  // The last row of the table, a group title and the last row of a group (the row before the next
  // group's title) draw no rule (`P` `tbody > tr:last-child`).
  const ruleColor = (row: PeriodTableRow, index: number): string =>
    index === rows.length - 1 || row.kind === 'group' || rows[index + 1]?.kind === 'group'
      ? 'transparent'
      : row.accentColor || row.isBeforeCharted
        ? FIN_COLORS.bg
        : FIN_COLORS.rule;

  // The seam's runs: the head and every row but a group title, which draws none (`P`
  // `tr.is-group > * { box-shadow: none }`).
  const seamRuns: { top: number; height: number }[] = [{ top: 0, height: headHeight }];
  let seamBottom = headHeight;
  for (const row of rows) {
    const height = rowHeight(row);
    const lastRun = seamRuns[seamRuns.length - 1];
    if (row.kind !== 'group') {
      if (lastRun && lastRun.top + lastRun.height === seamBottom) lastRun.height += height;
      else seamRuns.push({ top: seamBottom, height });
    }
    seamBottom += height;
  }

  return (
    <View testID={testID} style={styles.table} accessibilityLabel={name}>
      <View style={{ width: labelWidth }}>
        <View
          style={[
            styles.headCell,
            styles.leadHead,
            { height: headHeight },
            isReturns && styles.returnsHead,
          ]}
        >
          <Text style={styles.headMuted} numberOfLines={1}>
            {leadHead.title}
          </Text>
          {leadHead.sub ? (
            <Text style={styles.headInk} numberOfLines={1}>
              {leadHead.sub}
            </Text>
          ) : null}
        </View>
        {rows.map((row, index) => (
          <LeadCell
            key={row.id}
            row={row}
            height={rowHeight(row)}
            fill={rowFill(row)}
            ruleColor={ruleColor(row, index)}
            isCentred={isReturns}
            onNoteLayout={handleNoteLayout}
          />
        ))}
      </View>
      <ScrollView
        ref={scrollRef}
        horizontal
        showsHorizontalScrollIndicator={false}
        onScroll={handleScroll}
        scrollEventThrottle={16}
        onContentSizeChange={handleContentSizeChange}
        style={styles.values}
        contentContainerStyle={styles.valuesContent}
      >
        <View style={styles.valueColumn}>
          <View
            style={[
              styles.valueRow,
              styles.headCell,
              { height: headHeight },
              isReturns && styles.returnsHead,
            ]}
          >
            {columns.map((column, index) => (
              <View
                key={column.id}
                style={[
                  styles.headValue,
                  { width: columnWidthAt(index) },
                  index === columns.length - 1 && styles.lastValue,
                  isReturns && styles.returnsValue,
                ]}
              >
                <View style={styles.periodName}>
                  {column.hasDocument ? (
                    <FinancialsGlyph name="doc" size={18} color={FIN_COLORS.inkMuted} />
                  ) : null}
                  <Text style={styles.headMuted}>{column.label}</Text>
                </View>
                {column.dateLabel ? (
                  <Text style={styles.date} accessibilityLabel={column.dateAccessibilityLabel}>
                    {column.dateLabel}
                  </Text>
                ) : null}
              </View>
            ))}
          </View>
          {rows.map((row, index) => (
            <View
              key={row.id}
              style={[
                styles.valueRow,
                { height: rowHeight(row), borderBottomColor: ruleColor(row, index) },
                rowFill(row),
              ]}
            >
              {row.kind === 'row' || row.kind === undefined
                ? row.cells.map((cell, cellIndex) => (
                    <View
                      key={cellIndex}
                      style={[
                        styles.valueCell,
                        { width: columnWidthAt(cellIndex) },
                        cellIndex === columns.length - 1 && styles.lastValue,
                        isReturns && styles.returnsValue,
                      ]}
                    >
                      <Text
                        style={[styles.value, cell.tone ? { color: TONE_COLORS[cell.tone] } : null]}
                        numberOfLines={1}
                      >
                        {cell.text}
                      </Text>
                      {cell.change ? (
                        <Text
                          style={[styles.change, { color: TONE_COLORS[cell.change.tone] }]}
                          numberOfLines={1}
                          accessibilityLabel={`Year over year ${cell.change.text}`}
                        >
                          {cell.change.text}
                        </Text>
                      ) : null}
                    </View>
                  ))
                : null}
            </View>
          ))}
        </View>
      </ScrollView>
      {isScrolled || isReturns ? (
        <View pointerEvents="none" style={[styles.seam, { left: labelWidth }]}>
          <Svg width={SEAM_WIDTH} height={seamBottom} aria-hidden={true}>
            <Defs>
              <LinearGradient id="period-table-seam" x1="0" x2="1" y1="0" y2="0">
                {/* The falloff of `box-shadow: 6px 0 6px -6px` as measured in the gallery. */}
                <Stop offset="0" stopColor={FIN_COLORS.seam} stopOpacity={0.5} />
                <Stop offset="0.5" stopColor={FIN_COLORS.seam} stopOpacity={0.15} />
                <Stop offset="1" stopColor={FIN_COLORS.seam} stopOpacity={0} />
              </LinearGradient>
            </Defs>
            {seamRuns.map((run) => (
              <Rect
                key={run.top}
                y={run.top}
                width={SEAM_WIDTH}
                height={run.height}
                fill="url(#period-table-seam)"
              />
            ))}
          </Svg>
        </View>
      ) : null}
    </View>
  );
}

function LeadCell({
  row,
  height,
  fill,
  ruleColor,
  isCentred,
  onNoteLayout,
}: {
  row: PeriodTableRow;
  /** The row's height: the model's, or a note row's grown to its text. */
  height: number;
  fill: object | null;
  ruleColor: string;
  /** The label centred in its row (a fund's Returns), not 9 under its top. */
  isCentred: boolean;
  /** A note row reports its wrapped text's height. */
  onNoteLayout: (rowId: string, textHeight: number) => void;
}): React.JSX.Element {
  const indent = (row.depth ?? 0) * finLayout.depthIndent;
  const depthLeft = (row.expansion ? finLayout.chevronLabelLeft : layout.inset) + indent;
  const isGroup = row.kind === 'group';
  const isNote = row.kind === 'note';
  return (
    <View
      style={[
        styles.leadCell,
        {
          height,
          paddingLeft: depthLeft,
          borderBottomColor: ruleColor,
          paddingTop: isGroup ? row.height - 40 + finLayout.rowTextTop : finLayout.rowTextTop,
        },
        isCentred && styles.centred,
        fill,
      ]}
    >
      {/* The gallery's inset 4px shadow: drawn over the cell, so the label and chevron keep their place. */}
      {row.accentColor ? <View style={[styles.accent, { backgroundColor: row.accentColor }]} /> : null}
      {row.expansion ? (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: row.expansion.isExpanded }}
          aria-expanded={row.expansion.isExpanded}
          accessibilityLabel={`${row.expansion.isExpanded ? 'Hide' : 'Show'} ${row.label} breakdown`}
          onPress={row.expansion.onToggle}
          hitSlop={11}
          style={[styles.chevron, { left: finLayout.chevronLeft + indent }]}
        >
          <FinancialsGlyph
            name={row.expansion.isExpanded ? 'chev-down' : 'chev'}
            size={finLayout.chevron}
          />
        </Pressable>
      ) : null}
      <View style={styles.leadLabelRow}>
        <Text
          style={[
            styles.lead,
            isGroup && styles.groupLead,
            isNote && styles.noteLead,
            row.expansion?.isExpanded && styles.expandedLead,
          ]}
          numberOfLines={isNote ? undefined : 1}
          onLayout={
            isNote
              ? (event): void => onNoteLayout(row.id, event.nativeEvent.layout.height)
              : undefined
          }
        >
          {row.label}
        </Text>
        {row.hasSourceBadge ? (
          <Text
            style={styles.source}
            accessibilityLabel={row.sourceBadgeLabel ?? 'Source: TradingView'}
          >
            TV
          </Text>
        ) : null}
      </View>
      {row.showsYoyLabel ? <Text style={styles.yoyLabel}>YoY growth</Text> : null}
    </View>
  );
}

/** Memoized: a pill or segment change above re-renders only when the table's input changes. */
export const PeriodTable = memo(PeriodTableComponent);

const styles = StyleSheet.create({
  table: { flexDirection: 'row' },
  headCell: {
    borderTopWidth: 1,
    borderBottomWidth: 1,
    borderTopColor: FIN_COLORS.rule,
    borderBottomColor: FIN_COLORS.rule,
  },
  leadHead: { justifyContent: 'center', paddingHorizontal: layout.inset },
  headMuted: { color: FIN_COLORS.inkMuted, ...finType.cell },
  headInk: { color: FIN_COLORS.ink, ...finType.cell },
  values: { flex: 1 },
  valuesContent: { flexGrow: 1 },
  valueColumn: { flex: 1 },
  valueRow: {
    flexDirection: 'row',
    justifyContent: 'flex-end',
    borderBottomWidth: 1,
    borderBottomColor: FIN_COLORS.rule,
  },
  headValue: { paddingTop: 6, paddingLeft: layout.inset, alignItems: 'flex-end' },
  periodName: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  date: { color: FIN_COLORS.inkMuted, ...finType.date },
  valueCell: { paddingTop: finLayout.rowTextTop, paddingLeft: layout.inset, alignItems: 'flex-end' },
  lastValue: { paddingRight: layout.inset },
  value: { color: FIN_COLORS.ink, fontVariant: ['tabular-nums'], ...finType.cell },
  change: { fontVariant: ['tabular-nums'], ...finType.change },
  charted: { backgroundColor: FIN_COLORS.rowHighlight },
  leadCell: {
    paddingRight: layout.inset,
    borderBottomWidth: 1,
    backgroundColor: FIN_COLORS.bg,
  },
  leadLabelRow: { flexDirection: 'row', alignItems: 'center', minWidth: 0 },
  lead: { flexShrink: 1, color: FIN_COLORS.ink, ...finType.cell },
  groupLead: { fontWeight: '700', ...finType.groupTitle },
  noteLead: { color: FIN_COLORS.inkMuted, ...finType.change },
  expandedLead: { fontWeight: '700' },
  yoyLabel: { color: FIN_COLORS.ink, fontStyle: 'italic', ...finType.change },
  chevron: {
    position: 'absolute',
    top: finLayout.chevronTop,
    width: finLayout.chevron,
    height: finLayout.chevron,
  },
  source: {
    flexShrink: 0,
    marginLeft: 6,
    paddingHorizontal: 4,
    borderWidth: 1,
    borderColor: FIN_COLORS.ruleStrong,
    borderRadius: 4,
    color: FIN_COLORS.inkMuted,
    fontWeight: '600',
    letterSpacing: 0.25,
    ...finType.source,
  },
  seam: { position: 'absolute', top: 0, bottom: 0, width: SEAM_WIDTH },
  accent: { position: 'absolute', left: 0, top: 0, bottom: 0, width: finLayout.rowAccent },
  returnsHead: { borderTopWidth: 0 },
  centred: { paddingTop: 0, justifyContent: 'center' },
  returnsValue: {
    paddingTop: 0,
    paddingLeft: 0,
    paddingRight: finLayout.returnsValueRight,
    justifyContent: 'center',
  },
});
