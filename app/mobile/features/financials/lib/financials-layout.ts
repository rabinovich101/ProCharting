/**
 * The native Financials measures: DESIGN.md "Native app financials and fund Profile" and its
 * gallery recipes (`.pc-native-fin-*` in design/gallery/preview.css). Colours are in
 * `financials-colors.ts`; the inset and touch size are `theme/tokens.ts` `layout`.
 */
export const finLayout = {
  /** Page tabs: 16/600 labels 24 apart in 44px rows, 12 above the label and 8 below. */
  tabGap: 24,
  tabTop: 12,
  tabBottom: 8,
  tabRowTop: 8,
  /** The 4px track and the open tab's bar, radius 2. */
  tabBar: 4,
  /** Overview: the plot starts 16 under the track. */
  overviewPlotTop: 16,

  /** "Fundamentals and stats": 24/600/32, 32 above and 24 below. */
  headerTitleTop: 32,
  headerTitleBottom: 24,

  /** Pills: 34 tall, radius 17, padding 0 15, 8 apart; a 44px touch height. */
  pillHeight: 34,
  pillPaddingX: 15,
  pillGap: 8,
  pillHitSlop: 5,

  /** Sections: 32 under the pills, 48 between, 16 from the head to the content. */
  firstSectionTop: 32,
  sectionGap: 48,
  sectionHeadBottom: 16,
  subTop: 8,
  /** The fund (TradingView's ETF) head: 24 to the content, its description giving 2 back. */
  fundSectionHeadBottom: 24,
  fundSubBottom: -2,
  bodyBottom: 32,

  /** Cards: 8 from the head to the content, 32 between cards. */
  cardHeadBottom: 8,
  cardGap: 32,
  /** The card title's help glyph: 18px, 4 after the last word (a no-break space's width). */
  cardHelpGlyph: 18,
  /**
   * An 18px glyph on a line of text (the card help mark, a report session after its date) sits
   * with its foot 3 under the baseline (`vertical-align: -3px`).
   */
  inlineGlyphDrop: 3,

  /** The card toggle: 28px buttons, radius 6, padding 0 8, 4 apart; a 44px touch height. */
  toggleHeight: 28,
  toggleRadius: 6,
  togglePaddingX: 8,
  toggleGap: 4,
  toggleHitSlop: 8,

  /** The table segment: a 185 × 34 track, radius 8, padding 3, holding 88 × 28 buttons. */
  segmentPadding: 3,
  segmentRadius: 8,
  segmentButtonWidth: 88,
  segmentButtonHeight: 28,
  segmentButtonRadius: 5,
  segmentHitSlop: 8,

  /** Key facts: one column on a 62px pitch (18 label, 28 value, 16 under). */
  factBottom: 16,
  /** A fund's pairs: 16/24 label over a 16/24 value, 2 apart, 20 under. */
  fundFactBottom: 20,
  fundFactValueTop: 2,

  /** Period tables: a 200px frozen label column, 96px value columns, the last 112 wide. */
  labelColumn: 200,
  valueColumn: 96,
  lastValueColumn: 112,
  headerRow: 48,
  row: 40,
  rowWithChange: 56,
  /** Every Statistics group title after the first: 48 above its 40px row. */
  groupRowAfterFirst: 88,
  rowAccent: 4,
  /** The row label's first line, label and value 9 under the row's top. */
  rowTextTop: 9,
  /** An expandable row: the 22px chevron 12 in and 7 down, the label 36 in. */
  chevron: 22,
  chevronLeft: 12,
  chevronTop: 7,
  chevronLabelLeft: 36,
  /** Breakdown rows indent 22 a level (38, 60). */
  depthIndent: 22,

  /** States: 48 around, 12 apart; actions 44 tall with 20 a side. */
  statePadding: 48,
  stateGap: 12,
  stateCopyWidth: 320,
  spinner: 28,
  spinnerBorder: 3,
  actionPaddingX: 20,

  /**
   * Holdings (`.pc-native-fin-fund-holdings-row`): a frozen 160 Symbol column and three 140
   * figure columns, a 50px head between strong rules, 41px rows (40 and the rule). Cells keep 12
   * on their right, the last 16; the Symbol cell starts 16 in, its parts 8 apart.
   */
  holdingsSymbolColumn: 160,
  holdingsValueColumn: 140,
  holdingsHeadRow: 50,
  holdingsRow: 41,
  holdingsCellEnd: 12,
  holdingsSymbolGap: 8,
  /** `.pc-native-fin-fund-logo`: the 24px letter circle. */
  holdingsLogo: 24,
  /** `.pc-native-fin-fund-ticker`: the chip's padding 4 8, radius 6. */
  holdingsTickerPaddingY: 4,
  holdingsTickerPaddingX: 8,
  holdingsTickerRadius: 6,
  /** `.pc-native-fin-fund-sort`: the 18px arrow 4 before the label. */
  holdingsSortIcon: 18,
  holdingsSortGap: 4,
  /** `.pc-native-fin-fund-unit`: 3 after the market value. */
  holdingsUnitGap: 3,
  /** `financials-holdings-note`: 16 under the last row. */
  holdingsNoteTop: 16,
  /** `.pc-native-fin-state-icon`: the no-holdings drawing at 160, 14 of its foot under the gap. */
  holdingsEmptyIcon: 160,
  holdingsEmptyIconOverlap: 14,

  // Fund Profile (the `.pc-native-fin-fund-*` rules between the @native-fin-fund markers).
  /** A fund pair's parts sit 8 apart on the value's line (`dd.is-row`). */
  fundPartGap: 8,
  /**
   * The copy button and "+2 more" are 44 tall around their glyph or chip, the overhang taken
   * back: 10 above and below, 13 a side of the 18px copy glyph (`.pc-native-fin-fund-copy`).
   */
  fundControlOverhangY: 10,
  fundCopyOverhangX: 13,
  /** The issuer's logo letter (`.pc-native-fin-fund-logo.is-sm`). */
  fundLogoSmall: 18,
  /** The "+2 more" chip: padding 0 4, radius 4 (`.pc-native-fin-fund-tag > span`). */
  fundTagPaddingX: 4,
  fundTagRadius: 4,
  /**
   * Returns (`.pc-native-fin-table.is-returns`): a 41 head and 41 rows, six 144 columns whose
   * values end 20 inside.
   */
  returnsRow: 41,
  returnsColumn: 144,
  returnsValueRight: 20,
  /**
   * Exposure and region lists (`.pc-native-fin-fund-list`): 40 rows, members 16 in, the group's
   * 8px dot 8 before its label, 24 between lists.
   */
  fundListRow: 40,
  fundListIndent: 16,
  fundDot: 8,
  fundListGap: 24,
  /** Breakdown by region and Top 10 holdings (`.pc-native-fin-fund-subhead`): 32 above, 12 below. */
  fundSubheadTop: 32,
  fundSubheadBottom: 12,
  /** Top 10 (`.pc-native-fin-fund-top10`): ruled 8 past the content, a 40 head over 49 rows. */
  top10Bleed: 8,
  top10HeadRow: 40,
  top10Row: 49,
  /**
   * The Top 10 weight meter (`.pc-native-fin-fund-meter`): 16 tall, radius 8, 16 under the table;
   * the caption and the total 8 under it and each other.
   */
  meterHeight: 16,
  meterRadius: 8,
  meterTop: 16,
  meterLineTop: 8,
  /** See all holdings (`.pc-native-fin-fund-see-all`): its 44 box 17 under the total, 10 past the section's end. */
  seeAllTop: 17,
  /** Show more under the payout history (`.pc-native-fin-fund-more-btn`): 18 under it, 44 tall, radius 8. */
  moreButtonTop: 18,
  moreButtonRadius: 8,
  /**
   * Payout history (`.pc-native-fin-history`): the title padded 9 above and below; tracks 116.8
   * three times, 75.9 (Amount, right-aligned), a 40.9 spacer and 116.8 (Frequency, 32 in), each
   * cell 16 in, 16 after the last; a 50 head with its text 9 under the top rule, 40 rows.
   */
  historyTitlePaddingY: 9,
  historyColumn: 116.8,
  historyAmountColumn: 75.9,
  historySpacerColumn: 40.9,
  historyFrequencyLeft: 32,
  historyHeadRow: 50,
  historyHeadTop: 9,
  historyRow: 40,

  // Wave 6: the report pills' bodies and the charts (`.pc-native-fin-paged`, the
  // `@native-fin-reports`, `@native-fin-overview` and `@native-fin-fund` rules).
  /** A chart's chip legend 8 under its x labels; a paged block ends 8 under its legend. */
  chartLegendTop: 8,
  pagedBlockBottom: 8,
  /** `.pc-native-fin-facts + .pc-native-fin-paged`: a chart 24 under key facts. */
  factsToChart: 24,
  /** `.pc-native-fin-paged + .pc-native-fin-table-scroll`: a table 16 under a paged block. */
  pagedToTable: 16,
  /** `.pc-native-fin-controls`: the statement pills 20 under the Statements chart's block. */
  statementControlsTop: 20,
  /** `.pc-native-fin-tab-head`: the Statistics head 40 over the chart. */
  statisticsHeadBottom: 40,
  /**
   * Earnings (`.is-earnings`): the first card 8 under the key facts, cards 40 apart, the chart 16
   * under a card head, the table 8 under the paged block.
   */
  earningsFactsToCard: 8,
  earningsCardGap: 40,
  earningsHeadToChart: 16,
  earningsPagedToTable: 8,
  /** Segments (`.is-segments`): the chart 5 under a card head, the table 24 under the block. */
  segmentsHeadBottom: 5,
  segmentsPagedToTable: 24,
  /** Overview: the Key facts cards 24 under About. */
  cardsAfterAbout: 24,
  /**
   * Donut cards (`.pc-native-fin-ov-*`): the chips 8 under the donut, the rows 12 under the chips,
   * a Segment revenue donut 26 under its head; the Capital structure split's columns 20 apart.
   */
  donutLegendTop: 8,
  donutRowsTop: 12,
  segmentDonutTop: 26,
  splitGap: 20,
  /**
   * The No dividends quiet card (`.pc-native-fin-ov-quiet`): padding 12 12 16, the 44px drawing,
   * the title 8 under it and the copy 4 under the title; its radius is `layout.chipRadius`.
   */
  quietCardPadding: { top: 12, x: 12, bottom: 16 },
  quietIcon: 44,
  quietTitleTop: 8,
  quietCopyTop: 4,
  /**
   * The fund exposure sunburst: a 200 × 215 box whose empty foot (15) the list takes back, the
   * first list 32 under the box.
   */
  sunburstWidth: 200,
  sunburstHeight: 215,
  sunburstBottom: -15,
  sunburstListTop: 32,
  /** The fund payout history's title 23 under the dividends chart's legend. */
  fundPayoutTitleTop: 23,
  /**
   * The AUM and Flows range row: 18 under the chart, buttons 12 apart, padded 0 17, a 2px
   * transparent border top and bottom, radius 8.
   */
  rangeRowTop: 18,
  rangeGap: 12,
  rangeButtonPaddingX: 17,
  rangeButtonBorder: 2,
  rangeButtonRadius: 8,
} as const;

/** The type sizes (font size, line height) the measures above use. */
export const finType = {
  tab: { fontSize: 16, lineHeight: 24 },
  headerTitle: { fontSize: 24, lineHeight: 32 },
  pill: { fontSize: 16, lineHeight: 24 },
  sectionTitle: { fontSize: 20, lineHeight: 24 },
  fundSectionTitle: { fontSize: 24, lineHeight: 32 },
  sub: { fontSize: 14, lineHeight: 18 },
  fundSub: { fontSize: 16, lineHeight: 24 },
  meta: { fontSize: 13, lineHeight: 18 },
  cardTitle: { fontSize: 16, lineHeight: 24 },
  control: { fontSize: 14, lineHeight: 18 },
  factLabel: { fontSize: 14, lineHeight: 18 },
  factValue: { fontSize: 18, lineHeight: 28 },
  unit: { fontSize: 11, lineHeight: 16 },
  fundFact: { fontSize: 16, lineHeight: 24 },
  about: { fontSize: 16, lineHeight: 24 },
  fundAbout: { fontSize: 18, lineHeight: 28 },
  cell: { fontSize: 14, lineHeight: 18 },
  change: { fontSize: 13, lineHeight: 18 },
  date: { fontSize: 12, lineHeight: 16 },
  groupTitle: { fontSize: 16, lineHeight: 22 },
  source: { fontSize: 10, lineHeight: 14 },
  stateTitle: { fontSize: 18, lineHeight: 24 },
  stateCopy: { fontSize: 16, lineHeight: 24 },
  /** Holdings: the logo letter and the market value's unit at 10 on the 18 row line. */
  holdingsLogo: { fontSize: 10, lineHeight: 18 },
  holdingsTicker: { fontSize: 12, lineHeight: 16 },
  holdingsUnit: { fontSize: 10, lineHeight: 18 },
  holdingsNote: { fontSize: 14, lineHeight: 20 },
  /** Fund Profile: the "+2 more" chip at 12/16 and the issuer's logo letter at 9. */
  fundTag: { fontSize: 12, lineHeight: 16 },
  fundLogoSmall: { fontSize: 9, lineHeight: 18 },
  /** Wave 6: the quiet card's title and copy, chart chips, side legend rows and range buttons. */
  quietTitle: { fontSize: 14, lineHeight: 18 },
  quietCopy: { fontSize: 14, lineHeight: 18 },
  legend: { fontSize: 12, lineHeight: 16 },
  sideLegend: { fontSize: 13, lineHeight: 18 },
  rangeButton: { fontSize: 16, lineHeight: 24 },
} as const;
