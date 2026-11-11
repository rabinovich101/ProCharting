import 'client-only';

import { buildRatioCandles, parseSymbolExpression } from '@/lib/symbolExpressions';
import {
  VENUE_KLINES_ENDPOINT,
  getSymbolVenue,
  isYahooFinanceVenue,
  stripExchangePrefix,
} from '@/features/chart/lib/symbol-venue';
import { timeframeToMilliseconds } from '@/features/chart/lib/timeframes';
import { isCandleResponseConfirmed } from '@/features/chart/lib/candle-response-authority';
import { parseCanonicalCandleFields } from '@/features/chart/lib/candle-validation';
import {
  discardCandlePreflight,
  recordCandlePreflightUrl,
  takeCandlePreflightResponse,
} from '@/features/chart/lib/candle-preflight';
import type { BinanceKline, Candle, MarketCandleRequest } from '@/features/chart/types/market';
import { readApiErrorMessage } from '@/lib/api-error';

export interface MarketCandleBatch {
  candles: Candle[];
  /** False when the server deliberately served a previously canonical stale snapshot. */
  confirmed: boolean;
}

export const parseCandles = (payload: unknown): Candle[] => {
  if (!Array.isArray(payload)) {
    throw new Error('The market data response was not a candle list.');
  }

  let previousTime = 0;
  return payload.map((raw) => {
    if (!Array.isArray(raw) || raw.length < 6) {
      throw new Error('The market data response contained a malformed candle.');
    }

    const candle = raw as BinanceKline;
    const takerBuyVolume = Number(candle[9]);
    const parsed = parseCanonicalCandleFields({
      time: candle[0],
      open: candle[1],
      high: candle[2],
      low: candle[3],
      close: candle[4],
      volume: candle[5],
      ...(Number.isFinite(takerBuyVolume) ? { takerBuyVolume } : {}),
    });
    if (!parsed) throw new Error('The market data response contained an invalid candle.');
    if (parsed.time <= previousTime) {
      throw new Error('The market data response was not strictly ordered.');
    }
    previousTime = parsed.time;
    return parsed;
  });
};

const fetchSingleSymbolCandles = async (
  symbol: string,
  timeframe: string,
  request: MarketCandleRequest,
): Promise<MarketCandleBatch> => {
  const marketDataEndpoint = VENUE_KLINES_ENDPOINT[getSymbolVenue(symbol)];
  if (!marketDataEndpoint) {
    throw new Error('Expression legs must resolve to real market symbols.');
  }

  const params = new URLSearchParams({
    symbol: stripExchangePrefix(symbol),
    interval: timeframe,
    limit: String(request.limit),
  });
  if (request.endTime !== undefined) {
    params.set('endTime', String(request.endTime));
  }
  if (request.requireConfirmation) {
    params.set('confirm', 'true');
  }
  const extendedHours = request.tradingHours === 'extended';
  if (extendedHours) {
    params.set('session', 'extended');
  }
  if (
    request.openingLoad &&
    request.endTime === undefined &&
    request.requireConfirmation !== true &&
    isYahooFinanceVenue(getSymbolVenue(symbol))
  ) {
    params.set('partial', 'true');
  }

  const separator = marketDataEndpoint.includes('?') ? '&' : '?';
  const requestUrl = `${marketDataEndpoint}${separator}${params.toString()}`;

  // Recording lets the inline preflight tag replay this URL before the next
  // load hydrates, so only the request a cold pane actually opens with
  // qualifies. The caller declares that: a repair, a history page and a replay
  // sub-bar read are all latest-N-shaped but none of them is what a cold chart
  // asks for first. An extended-hours read is left out: a replayed response
  // carries no `x-candle-session` header, so its session could not be checked.
  const isOpeningRequest =
    request.openingLoad === true &&
    request.endTime === undefined &&
    request.requireConfirmation !== true &&
    !extendedHours;
  if (isOpeningRequest) recordCandlePreflightUrl(requestUrl);

  // Adoption is byte-exact on the URL, so a stale or mismatched preflight costs
  // one unused request and falls through here rather than feeding a pane the
  // wrong series.
  const preflight = isOpeningRequest ? takeCandlePreflightResponse(requestUrl) : null;
  const adopted = preflight ? await preflight : null;
  request.signal?.throwIfAborted();

  const settled =
    adopted !== null && !('error' in adopted)
      ? adopted
      : await (async () => {
          const response = await fetch(requestUrl, { signal: request.signal });
          if (isOpeningRequest) discardCandlePreflight();
          const responseText = await response.text();
          let payload: unknown = null;
          try {
            payload = responseText.length > 0 ? JSON.parse(responseText) : null;
          } catch {
            if (response.ok) {
              throw new Error(
                `Market data request returned a non-JSON response (${response.status}).`,
              );
            }
          }
          return {
            ok: response.ok,
            status: response.status,
            confirmed: response.headers.get('x-candle-confirmed'),
            session: response.headers.get('x-candle-session'),
            payload,
          };
        })();

  const payload = settled.payload;
  if (!settled.ok) {
    throw new Error(
      readApiErrorMessage(payload, `Market data request failed with ${settled.status}.`)
    );
  }
  // A server that predates extended hours ignores `session` and answers with regular bars. Only
  // the echo proves the bars are the extended series, so without it the read fails rather than
  // paint regular bars under an extended pane.
  if (extendedHours && ('session' in settled ? settled.session : null) !== 'extended') {
    throw new Error('Extended trading hours are not available right now.');
  }

  return {
    candles: parseCandles(payload),
    // Crypto routes and historical stock pagination are authoritative by default.
    // The current stock bootstrap reports the lake's own standing confirmation, so a
    // cached window still counts as confirmed while it is being revalidated -- and opts
    // out once that confirmation ages out, stops covering the request, or is contradicted.
    confirmed: isCandleResponseConfirmed(getSymbolVenue(symbol), settled.confirmed),
  };
};

export const fetchMarketCandleBatch = async (
  symbol: string,
  timeframe: string,
  request: MarketCandleRequest,
): Promise<MarketCandleBatch> => {
  const expression = parseSymbolExpression(symbol);
  if (!expression) {
    return fetchSingleSymbolCandles(symbol, timeframe, request);
  }

  const [leftBatch, rightBatch] = await Promise.all([
    fetchSingleSymbolCandles(expression.left.symbol, timeframe, request),
    fetchSingleSymbolCandles(expression.right.symbol, timeframe, request),
  ]);
  const hasYahooFinanceLeg =
    isYahooFinanceVenue(getSymbolVenue(expression.left.symbol)) ||
    isYahooFinanceVenue(getSymbolVenue(expression.right.symbol));
  const ratioOptions = !hasYahooFinanceLeg
    ? ({ matchBy: 'time' } as const)
    : timeframe === '1d' || timeframe === '1w' || timeframe === '1M'
      ? ({ matchBy: 'utc-date' } as const)
      : ({ matchBy: 'forward-fill', maxGapMs: timeframeToMilliseconds(timeframe) } as const);
  const ratioCandles = buildRatioCandles(leftBatch.candles, rightBatch.candles, ratioOptions);
  const confirmed = leftBatch.confirmed && rightBatch.confirmed;
  if (ratioCandles.length === 0) {
    // Both legs answered 200 (a failed leg throws above). A history page is an authoritative
    // lake read whose stock legs say confirmed:false only because no tail refresh was asked
    // for, so no overlap before endTime is where the ratio's history starts, not a stale tail.
    if (confirmed || request.endTime !== undefined) return { candles: [], confirmed };
    throw new Error('No overlapping candles were available for this ratio expression.');
  }

  return {
    candles: ratioCandles,
    confirmed,
  };
};

export const fetchMarketCandles = async (
  symbol: string,
  timeframe: string,
  request: MarketCandleRequest,
): Promise<Candle[]> => (await fetchMarketCandleBatch(symbol, timeframe, request)).candles;
