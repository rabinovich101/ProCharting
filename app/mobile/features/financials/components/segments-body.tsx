import { useMemo, useState } from 'react';
import { StyleSheet, View } from 'react-native';

import type {
  FinancialsTabBodyProps,
  SegmentBlockModel,
} from '../../../../procharts/features/financials/types.ts';
import { layout } from '../../../theme/tokens';
import { finLayout } from '../lib/financials-layout';
import { buildSegmentsTabModel, hasPendingSection } from '../lib/financials-view-models';
import { toPeriodMetricsTable } from '../lib/period-metrics-rows';
import { StackedBarChart } from './charts/stacked-bar-chart';
import { FinBody, FinCard, FinCards, FinSection } from './fin-section';
import { FinancialsState, UnavailableLine } from './financials-state';
import { PeriodTable } from './period-table';

/**
 * The Segments pill (design/gallery/components/native-financials.html `?view=segments`): By
 * source and By country from the quote document, 32 apart, each its title, the paged stacked
 * chart 5 under it and the table of every fiscal year 24 under the chart's block (32 under its
 * legend), opened at the newest. A breakdown with no data is its title over one line. The quote
 * document loading: the "Loading segments" spinner, the still-preparing state above it; the tab
 * unavailable, not stored yet or with no segment data: one line.
 */
export function SegmentsBody({
  response,
  isPolling,
  stillPreparing,
  displaySymbol,
  onRetry,
}: FinancialsTabBodyProps): React.JSX.Element {
  const model = useMemo(
    () => buildSegmentsTabModel({ response, isPolling }),
    [response, isPolling],
  );

  if (model.kind === 'loading') {
    return (
      <View testID="financials-segments">
        <FinBody>
          {stillPreparing && isPolling && hasPendingSection(response) ? (
            <FinancialsState
              spinner
              copy={`Still preparing ${displaySymbol}. Statements arrive first; you can keep this open or come back later.`}
              actions={[{ label: 'Retry', onPress: onRetry }]}
            />
          ) : null}
          <FinancialsState testID="segments-loading" spinner copy="Loading segments" />
        </FinBody>
      </View>
    );
  }

  if (model.kind === 'unavailable') {
    return (
      <View testID="financials-segments">
        <FinBody>
          <FinSection>
            <UnavailableLine testID="segments-unavailable" text={model.message} />
          </FinSection>
        </FinBody>
      </View>
    );
  }

  return (
    <View testID="financials-segments">
      <FinBody>
        <FinSection>
          <FinCards>
            {model.blocks.map((block) => (
              // A history that gains or loses years is a new block: the chart and the table
              // return to the newest years with nothing selected.
              <SegmentBlockCard
                key={`${block.id}|${block.status === 'ready' ? block.columns.length : 0}`}
                block={block}
              />
            ))}
          </FinCards>
        </FinSection>
      </FinBody>
    </View>
  );
}

/**
 * One breakdown (the web's `SegmentBlock`): its title with no help glyph and no control, then its
 * chart and table 5 under it; or the title over its line.
 */
function SegmentBlockCard({ block }: { block: SegmentBlockModel }): React.JSX.Element {
  const testID = `segments-${block.id}`;
  if (block.status === 'unavailable') {
    return (
      <FinCard testID={testID} title={block.title} hasHelp={false} unavailableMessage={block.message} />
    );
  }
  return (
    <FinCard
      testID={testID}
      title={block.title}
      hasHelp={false}
      headBottom={finLayout.segmentsHeadBottom}
    >
      <SegmentBlockContent block={block} testID={testID} />
    </FinCard>
  );
}

/**
 * The stacked chart, then the table 24 under the chart's block with every row charted, run to the
 * screen's edges and opened at the newest years. The block keeps its own chart page.
 */
function SegmentBlockContent({
  block,
  testID,
}: {
  block: Extract<SegmentBlockModel, { status: 'ready' }>;
  testID: string;
}): React.JSX.Element {
  const [chartPage, setChartPage] = useState(0);
  const table = useMemo(() => toPeriodMetricsTable(block.table), [block.table]);
  return (
    <>
      <StackedBarChart
        testID={`${testID}-chart`}
        title={block.title}
        columns={block.columns}
        series={block.series}
        currency={block.currency}
        pageFromNewest={chartPage}
        onPageChange={setChartPage}
      />
      <View style={styles.table}>
        <PeriodTable
          testID={`${testID}-table`}
          name={block.table.ariaLabel}
          leadHead={table.leadHead}
          columns={table.columns}
          rows={table.rows}
          resetKey={`${block.id}|${block.columns.length}`}
        />
      </View>
    </>
  );
}

const styles = StyleSheet.create({
  table: { marginTop: finLayout.segmentsPagedToTable, marginHorizontal: -layout.inset },
});
