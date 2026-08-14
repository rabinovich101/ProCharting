'use client';

import { BACKTESTER_GUIDE_INTRO, BACKTESTER_GUIDE_SECTIONS } from '@/lib/backtesterGuide';
import { DEFAULT_PROSCRIPT_SOURCE } from '@/lib/strategy';
import { DEFAULT_PYTHON_STRATEGY_SOURCE, PYTHON_STRATEGY_GUIDE } from '../pythonStrategy';
import labStyles from '@/features/strategy/components/StrategyLab.module.css';
import {
  type BacktesterRun,
  type BacktesterSidePerformance,
  type BacktesterScope,
  type BacktesterSummary,
  type BacktesterStrategyLanguage,
} from '../api';
import styles from '../backtester.module.css';
import {
  INTEGER_FORMATTER,
  accessibleValueLabel,
  formatCompactMoney,
  formatCount,
  formatDate,
  formatDuration,
  formatHoldingDuration,
  formatMoney,
  formatPercent,
  formatProfitFactor,
  formatRMultiple,
  formatSignedPercent,
  formatUtcThroughInput,
  getTone,
  runStateLabel,
} from '../resultPresentation';
import { EmptyState } from './BacktesterEmptyState';

export function OverviewPanel({
  elapsedSeconds,
  estimatedRemainingSeconds,
  onChooseSymbols,
  panelId,
  run,
  scope,
  summary,
  tabId,
  targetCount,
}: {
  elapsedSeconds: number;
  estimatedRemainingSeconds: number;
  onChooseSymbols: () => void;
  panelId: string;
  run: BacktesterRun | null;
  scope: BacktesterScope;
  summary: BacktesterSummary | null;
  tabId: string;
  targetCount: number;
}) {
  if (!run) {
    return (
      <div aria-labelledby={tabId} id={panelId} role="tabpanel">
        <EmptyState
          action={
            targetCount === 0 && scope === 'selected' ? (
              <button className={styles.emptyAction} onClick={onChooseSymbols} type="button">
                Choose symbols
              </button>
            ) : null
          }
          body={
            targetCount > 0
              ? 'Run the source to compare one frozen strategy across this universe.'
              : 'Choose at least one symbol or select the full US-listed universe.'
          }
          title={targetCount > 0 ? 'Ready to run' : 'Choose a universe'}
        />
      </div>
    );
  }

  const remaining = Math.max(0, run.total - run.completed);
  const hasCustomDateRange = Boolean(run.startTime && run.endTime);
  return (
    <div aria-labelledby={tabId} className={labStyles.overview} id={panelId} role="tabpanel">
      <div className={styles.progressSummary}>
        <div>
          <strong>{runStateLabel(run, true)}</strong>
          <span>{remaining.toLocaleString('en-US')} remaining</span>
        </div>
        <span>
          Elapsed {formatDuration(elapsedSeconds)}
          {estimatedRemainingSeconds > 0
            ? ` · estimated ${formatDuration(estimatedRemainingSeconds)} left`
            : ''}
        </span>
      </div>

      {summary ? (
        <SummaryMetrics panelId={panelId} run={run} summary={summary} />
      ) : (
        <p className={styles.metricNotice}>Trade metrics appear when processing finishes.</p>
      )}

      <section aria-labelledby={`${panelId}-run-context`} className={styles.metricSection}>
        <h3 className={styles.metricSectionTitle} id={`${panelId}-run-context`}>
          Run &amp; data window
        </h3>
        <dl className={labStyles.properties}>
          <Property label="Run ID" value={run.id} />
          <Property
            label="Language"
            value={run.strategyLanguage === 'python' ? 'Python (AST-only beta)' : 'ProScript'}
          />
          <Property label="Engine" value={run.engineVersion || '—'} />
          <Property label="Timeframe" value={run.timeframe || '—'} />
          {hasCustomDateRange ? (
            <>
              <Property label="Requested from (UTC)" value={formatDate(run.startTime)} />
              <Property
                label="Requested through (UTC)"
                value={formatDate(formatUtcThroughInput(run.endTime))}
              />
              <Property
                label="Maximum bars / symbol"
                value={INTEGER_FORMATTER.format(run.requestedBars)}
              />
            </>
          ) : (
            <Property
              label="Requested window"
              value={`Latest ${INTEGER_FORMATTER.format(run.requestedBars)} bars / symbol`}
            />
          )}
          <Property label="Universe version" value={run.universeVersion || '—'} />
          <Property label="Started" value={formatDate(run.startedAt)} />
          <Property label="Finished" value={formatDate(run.finishedAt)} />
        </dl>
      </section>

      <p className={styles.quantDisclosure}>
        {run.engineVersion === 'proscript-v1'
          ? 'Legacy run: each symbol used the full configured capital independently. Run this strategy again to use one total USD budget with equal symbol slices. '
          : 'Each symbol uses an independent equal slice of the total USD initial capital. Failed or unprocessed slices remain cash in the capital-weighted return. '}
        Trade statistics pool successful rows only; streaks are the maximum observed per symbol, and
        drawdown is the worst single-symbol result rather than a combined equity curve. Date windows
        bound cached provider bars as stored; they do not create point-in-time universe membership
        or normalize provider sessions.
      </p>
    </div>
  );
}

function SummaryMetrics({
  panelId,
  run,
  summary,
}: {
  panelId: string;
  run: BacktesterRun;
  summary: BacktesterSummary;
}) {
  const outcomeId = `${panelId}-outcome`;
  const universeId = `${panelId}-universe`;
  const tradesId = `${panelId}-trades`;
  const directionId = `${panelId}-direction`;
  const hasSuccessfulResults = run.succeeded > 0;
  const holdingDetail = formatHoldingDuration(summary.averageHoldingMilliseconds);
  const rMultipleDetail =
    summary.rMultipleTrades === null
      ? undefined
      : `${formatCount(summary.rMultipleTrades)} with risk`;

  return (
    <div className={styles.metricSections}>
      {hasSuccessfulResults && !summary.tradeStatisticsComplete ? (
        <p className={styles.metricNotice} role="note">
          {summary.summarySchemaVersion < 2
            ? 'Detailed trade statistics are unavailable for this legacy run. Run it again to populate them.'
            : 'Detailed trade statistics are incomplete because one or more successful symbol results do not include them. Run the backtest again to populate them.'}
        </p>
      ) : null}

      {/* Exactly one emphasis band per results pane — see DESIGN.md § Workbench. */}
      <section aria-labelledby={outcomeId} className={styles.metricSection} data-emphasis="primary">
        <h3 className={styles.metricSectionTitle} id={outcomeId}>
          Outcome
        </h3>
        <dl className={`${labStyles.ledger} ${styles.metricGrid}`}>
          <Metric
            label="Net profit"
            tone={getTone(hasSuccessfulResults ? summary.netProfit : null)}
            value={formatMoney(hasSuccessfulResults ? summary.netProfit : null)}
          />
          <Metric
            label="Capital-weighted return"
            tone={getTone(hasSuccessfulResults ? summary.capitalWeightedReturnPercent : null)}
            value={formatPercent(
              hasSuccessfulResults ? summary.capitalWeightedReturnPercent : null,
            )}
          />
          <Metric
            detail={`of ${formatCount(run.total)}`}
            label="Successful symbols"
            value={formatCount(run.succeeded)}
          />
          <Metric
            label="Failed symbols"
            tone={run.failed > 0 ? 'negative' : undefined}
            value={formatCount(run.failed)}
          />
        </dl>
      </section>

      {!hasSuccessfulResults ? (
        <p className={styles.metricNotice} role="note">
          Performance metrics are unavailable because no symbol completed successfully. Review
          Symbols for individual statuses and errors.
        </p>
      ) : (
        <>
          <section aria-labelledby={universeId} className={styles.metricSection}>
            <h3 className={styles.metricSectionTitle} id={universeId}>
              Universe outcome &amp; risk
            </h3>
            <p className={styles.metricSectionNote}>
              Benchmark comparisons are per symbol. See Symbols for strategy return, buy &amp; hold
              return, excess versus buy &amp; hold, bars used, and actual UTC history.
            </p>
            <dl className={`${labStyles.ledger} ${styles.metricGrid} ${styles.universeGrid}`}>
              <Metric label="Profitable symbols" value={formatCount(summary.profitable)} />
              <Metric
                label="Median symbol return"
                tone={getTone(summary.medianReturnPercent)}
                value={formatPercent(summary.medianReturnPercent)}
              />
              <Metric
                label="Worst single-symbol drawdown"
                tone={summary.worstDrawdownPercent > 0 ? 'negative' : undefined}
                value={formatPercent(summary.worstDrawdownPercent)}
              />
            </dl>
          </section>

          <section aria-labelledby={tradesId} className={styles.metricSection}>
            <h3 className={styles.metricSectionTitle} id={tradesId}>
              Trade quality
            </h3>
            <dl className={`${labStyles.ledger} ${styles.metricGrid}`}>
              <Metric label="Total trades" value={formatCount(summary.totalTrades)} />
              <Metric label="Win rate" value={formatPercent(summary.winRatePercent)} />
              <Metric
                label="P&amp;L profit factor"
                value={formatProfitFactor(summary.profitFactor)}
              />
              <Metric
                label="Expectancy / trade"
                tone={getTone(summary.expectancy)}
                value={formatMoney(summary.expectancy)}
              />
              <Metric
                label="Average return / trade"
                tone={getTone(summary.averageTradeReturnPercent)}
                value={formatPercent(summary.averageTradeReturnPercent)}
              />
              <Metric
                detail={summary.medianTradeReturnEstimated ? 'Estimated' : undefined}
                label="Median return / trade"
                tone={getTone(summary.medianTradeReturnPercent)}
                value={
                  summary.medianTradeReturnEstimated && summary.medianTradeReturnPercent !== null
                    ? `≈${formatPercent(summary.medianTradeReturnPercent)}`
                    : formatPercent(summary.medianTradeReturnPercent)
                }
              />
              <Metric
                detail={rMultipleDetail}
                label="Average R multiple"
                tone={getTone(summary.averageRMultiple)}
                value={formatRMultiple(summary.averageRMultiple)}
              />
              <Metric
                detail={holdingDetail === '—' ? undefined : holdingDetail}
                label="Average holding period"
                value={
                  summary.averageHoldingBars === null
                    ? '—'
                    : `${summary.averageHoldingBars.toFixed(1)} bars`
                }
              />
              <Metric label="Winning trades" value={formatCount(summary.winningTrades)} />
              <Metric label="Losing trades" value={formatCount(summary.losingTrades)} />
              <Metric
                detail={
                  summary.averageWinnerReturnPercent === null
                    ? undefined
                    : formatPercent(summary.averageWinnerReturnPercent)
                }
                label="Average winner"
                tone={getTone(summary.averageWinner)}
                value={formatMoney(summary.averageWinner)}
              />
              <Metric
                detail={
                  summary.averageLoserReturnPercent === null
                    ? undefined
                    : formatPercent(summary.averageLoserReturnPercent)
                }
                label="Average loser"
                tone={getTone(summary.averageLoser)}
                value={formatMoney(summary.averageLoser)}
              />
              <Metric
                detail={
                  summary.largestWinnerReturnPercent === null
                    ? undefined
                    : formatPercent(summary.largestWinnerReturnPercent)
                }
                label="Largest winner"
                tone={getTone(summary.largestWinner)}
                value={formatMoney(summary.largestWinner)}
              />
              <Metric
                detail={
                  summary.largestLoserReturnPercent === null
                    ? undefined
                    : formatPercent(summary.largestLoserReturnPercent)
                }
                label="Largest loser"
                tone={getTone(summary.largestLoser)}
                value={formatMoney(summary.largestLoser)}
              />
              <Metric
                label="Max consecutive wins"
                value={formatCount(summary.maxConsecutiveWins)}
              />
              <Metric
                label="Max consecutive losses"
                value={formatCount(summary.maxConsecutiveLosses)}
              />
            </dl>
          </section>

          <DirectionComparison
            headingId={directionId}
            longPerformance={summary.longPerformance}
            shortPerformance={summary.shortPerformance}
          />
        </>
      )}
    </div>
  );
}

function DirectionComparison({
  headingId,
  longPerformance,
  shortPerformance,
}: {
  headingId: string;
  longPerformance: BacktesterSidePerformance | null;
  shortPerformance: BacktesterSidePerformance | null;
}) {
  return (
    <section aria-labelledby={headingId} className={styles.directionSection}>
      <h3 className={styles.metricSectionTitle} id={headingId}>
        Long vs short performance
      </h3>
      <table aria-labelledby={headingId} className={styles.directionTable}>
        <thead>
          <tr>
            <th scope="col">Side</th>
            <th scope="col">Trades</th>
            <th aria-label="Net profit and loss" scope="col">
              Net P&amp;L
            </th>
            <th aria-label="Win rate" scope="col">
              Win %
            </th>
            <th aria-label="Average return per trade" scope="col">
              Avg/trade
            </th>
            <th aria-label="Profit factor" scope="col">
              PF
            </th>
          </tr>
        </thead>
        <tbody>
          <DirectionRow label="Long" performance={longPerformance} />
          <DirectionRow label="Short" performance={shortPerformance} />
        </tbody>
      </table>
    </section>
  );
}

function DirectionRow({
  label,
  performance,
}: {
  label: string;
  performance: BacktesterSidePerformance | null;
}) {
  if (!performance) {
    return (
      <tr>
        <th scope="row">{label}</th>
        <td className={styles.directionEmpty} colSpan={5}>
          Not available
        </td>
      </tr>
    );
  }

  const trades = formatCount(performance.totalTrades);
  const wins = formatCount(performance.winningTrades);
  const losses = formatCount(performance.losingTrades);
  const netProfit = formatCompactMoney(performance.netProfit);
  const exactNetProfit = formatMoney(performance.netProfit);
  const exactNetProfitLabel = exactNetProfit === '—' ? undefined : exactNetProfit;
  const averageReturn = formatSignedPercent(performance.averageTradeReturnPercent);
  const profitFactor = formatProfitFactor(performance.profitFactor);

  return (
    <tr>
      <th scope="row">{label}</th>
      <td title={`${trades} trades; ${wins} winning; ${losses} losing`}>
        <span>{trades}</span>
        <small>
          {wins}W · {losses}L
        </small>
      </td>
      <td data-tone={getTone(performance.netProfit)} title={exactNetProfit}>
        <AccessibleValue ariaLabel={exactNetProfitLabel} value={netProfit} />
      </td>
      <td>
        <AccessibleValue value={formatPercent(performance.winRatePercent)} />
      </td>
      <td data-tone={getTone(performance.averageTradeReturnPercent)}>
        <AccessibleValue value={averageReturn} />
      </td>
      <td>
        <AccessibleValue value={profitFactor} />
      </td>
    </tr>
  );
}

export function GuidePanel({
  language,
  panelId,
  tabId,
}: {
  language: BacktesterStrategyLanguage;
  panelId: string;
  tabId: string;
}) {
  const python = language === 'python';
  return (
    <div aria-labelledby={tabId} className={labStyles.guide} id={panelId} role="tabpanel">
      <p className={labStyles.guideIntro}>
        {python
          ? 'Python beta offers familiar syntax through a deliberately restricted, non-executing ProCharting SDK.'
          : BACKTESTER_GUIDE_INTRO}
      </p>
      {(python ? PYTHON_STRATEGY_GUIDE : BACKTESTER_GUIDE_SECTIONS).map((section) => (
        <section className={labStyles.guideSection} key={section.heading}>
          <h3>{section.heading}</h3>
          <p>{section.body}</p>
        </section>
      ))}
      <section className={labStyles.guideSection}>
        <h3>Working example</h3>
        <pre>{python ? DEFAULT_PYTHON_STRATEGY_SOURCE : DEFAULT_PROSCRIPT_SOURCE}</pre>
      </section>
    </div>
  );
}

function AccessibleValue({ ariaLabel, value }: { ariaLabel?: string; value: string }) {
  return <span aria-label={ariaLabel ?? accessibleValueLabel(value)}>{value}</span>;
}

export function Metric({
  detail,
  label,
  value,
  tone,
}: {
  detail?: string;
  label: string;
  value: string;
  tone?: string;
}) {
  const title = detail ? `${value} · ${detail}` : value;
  return (
    <div className={labStyles.metric}>
      <dt>{label}</dt>
      <dd data-tone={tone} title={title}>
        <span className={labStyles.metricPrimary}>
          <AccessibleValue value={value} />
        </span>
        {detail ? (
          <span className={labStyles.metricDetail}>
            <AccessibleValue value={detail} />
          </span>
        ) : null}
      </dd>
    </div>
  );
}

function Property({ label, value }: { label: string; value: string }) {
  return (
    <div className={labStyles.property}>
      <dt>{label}</dt>
      <dd title={value}>{value}</dd>
    </div>
  );
}
