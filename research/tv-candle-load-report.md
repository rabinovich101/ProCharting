# How many candles TradingView loads per screen width

Measured 2026-08-29 against `tradingview.com/chart`, 225 viewport widths in 10 px
steps from 320 px to 2560 px, plus 8 timeframes × 3 asset classes and a live check
in the signed-in account. Raw data: [tv-candles-by-width.csv](tv-candles-by-width.csv).

---

## The short answer

**TradingView loads exactly 300 candles on first paint, at every screen width.**

Screen width does not change how much data is fetched. It changes only how much of
that data is visible, because TradingView pins every candle to a fixed 6-pixel
column and never rescales it to fit the window.

| Quantity | Value | Varies with width? |
|---|---|---|
| Bars requested (`create_series`) | **300** | No — identical in all 225 loads |
| Bars actually held by the series | **300** | No, until 2320 px (see §4) |
| Bar spacing | **6.0 px** | No |
| Right margin | **10 empty bars** | No |
| Candles visible on screen | **21 → 335** | Yes — this is the only one that moves |

---

## 1. The law

Both lines below matched **225 / 225** measured widths with zero mismatches:

```
visible_candles = ceil(chart_pane_px / 6) - 10
chart_pane_px   = viewport_px - chrome_px
```

`chrome_px` is everything the chart pane does not get: the left drawing rail, the
price axis, and the right widget bar. It is constant inside each layout regime,
which is why the candle count is a clean straight line inside each regime.

The `- 10` is TradingView's right margin: it always leaves 10 empty bar slots
between the newest candle and the price axis.

## 2. Layout regimes

| Viewport range | Chrome | Chart pane | Candles visible |
|---|---|---|---|
| 320 – 600 px | 136 px | viewport − 136 | 21 → 68 |
| 610 – 700 px | 394 → 484 px | **216 px (pinned)** | **26 (frozen)** |
| 710 – 1880 px | 486 px | viewport − 486 | 28 → 223 |
| 1890 – 2560 px | 492 px | viewport − 492 | 223 → 335 |

## 3. The 610 px cliff

**Between 600 px and 610 px the visible candle count falls from 68 to 26** — a 62 %
loss caused by a 10-pixel *gain*.

At 610 px the right widget bar (watchlist + symbol details) appears at 254 px wide.
For the next 90 pixels it widens 1:1 with the viewport — 254 px at 610, 344 px at
700 — absorbing every pixel the window gains. The chart pane is stuck at exactly
216 px across that whole range. It only starts growing again at 710 px, where the
sidebar pins at 346 px.

Net effect: **a 700 px window shows fewer candles (26) than a 480 px window (48).**

| Viewport | Sidebar | Chart pane | Candles |
|---|---|---|---|
| 590 px | 0 px | 454 px | 66 |
| 600 px | 0 px | 464 px | 68 |
| 610 px | 254 px | 216 px | **26** |
| 700 px | 344 px | 216 px | **26** |
| 710 px | 346 px | 224 px | 28 |

Verified visually — see `tv-screens/shot-650.png`.

## 4. When 300 stops being enough

At **2320 px** the screen can finally display more than 300 candles. TradingView
does **not** switch to a bigger initial request. It still asks for 300, then tops up
by exactly the shortfall:

| Viewport | Requested | Extra pulled | Total held | Visible |
|---|---|---|---|---|
| 2310 px | 300 | 0 | 300 | 293 |
| 2320 px | 300 | 1 | 301 | 295 |
| 2400 px | 300 | 14 | 314 | 308 |
| 2560 px | 300 | 40 | 340 | 335 |

The buffer is sized to the screen, never ahead of it.

## 5. Scrolling back through history

Different mechanism, different batch size. Dragging history into view triggers
`request_more_data` in near-fixed pages of ~120 bars:

| Action | Bars pulled | Series size |
|---|---|---|
| initial load | 300 | 300 |
| drag 1 | 0 | 300 |
| drag 2 | 90 | 390 |
| drag 3 | 121 | 511 |
| drag 4 | 120 | 631 |
| drag 5 | 121 | 752 |

So: **300 on load, then ~120 per pull.**

## 6. Timeframes and asset classes

Viewport held at 1440 px. The request was 300 every time.

| Symbol | 1m | 5m | 15m | 1h | 4h | 1D | 1W | 1M |
|---|---|---|---|---|---|---|---|---|
| BINANCE:BTCUSDT | 300 | 300 | 300 | 300 | 300 | 300 | 300 | 109 * |
| NASDAQ:AAPL | 300 | 300 | 300 | 300 | 300 | 300 | 300 | 300 |
| FX:EURUSD | 300 | 300 | 300 | 300 | 300 | 300 | 300 | 300 |

\* Not an exception to the rule: 300 were requested, but Binance's BTCUSDT monthly
series only contains 109 months. TradingView asked for 45 more and hit end-of-data.

**300 is not a "daily chart" number — it is the client's constant.**

## 7. Your signed-in account vs. a fresh profile

Measured live in your Brave session (`rabinovich101`, Pro). The 300-bar load and the
10-bar right margin are identical. What differs is bar spacing: your saved layout
carries **8.4034 px**, not the default 6.0, and TradingView restores that number
byte-for-byte on every load rather than refitting it to the window.

| Session | Bar spacing | Pane @1920 px | Candles visible | Bars loaded | 300 lasts to |
|---|---|---|---|---|---|
| Fresh profile | 6.0000 px | 1428 px | 228 | 300 | ~2320 px |
| Your saved layout | 8.4034 px | 1434 px | 161 | 300 | ~3090 px |

Two consecutive loads at 1920 px gave pane widths of 1406 px and 1434 px with
*identical* spacing → 168 and 171 slots → 158 and 161 candles. Both satisfy
`ceil(pane / 8.4034) - 10` exactly. The law is the same; only the constant moved.

**Implication:** bar spacing is persisted per saved layout, not derived from the
screen. The same account shows a different number of candles on a different monitor,
and a returning user never sees the 6.0 px default again.

## 8. What this implies for ProCharting

- **Do not scale the initial fetch with viewport width.** TradingView does not, at
  any width or any timeframe. A flat ~300-bar first request is the shipped
  behaviour of the product we benchmark against.
- **Hold bar spacing constant and let the candle count float.** The alternative —
  refitting spacing so a fixed candle count always fills the pane — is what a
  *restored* TradingView layout looks like, and it means the same user sees
  different candle widths on different monitors.
- **Top up only on deficit.** Above the threshold TradingView requests exactly the
  shortfall, one bar at a time, rather than jumping to a larger page.
- **Page history at ~120 bars**, distinct from the 300-bar initial load.
- **Watch the sidebar breakpoint.** A panel that widens with the viewport while the
  chart is pinned creates a range where a bigger window shows less chart. In
  TradingView that range is 90 px wide and costs 62 % of the candles.

## 9. Method

- Real Google Chrome under Playwright, **one fresh page load per width** — default
  zoom must be the initial state, so resizing in place would have been invalid.
- `window.WebSocket` patched **before any page script ran**, capturing every
  `create_series` / `request_more_data` frame sent and every `timescale_update`
  frame received. The `create_series` bar-count parameter is the literal "how many
  candles do you want" number; `timescale_update` is what actually arrived.
- Render-side numbers read from TradingView's own exposed chart API:
  `timeScale().barSpacing()`, `timeScale().visibleBarsStrictRange()`,
  `mainSeries().bars().size()`.
- Each load settled until two identical readings 900 ms apart before recording.

### Validity gates

1. **Independent count.** Every loaded bar index was projected through
   `indexToCoordinate()` and counted against the pane bounds — a different code
   path from the visible-range API. The two agreed at every width tested
   (650, 700, 1200, 1920, 2400 px).
2. **Formula fit.** `slots = ceil(pane/6)` and `visible = slots - 10` each had
   0 mismatches across all 225 rows.
3. **Visual.** Screenshots at 650, 1200 and 1920 px confirm the regimes
   (`tv-screens/`).
4. **No failed rows.** 225 / 225 widths returned a complete measurement.

### Known limits

- The full sweep is a **guest/fresh profile** — that is TradingView's out-of-box
  default. The signed-in account was measured separately (§7) and confirms the same
  law with a different spacing constant, but not at 10 px resolution: your Brave
  window is fullscreen and ignores programmatic resize, so only two pane widths
  were obtainable there.
- Height was fixed at 900 px. Nothing in the measured model depends on it.

---

## Appendix A — key widths

| Viewport | Chart pane | Spacing | Requested | Loaded | Slots | Candles visible |
|---|---|---|---|---|---|---|
| 320 | 184 | 6 | 300 | 300 | 31 | 21 |
| 360 | 224 | 6 | 300 | 300 | 38 | 28 |
| 390 | 254 | 6 | 300 | 300 | 43 | 33 |
| 410 | 274 | 6 | 300 | 300 | 46 | 36 |
| 430 | 294 | 6 | 300 | 300 | 49 | 39 |
| 480 | 344 | 6 | 300 | 300 | 58 | 48 |
| 540 | 404 | 6 | 300 | 300 | 68 | 58 |
| 600 | 464 | 6 | 300 | 300 | 78 | 68 |
| 610 | 216 | 6 | 300 | 300 | 36 | 26 |
| 650 | 216 | 6 | 300 | 300 | 36 | 26 |
| 700 | 216 | 6 | 300 | 300 | 36 | 26 |
| 710 | 224 | 6 | 300 | 300 | 38 | 28 |
| 770 | 284 | 6 | 300 | 300 | 48 | 38 |
| 820 | 334 | 6 | 300 | 300 | 56 | 46 |
| 900 | 414 | 6 | 300 | 300 | 69 | 59 |
| 1030 | 544 | 6 | 300 | 300 | 91 | 81 |
| 1100 | 614 | 6 | 300 | 300 | 103 | 93 |
| 1180 | 694 | 6 | 300 | 300 | 116 | 106 |
| 1280 | 794 | 6 | 300 | 300 | 133 | 123 |
| 1370 | 884 | 6 | 300 | 300 | 148 | 138 |
| 1440 | 954 | 6 | 300 | 300 | 159 | 149 |
| 1510 | 1024 | 6 | 300 | 300 | 171 | 161 |
| 1540 | 1054 | 6 | 300 | 300 | 176 | 166 |
| 1600 | 1114 | 6 | 300 | 300 | 186 | 176 |
| 1730 | 1244 | 6 | 300 | 300 | 208 | 198 |
| 1800 | 1314 | 6 | 300 | 300 | 219 | 209 |
| 1920 | 1428 | 6 | 300 | 300 | 238 | 228 |
| 2050 | 1558 | 6 | 300 | 300 | 260 | 250 |
| 2200 | 1708 | 6 | 300 | 300 | 285 | 275 |
| 2310 | 1818 | 6 | 300 | 300 | 303 | 293 |
| 2320 | 1828 | 6 | 300 | 301 | 305 | 295 |
| 2400 | 1908 | 6 | 300 | 314 | 318 | 308 |
| 2480 | 1988 | 6 | 300 | 326 | 332 | 322 |
| 2560 | 2068 | 6 | 300 | 340 | 345 | 335 |

## Appendix B — all 225 measurements

Every 10 px step, 320 → 2560 px. Also in
[tv-candles-by-width.csv](tv-candles-by-width.csv).

| Viewport | Chart pane | Spacing | Requested | Loaded | Slots | Candles visible |
|---|---|---|---|---|---|---|
| 320 | 184 | 6 | 300 | 300 | 31 | 21 |
| 330 | 194 | 6 | 300 | 300 | 33 | 23 |
| 340 | 204 | 6 | 300 | 300 | 34 | 24 |
| 350 | 214 | 6 | 300 | 300 | 36 | 26 |
| 360 | 224 | 6 | 300 | 300 | 38 | 28 |
| 370 | 234 | 6 | 300 | 300 | 39 | 29 |
| 380 | 244 | 6 | 300 | 300 | 41 | 31 |
| 390 | 254 | 6 | 300 | 300 | 43 | 33 |
| 400 | 264 | 6 | 300 | 300 | 44 | 34 |
| 410 | 274 | 6 | 300 | 300 | 46 | 36 |
| 420 | 284 | 6 | 300 | 300 | 48 | 38 |
| 430 | 294 | 6 | 300 | 300 | 49 | 39 |
| 440 | 304 | 6 | 300 | 300 | 51 | 41 |
| 450 | 314 | 6 | 300 | 300 | 53 | 43 |
| 460 | 324 | 6 | 300 | 300 | 54 | 44 |
| 470 | 334 | 6 | 300 | 300 | 56 | 46 |
| 480 | 344 | 6 | 300 | 300 | 58 | 48 |
| 490 | 354 | 6 | 300 | 300 | 59 | 49 |
| 500 | 364 | 6 | 300 | 300 | 61 | 51 |
| 510 | 374 | 6 | 300 | 300 | 63 | 53 |
| 520 | 384 | 6 | 300 | 300 | 64 | 54 |
| 530 | 394 | 6 | 300 | 300 | 66 | 56 |
| 540 | 404 | 6 | 300 | 300 | 68 | 58 |
| 550 | 414 | 6 | 300 | 300 | 69 | 59 |
| 560 | 424 | 6 | 300 | 300 | 71 | 61 |
| 570 | 434 | 6 | 300 | 300 | 73 | 63 |
| 580 | 444 | 6 | 300 | 300 | 74 | 64 |
| 590 | 454 | 6 | 300 | 300 | 76 | 66 |
| 600 | 464 | 6 | 300 | 300 | 78 | 68 |
| 610 | 216 | 6 | 300 | 300 | 36 | 26 |
| 620 | 216 | 6 | 300 | 300 | 36 | 26 |
| 630 | 216 | 6 | 300 | 300 | 36 | 26 |
| 640 | 216 | 6 | 300 | 300 | 36 | 26 |
| 650 | 216 | 6 | 300 | 300 | 36 | 26 |
| 660 | 216 | 6 | 300 | 300 | 36 | 26 |
| 670 | 216 | 6 | 300 | 300 | 36 | 26 |
| 680 | 216 | 6 | 300 | 300 | 36 | 26 |
| 690 | 216 | 6 | 300 | 300 | 36 | 26 |
| 700 | 216 | 6 | 300 | 300 | 36 | 26 |
| 710 | 224 | 6 | 300 | 300 | 38 | 28 |
| 720 | 234 | 6 | 300 | 300 | 39 | 29 |
| 730 | 244 | 6 | 300 | 300 | 41 | 31 |
| 740 | 254 | 6 | 300 | 300 | 43 | 33 |
| 750 | 264 | 6 | 300 | 300 | 44 | 34 |
| 760 | 274 | 6 | 300 | 300 | 46 | 36 |
| 770 | 284 | 6 | 300 | 300 | 48 | 38 |
| 780 | 294 | 6 | 300 | 300 | 49 | 39 |
| 790 | 304 | 6 | 300 | 300 | 51 | 41 |
| 800 | 314 | 6 | 300 | 300 | 53 | 43 |
| 810 | 324 | 6 | 300 | 300 | 54 | 44 |
| 820 | 334 | 6 | 300 | 300 | 56 | 46 |
| 830 | 344 | 6 | 300 | 300 | 58 | 48 |
| 840 | 354 | 6 | 300 | 300 | 59 | 49 |
| 850 | 364 | 6 | 300 | 300 | 61 | 51 |
| 860 | 374 | 6 | 300 | 300 | 63 | 53 |
| 870 | 384 | 6 | 300 | 300 | 64 | 54 |
| 880 | 394 | 6 | 300 | 300 | 66 | 56 |
| 890 | 404 | 6 | 300 | 300 | 68 | 58 |
| 900 | 414 | 6 | 300 | 300 | 69 | 59 |
| 910 | 424 | 6 | 300 | 300 | 71 | 61 |
| 920 | 434 | 6 | 300 | 300 | 73 | 63 |
| 930 | 444 | 6 | 300 | 300 | 74 | 64 |
| 940 | 454 | 6 | 300 | 300 | 76 | 66 |
| 950 | 464 | 6 | 300 | 300 | 78 | 68 |
| 960 | 474 | 6 | 300 | 300 | 79 | 69 |
| 970 | 484 | 6 | 300 | 300 | 81 | 71 |
| 980 | 494 | 6 | 300 | 300 | 83 | 73 |
| 990 | 504 | 6 | 300 | 300 | 84 | 74 |
| 1000 | 514 | 6 | 300 | 300 | 86 | 76 |
| 1010 | 524 | 6 | 300 | 300 | 88 | 78 |
| 1020 | 534 | 6 | 300 | 300 | 89 | 79 |
| 1030 | 544 | 6 | 300 | 300 | 91 | 81 |
| 1040 | 554 | 6 | 300 | 300 | 93 | 83 |
| 1050 | 564 | 6 | 300 | 300 | 94 | 84 |
| 1060 | 574 | 6 | 300 | 300 | 96 | 86 |
| 1070 | 584 | 6 | 300 | 300 | 98 | 88 |
| 1080 | 594 | 6 | 300 | 300 | 99 | 89 |
| 1090 | 604 | 6 | 300 | 300 | 101 | 91 |
| 1100 | 614 | 6 | 300 | 300 | 103 | 93 |
| 1110 | 624 | 6 | 300 | 300 | 104 | 94 |
| 1120 | 634 | 6 | 300 | 300 | 106 | 96 |
| 1130 | 644 | 6 | 300 | 300 | 108 | 98 |
| 1140 | 654 | 6 | 300 | 300 | 109 | 99 |
| 1150 | 664 | 6 | 300 | 300 | 111 | 101 |
| 1160 | 674 | 6 | 300 | 300 | 113 | 103 |
| 1170 | 684 | 6 | 300 | 300 | 114 | 104 |
| 1180 | 694 | 6 | 300 | 300 | 116 | 106 |
| 1190 | 704 | 6 | 300 | 300 | 118 | 108 |
| 1200 | 714 | 6 | 300 | 300 | 119 | 109 |
| 1210 | 724 | 6 | 300 | 300 | 121 | 111 |
| 1220 | 734 | 6 | 300 | 300 | 123 | 113 |
| 1230 | 744 | 6 | 300 | 300 | 124 | 114 |
| 1240 | 754 | 6 | 300 | 300 | 126 | 116 |
| 1250 | 764 | 6 | 300 | 300 | 128 | 118 |
| 1260 | 774 | 6 | 300 | 300 | 129 | 119 |
| 1270 | 784 | 6 | 300 | 300 | 131 | 121 |
| 1280 | 794 | 6 | 300 | 300 | 133 | 123 |
| 1290 | 804 | 6 | 300 | 300 | 134 | 124 |
| 1300 | 814 | 6 | 300 | 300 | 136 | 126 |
| 1310 | 824 | 6 | 300 | 300 | 138 | 128 |
| 1320 | 834 | 6 | 300 | 300 | 139 | 129 |
| 1330 | 844 | 6 | 300 | 300 | 141 | 131 |
| 1340 | 854 | 6 | 300 | 300 | 143 | 133 |
| 1350 | 864 | 6 | 300 | 300 | 144 | 134 |
| 1360 | 874 | 6 | 300 | 300 | 146 | 136 |
| 1370 | 884 | 6 | 300 | 300 | 148 | 138 |
| 1380 | 894 | 6 | 300 | 300 | 149 | 139 |
| 1390 | 904 | 6 | 300 | 300 | 151 | 141 |
| 1400 | 914 | 6 | 300 | 300 | 153 | 143 |
| 1410 | 924 | 6 | 300 | 300 | 154 | 144 |
| 1420 | 934 | 6 | 300 | 300 | 156 | 146 |
| 1430 | 944 | 6 | 300 | 300 | 158 | 148 |
| 1440 | 954 | 6 | 300 | 300 | 159 | 149 |
| 1450 | 964 | 6 | 300 | 300 | 161 | 151 |
| 1460 | 974 | 6 | 300 | 300 | 163 | 153 |
| 1470 | 984 | 6 | 300 | 300 | 164 | 154 |
| 1480 | 994 | 6 | 300 | 300 | 166 | 156 |
| 1490 | 1004 | 6 | 300 | 300 | 168 | 158 |
| 1500 | 1014 | 6 | 300 | 300 | 169 | 159 |
| 1510 | 1024 | 6 | 300 | 300 | 171 | 161 |
| 1520 | 1034 | 6 | 300 | 300 | 173 | 163 |
| 1530 | 1044 | 6 | 300 | 300 | 174 | 164 |
| 1540 | 1054 | 6 | 300 | 300 | 176 | 166 |
| 1550 | 1064 | 6 | 300 | 300 | 178 | 168 |
| 1560 | 1074 | 6 | 300 | 300 | 179 | 169 |
| 1570 | 1084 | 6 | 300 | 300 | 181 | 171 |
| 1580 | 1094 | 6 | 300 | 300 | 183 | 173 |
| 1590 | 1104 | 6 | 300 | 300 | 184 | 174 |
| 1600 | 1114 | 6 | 300 | 300 | 186 | 176 |
| 1610 | 1124 | 6 | 300 | 300 | 188 | 178 |
| 1620 | 1134 | 6 | 300 | 300 | 189 | 179 |
| 1630 | 1144 | 6 | 300 | 300 | 191 | 181 |
| 1640 | 1154 | 6 | 300 | 300 | 193 | 183 |
| 1650 | 1164 | 6 | 300 | 300 | 194 | 184 |
| 1660 | 1174 | 6 | 300 | 300 | 196 | 186 |
| 1670 | 1184 | 6 | 300 | 300 | 198 | 188 |
| 1680 | 1194 | 6 | 300 | 300 | 199 | 189 |
| 1690 | 1204 | 6 | 300 | 300 | 201 | 191 |
| 1700 | 1214 | 6 | 300 | 300 | 203 | 193 |
| 1710 | 1224 | 6 | 300 | 300 | 204 | 194 |
| 1720 | 1234 | 6 | 300 | 300 | 206 | 196 |
| 1730 | 1244 | 6 | 300 | 300 | 208 | 198 |
| 1740 | 1254 | 6 | 300 | 300 | 209 | 199 |
| 1750 | 1264 | 6 | 300 | 300 | 211 | 201 |
| 1760 | 1274 | 6 | 300 | 300 | 213 | 203 |
| 1770 | 1284 | 6 | 300 | 300 | 214 | 204 |
| 1780 | 1294 | 6 | 300 | 300 | 216 | 206 |
| 1790 | 1304 | 6 | 300 | 300 | 218 | 208 |
| 1800 | 1314 | 6 | 300 | 300 | 219 | 209 |
| 1810 | 1324 | 6 | 300 | 300 | 221 | 211 |
| 1820 | 1334 | 6 | 300 | 300 | 223 | 213 |
| 1830 | 1344 | 6 | 300 | 300 | 224 | 214 |
| 1840 | 1354 | 6 | 300 | 300 | 226 | 216 |
| 1850 | 1364 | 6 | 300 | 300 | 228 | 218 |
| 1860 | 1374 | 6 | 300 | 300 | 229 | 219 |
| 1870 | 1384 | 6 | 300 | 300 | 231 | 221 |
| 1880 | 1394 | 6 | 300 | 300 | 233 | 223 |
| 1890 | 1398 | 6 | 300 | 300 | 233 | 223 |
| 1900 | 1408 | 6 | 300 | 300 | 235 | 225 |
| 1910 | 1418 | 6 | 300 | 300 | 237 | 227 |
| 1920 | 1428 | 6 | 300 | 300 | 238 | 228 |
| 1930 | 1438 | 6 | 300 | 300 | 240 | 230 |
| 1940 | 1448 | 6 | 300 | 300 | 242 | 232 |
| 1950 | 1458 | 6 | 300 | 300 | 243 | 233 |
| 1960 | 1468 | 6 | 300 | 300 | 245 | 235 |
| 1970 | 1478 | 6 | 300 | 300 | 247 | 237 |
| 1980 | 1488 | 6 | 300 | 300 | 248 | 238 |
| 1990 | 1498 | 6 | 300 | 300 | 250 | 240 |
| 2000 | 1508 | 6 | 300 | 300 | 252 | 242 |
| 2010 | 1518 | 6 | 300 | 300 | 253 | 243 |
| 2020 | 1528 | 6 | 300 | 300 | 255 | 245 |
| 2030 | 1538 | 6 | 300 | 300 | 257 | 247 |
| 2040 | 1548 | 6 | 300 | 300 | 258 | 248 |
| 2050 | 1558 | 6 | 300 | 300 | 260 | 250 |
| 2060 | 1568 | 6 | 300 | 300 | 262 | 252 |
| 2070 | 1578 | 6 | 300 | 300 | 263 | 253 |
| 2080 | 1588 | 6 | 300 | 300 | 265 | 255 |
| 2090 | 1598 | 6 | 300 | 300 | 267 | 257 |
| 2100 | 1608 | 6 | 300 | 300 | 268 | 258 |
| 2110 | 1618 | 6 | 300 | 300 | 270 | 260 |
| 2120 | 1628 | 6 | 300 | 300 | 272 | 262 |
| 2130 | 1638 | 6 | 300 | 300 | 273 | 263 |
| 2140 | 1648 | 6 | 300 | 300 | 275 | 265 |
| 2150 | 1658 | 6 | 300 | 300 | 277 | 267 |
| 2160 | 1668 | 6 | 300 | 300 | 278 | 268 |
| 2170 | 1678 | 6 | 300 | 300 | 280 | 270 |
| 2180 | 1688 | 6 | 300 | 300 | 282 | 272 |
| 2190 | 1698 | 6 | 300 | 300 | 283 | 273 |
| 2200 | 1708 | 6 | 300 | 300 | 285 | 275 |
| 2210 | 1718 | 6 | 300 | 300 | 287 | 277 |
| 2220 | 1728 | 6 | 300 | 300 | 288 | 278 |
| 2230 | 1738 | 6 | 300 | 300 | 290 | 280 |
| 2240 | 1748 | 6 | 300 | 300 | 292 | 282 |
| 2250 | 1758 | 6 | 300 | 300 | 293 | 283 |
| 2260 | 1768 | 6 | 300 | 300 | 295 | 285 |
| 2270 | 1778 | 6 | 300 | 300 | 297 | 287 |
| 2280 | 1788 | 6 | 300 | 300 | 298 | 288 |
| 2290 | 1798 | 6 | 300 | 300 | 300 | 290 |
| 2300 | 1808 | 6 | 300 | 300 | 302 | 292 |
| 2310 | 1818 | 6 | 300 | 300 | 303 | 293 |
| 2320 | 1828 | 6 | 300 | 301 | 305 | 295 |
| 2330 | 1838 | 6 | 300 | 302 | 307 | 297 |
| 2340 | 1848 | 6 | 300 | 303 | 308 | 298 |
| 2350 | 1858 | 6 | 300 | 306 | 310 | 300 |
| 2360 | 1868 | 6 | 300 | 307 | 312 | 302 |
| 2370 | 1878 | 6 | 300 | 309 | 313 | 303 |
| 2380 | 1888 | 6 | 300 | 311 | 315 | 305 |
| 2390 | 1898 | 6 | 300 | 312 | 317 | 307 |
| 2400 | 1908 | 6 | 300 | 314 | 318 | 308 |
| 2410 | 1918 | 6 | 300 | 316 | 320 | 310 |
| 2420 | 1928 | 6 | 300 | 317 | 322 | 312 |
| 2430 | 1938 | 6 | 300 | 319 | 323 | 313 |
| 2440 | 1948 | 6 | 300 | 321 | 325 | 315 |
| 2450 | 1958 | 6 | 300 | 322 | 327 | 317 |
| 2460 | 1968 | 6 | 300 | 324 | 328 | 318 |
| 2470 | 1978 | 6 | 300 | 326 | 330 | 320 |
| 2480 | 1988 | 6 | 300 | 326 | 332 | 322 |
| 2490 | 1998 | 6 | 300 | 329 | 333 | 323 |
| 2500 | 2008 | 6 | 300 | 331 | 335 | 325 |
| 2510 | 2018 | 6 | 300 | 332 | 337 | 327 |
| 2520 | 2028 | 6 | 300 | 334 | 338 | 328 |
| 2530 | 2038 | 6 | 300 | 336 | 340 | 330 |
| 2540 | 2048 | 6 | 300 | 337 | 342 | 332 |
| 2550 | 2058 | 6 | 300 | 339 | 343 | 333 |
| 2560 | 2068 | 6 | 300 | 340 | 345 | 335 |
