const json = (body: unknown): Response => new Response(JSON.stringify(body));

/**
 * Wraps the `fetch` stand-in of a test about intraday bars. The requests for a stock's whole daily
 * history, which judge its past sessions (`findContestedSipDays` in src/upstream/stocks.ts), are answered
 * with no days and do not reach the stand-in: without a daily row no session is contested.
 */
export const withoutDailyHistory = (answer: typeof fetch): typeof fetch =>
  (async (input, init) => {
    const { hostname, searchParams } = new URL(String(input));
    const isWholeHistory = searchParams.get('start')?.startsWith('2020-07-27') === true;
    if (hostname === 'api.alpaca.markets' && isWholeHistory) return json([]);
    if (isWholeHistory && searchParams.get('timeframe') === '1Day') {
      return json({ bars: null, next_page_token: null });
    }
    if (
      searchParams.get('interval') === '1d' &&
      Number(searchParams.get('period1')) === Date.parse('2020-07-27T13:30:00Z') / 1000
    ) {
      return json({ chart: { result: [{ meta: {}, indicators: { quote: [{}] } }], error: null } });
    }
    return answer(input, init);
  }) as typeof fetch;
