# Candle rendering infographic

Generated with the built-in `image_gen` tool using the `imagegen` skill. The selected output was copied into this directory as `infographic.png`.

## Prompt

Create a readable, polished landscape infographic titled **How a candle reaches your chart**, with six numbered cards and directional arrows:

1. Choose market — symbol + timeframe.
2. Request history — `/api/stocks`, `/api/binance`, `/api/bybit`; derivatives use route variants.
3. Validate OHLCV — `parseCandles()`.
4. Store candle series — `chartPanes[].candles`.
5. Schedule paint — `requestAnimationFrame()` → `drawChart()`.
6. Draw wick + body — `drawCandleBodies()` → Canvas 2D.

Add a separate **Live updates** panel, with **Crypto: WebSocket** and **Stocks: /api/stocks/stream (SSE)**, whose arrow feeds step 4. Show a green bullish candle anatomy: High at the upper wick tip, Low at the lower wick tip, Close at the body top, Open at the body bottom. Caption: **Green when close >= open; red otherwise**. Include a footer explaining that this is a simplified overview and exact API variants and branches are in the flow report.

Use a warm white backdrop, navy text, blue process arrows, teal live updates, generous whitespace and crisp large typography. Keep code identifiers verbatim. Do not add unverified implementation details.

## Final edit and verification

The first generation had poor background contrast. A targeted built-in image edit made the entire canvas opaque warm white while preserving the flow and labels. The final image was visually inspected for all six steps, exact function/API names, the live arrow entering storage, and correct bullish candle anatomy. The rendered footer uses the equivalent wording: “Simplified overview — see API variants and handlers in the flow report.”

The infographic is an overview. The accompanying report provides the detailed branches and source references.
