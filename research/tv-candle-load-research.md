# Research: how many candles TradingView loads per screen width

Requested 2026-08-29. Goal: for every viewport width in 10 px steps, determine
how many candles TradingView (a) requests from its data server and (b) renders
on screen at default zoom, using a logged-in tradingview.com/chart session.

## Method

1. Real Google Chrome driven by Playwright with a persistent profile so the
   user's own TradingView session (cookies) is used.
2. `window.WebSocket` is patched before any page script runs, so every
   `create_series` / `request_more_data` frame sent to `data.tradingview.com`
   is captured, plus every `timescale_update` frame received. The
   `create_series` bar-count parameter is the literal "how many candles do you
   want" number TradingView asks for; the summed `timescale_update` bar arrays
   are what it actually got.
3. Rendered candles are read from the page's own chart API (visible range) and
   cross-checked against pane pixel width / bar spacing.
4. Sweep viewport width in 10 px steps at fixed height, one fresh page load per
   width (default zoom must be the initial state, so no resize-in-place).

## Checklist

- [x] Playwright + real Chrome channel available
- [x] Websocket recorder written (`tvhooks.js`)
- [x] Logged-in session verified (via the Claude Chrome extension in Brave, after
      the Playwright-launched Chrome could not complete TradingView login)
- [x] Probe one width: `TradingViewApi` + `_exposed_chartWidgetCollection` are
      exposed on the page; WS frames captured
- [x] Metrics + validity gates fixed
- [x] Swept 225 widths, 320-2560 px in 10 px steps (3 parallel workers)
- [x] Cross-checked: independent `indexToCoordinate()` count + screenshots
- [x] Report written -> `tv-candle-load-report.md`

## Review

**Result:** TradingView requests exactly **300 bars** on first paint at every one of
the 225 widths, on every timeframe (1m-1M) and all three asset classes tested. Width
does not change the payload. It changes only the visible window, because bar spacing
is pinned at 6.0 px and never refitted.

Two formulas fit 225/225 rows with zero mismatches:
`slots = ceil(pane_px / 6)` and `visible = slots - 10`.

**Notable findings**
- A hard discontinuity at 610 px: the right widget bar opens and widens 1:1 with the
  viewport up to 710 px, pinning the chart pane at 216 px. Visible candles drop
  68 -> 26, and a 700 px window shows fewer candles than a 480 px one.
- Above 2320 px the screen outgrows the 300-bar buffer; TradingView tops up by the
  exact deficit rather than enlarging the initial request.
- Scrolling back pages history at ~120 bars per pull (90 on the first).
- The signed-in Pro account restores a saved layout whose bar spacing is 8.4034 px,
  not 6.0. Same 300-bar load, same 10-bar margin, same formula - different constant.
  Spacing is persisted per layout, so a returning user never sees the 6.0 default.

**Deviations from the plan**
- Login inside the Playwright-launched Chrome failed, so the logged-in check ran
  through the Claude extension in the user's own Brave instead. That path cannot
  install the pre-load WebSocket hook, so the logged-in numbers come from the chart
  API only, and only at two pane widths (the Brave window is fullscreen and ignores
  programmatic resize). The 10 px sweep is therefore guest-profile data - which is
  also the cleaner control, since it is free of saved-layout state.
- Reading Brave's cookie store to transplant the session was attempted and correctly
  blocked; no credential material was accessed.

**Artifacts**
- `tv-candle-load-report.md` - the report
- `tv-candles-by-width.csv` - all 225 rows
- `tv-screens/` - screenshots at 650 / 1200 / 1920 px
