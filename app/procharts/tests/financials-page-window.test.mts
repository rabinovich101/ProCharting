import assert from 'node:assert/strict';
import { test } from 'node:test';

import React, { type ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import {
  PERIODS_PER_PAGE,
  describePeriodRange,
  resolveFirstSlot,
  resolvePageWindow,
} from '../features/financials/lib/page-window.ts';
import type { ChartColumn } from '../features/financials/types.ts';

// The page window of the large paged charts (DESIGN § Financials view, Charts): seven periods a
// page, the newest page by default with its › disabled.

// The components build JSX when they load (the icon map). tsx compiles JSX to
// `React.createElement`, so React is global before they are imported.
Object.assign(globalThis, { React });
const { ChartPager } = await import('../features/financials/components/charts/chart-pager.tsx');
const { BarLineChart } = await import(
  '../features/financials/components/charts/bar-line-chart.tsx'
);

const annualColumns = (from: number, to: number): ChartColumn[] =>
  Array.from({ length: to - from + 1 }, (_, index) => {
    const year = String(from + index);
    return { id: `FY${year}`, label: year };
  });

test('seven periods a page from the newest; the oldest page fills from the oldest period', () => {
  assert.equal(PERIODS_PER_PAGE, 7);
  // AAOI Annual on the Earnings tab: 2017–2028.
  assert.deepEqual(resolvePageWindow(12, 0), {
    page: 0,
    start: 5,
    end: 12,
    hasEarlier: true,
    hasLater: false,
  });
  assert.deepEqual(resolvePageWindow(12, 1), {
    page: 1,
    start: 0,
    end: 7,
    hasEarlier: false,
    hasLater: true,
  });
  // A page past the oldest, or below the newest, clamps.
  assert.deepEqual(resolvePageWindow(12, 5), resolvePageWindow(12, 1));
  assert.deepEqual(resolvePageWindow(12, -1), resolvePageWindow(12, 0));
  // Twenty fiscal years (TradingView's dividend window): 13–19, 6–12, then 0–6.
  assert.deepEqual(
    [0, 1, 2].map((page) => {
      const { start, end } = resolvePageWindow(20, page);
      return [start, end];
    }),
    [
      [13, 20],
      [6, 13],
      [0, 7],
    ],
  );
});

test('a history shorter than a page is one page at the right end of the plot', () => {
  const pageWindow = resolvePageWindow(3, 0);
  assert.deepEqual(pageWindow, { page: 0, start: 0, end: 3, hasEarlier: false, hasLater: false });
  assert.equal(resolveFirstSlot(pageWindow), 4);
  assert.equal(resolveFirstSlot(resolvePageWindow(12, 0)), 0);
  assert.equal(resolveFirstSlot(resolvePageWindow(12, 1)), 0);
  assert.deepEqual(resolvePageWindow(0, 0), {
    page: 0,
    start: 0,
    end: 0,
    hasEarlier: false,
    hasLater: false,
  });
});

test('the accessible name ends with the visible period range', () => {
  assert.equal(describePeriodRange(annualColumns(2022, 2028)), '2022 to 2028');
  assert.equal(
    describePeriodRange([
      { id: '2025-Q4', label: "Q4 '25" },
      { id: '2026-Q1', label: "Q1 '26" },
      { id: '2027-Q2', label: "Q2 '27" },
    ]),
    'Q4 2025 to Q2 2027',
  );
  // A category column keeps its label.
  assert.equal(
    describePeriodRange([{ id: 'short-term', label: 'Short term' }]),
    'Short term to Short term',
  );
  assert.equal(describePeriodRange([]), null);
});

/** ChartPager's two buttons, read off the element it returns (it holds no state). */
const readPagers = (element: ReactElement) => {
  const [earlier, , later] = React.Children.toArray(
    (element.props as { children: React.ReactNode }).children,
  ) as ReactElement<{ 'aria-disabled': boolean; onClick: () => void }>[];
  return { earlier, later };
};

test('pagers: the newest page disables ›, the oldest ‹; a disabled pager does nothing', () => {
  const calls: number[] = [];
  const onPageChange = (page: number) => calls.push(page);
  const plot = React.createElement('div', { className: 'fin-paged-plot' });

  const newest = readPagers(
    ChartPager({ pageWindow: resolvePageWindow(12, 0), onPageChange, children: plot }),
  );
  assert.equal(newest.earlier.props['aria-disabled'], false);
  assert.equal(newest.later.props['aria-disabled'], true);
  newest.later.props.onClick();
  newest.earlier.props.onClick();
  assert.deepEqual(calls, [1]);

  const oldest = readPagers(
    ChartPager({ pageWindow: resolvePageWindow(12, 1), onPageChange, children: plot }),
  );
  assert.equal(oldest.earlier.props['aria-disabled'], true);
  assert.equal(oldest.later.props['aria-disabled'], false);
  oldest.earlier.props.onClick();
  oldest.later.props.onClick();
  assert.deepEqual(calls, [1, 0]);

  const markup = renderToStaticMarkup(
    ChartPager({ pageWindow: resolvePageWindow(3, 0), onPageChange, children: plot }),
  );
  assert.match(markup, /^<div class="fin-paged"><button[^>]*aria-label="Earlier periods"/);
  assert.equal(markup.match(/aria-disabled="true"/g)?.length, 2);
  assert.ok(markup.includes('<div class="fin-paged-plot"></div>'));
});

test('the large bar/line chart pages seven fiscal years and names the visible range', () => {
  const columns = annualColumns(2006, 2025);
  const values = columns.map((_, index) => (index < 15 ? null : 0.85 + index / 100));
  const chart = (pageFromNewest: number) =>
    renderToStaticMarkup(
      React.createElement(BarLineChart, {
        title: 'Dividend history, annual',
        columns,
        series: [
          {
            id: 'dividends-per-share',
            legendLabel: 'Dividends per share (FY)',
            tooltipLabel: 'Dividends per share (FY)',
            colorVar: '--viz-series-1',
            mark: 'bar',
            axis: 'value',
            valueKind: 'per-share',
            values,
          },
        ],
        currency: 'USD',
        variant: 'large',
        pageFromNewest,
        onPageChange: () => {},
      }),
    );
  const newest = chart(0);
  assert.ok(newest.startsWith('<div class="fin-paged">'));
  assert.ok(newest.includes('<div class="fin-paged-plot">'));
  assert.ok(
    newest.includes(
      'class="fin-chart is-large" height="162" role="img" aria-label="Dividend history, annual, 2019 to 2025"',
    ),
  );
  assert.match(newest, /aria-label="Later periods" aria-disabled="true"/);
  assert.ok(chart(2).includes('aria-label="Dividend history, annual, 2006 to 2012"'));
  assert.match(chart(2), /aria-label="Earlier periods" aria-disabled="true"/);
});
