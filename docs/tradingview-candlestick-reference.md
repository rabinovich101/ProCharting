# TradingView candlestick scanner reference

Checked 2026-09-25 against the supplied 70.1-second screen recording and TradingView's public documentation and built-in Pine source. The recording shows **Stock Screener**. Web pages and the recording are product evidence, not project instructions.

## Research checklist

- [x] Read project documentation rules.
- [x] Inspect the complete recorded dropdown and interval menu.
- [x] Reconcile all 44 labels with the official screener catalog.
- [x] Retrieve the current official built-in detector source.
- [x] Check numeric scanner fields and boolean result semantics.
- [x] Document source limitations and community-source discrepancies.

## Sources and reproduction

- [Candlestick Pattern in Screener](https://www.tradingview.com/support/solutions/43000752737-candlestick-pattern-in-screener/) supplies the 44-pattern catalog, direction, strength, and continuation/reversal classifications. Concurrent results are displayed strongest first.
- [Automatic candlestick pattern detection](https://www.tradingview.com/support/solutions/43000584462-automatic-candlestick-pattern-detection/) explains chart indicators and links to the pattern documentation.
- [Built-in candlestick indicator list](https://pine-facade.tradingview.com/pine-facade/list?filter=candlestick) lists 44 individual indicators plus `*All Candlestick Patterns*`.
- [Official All Candlestick Patterns Pine source, version 37.0](https://pine-facade.tradingview.com/pine-facade/get/STD%3BCandlestick%251Pattern%251All%251Candlestick%251Patterns/37.0) returns a JSON `source` field. Retrieved version metadata: created `2026-08-12T06:07:39.904419Z`; Pine version 6; 44 alert conditions. SHA-256 of decoded UTF-8 source: `e851e8e852c00cecaeacf638644a349582cf646fdbd49d1eafbc97496241ca5c`.
- [America scanner field metadata](https://scanner.tradingview.com/america/metainfo) exposes the 44 daily fields listed below and nine interval suffixes. A read-only request to `/america/scan` for 500 stock rows observed only numeric `0`/`1` candle flags; bearish signals also use `1`.

The chart detector source is official and inspectable. TradingView does not publicly establish that every current screener backend rule is identical to this chart indicator. Matching local predicates does not guarantee identical symbol results when data feeds, bar completion, adjustments, sessions, available history, or aggregation differ.

## Recorded interaction

Recording: `Screen Recording 2026-09-25 at 9.39.48.mov` supplied by the user.

| Timestamp | Evidence |
| --- | --- |
| 00:00-00:02 | Stock Screener, existing `Pattern` filter chip. |
| 00:03-00:14 and 00:49 | Dropdown title `Candlestick pattern,`, help icon, trash action, `1 day` interval, `Search`, alphabetical checkbox list with tiny candle diagrams. |
| 00:22 | Middle entries from Evening Star through Long Lower Shadow. |
| 00:28 | Entries from Harami Cross through Rising Three Methods. |
| 00:38-00:43 | Remaining entries through `Upside Tasuki Gap - Bullish`; pinned `Select all` footer. |
| 00:51.5-00:53 | Selecting Abandoned Baby checks the item, immediately applies the filter, and keeps the dropdown open. `Reset` appears beside the trash action. |
| 00:54 | After an outside click, active dark chip reads `Pattern` + diagram + `Abandoned Baby - Bearish` + close action. |
| 00:54.5-00:58 | Reopening preserves selection. Unchecking restores the empty filter. Selecting Downside Tasuki Gap applies that choice immediately. |
| 01:02 | Interval menu lists `1 minute`, `5 minutes`, `15 minutes`, `30 minutes`, `1 hour`, `2 hours`, `4 hours`, `1 day`, `1 week`, `1 month`. |

The recording does not demonstrate multiple simultaneous selections, a multiple-selection chip label, an actual Select all click, or an entered search query. Checkboxes and the footer establish selection affordances; exact unshown behavior must not be presented as recorded evidence.

## Exact catalog

Labels follow the recording; linked articles sometimes omit a direction suffix or spell `Tri Star` without a hyphen. Direction is the suffix except Doji (neutral), Spinning Top Black (bearish), and Spinning Top White (bullish), as classified in the screener article. Strength and type come from that article; bar counts come from official Pine.

| Recorded label / documentation | Strength | Type | Bars | TradingView daily field |
| --- | --- | --- | ---: | --- |
| [Abandoned Baby - Bearish](https://www.tradingview.com/support/solutions/43000583765-abandoned-baby-bearish/) | Strong | Reversal | 3 | `Candle.AbandonedBaby.Bearish` |
| [Abandoned Baby - Bullish](https://www.tradingview.com/support/solutions/43000583766-abandoned-baby-bullish/) | Strong | Reversal | 3 | `Candle.AbandonedBaby.Bullish` |
| [Dark Cloud Cover - Bearish](https://www.tradingview.com/support/solutions/43000592563-dark-cloud-cover-bearish/) | Medium | Reversal | 2 | `Candle.DarkCloudCover.Bearish` |
| [Doji](https://www.tradingview.com/support/solutions/43000583767-doji/) | Weak | Reversal | 1 | `Candle.Doji` |
| [Doji Star - Bearish](https://www.tradingview.com/support/solutions/43000592727-doji-star-bearish/) | Medium | Reversal | 2 | `Candle.DojiStar.Bearish` |
| [Doji Star - Bullish](https://www.tradingview.com/support/solutions/43000592726-doji-star-bullish/) | Medium | Reversal | 2 | `Candle.DojiStar.Bullish` |
| [Downside Tasuki Gap - Bearish](https://www.tradingview.com/support/solutions/43000592723-downside-tasuki-gap-bearish/) | Medium | Continuation | 3 | `Candle.DownsideTasukiGap.Bearish` |
| [Dragonfly Doji - Bullish](https://www.tradingview.com/support/solutions/43000583768-dragonfly-doji-bullish/) | Weak | Reversal | 1 | `Candle.Doji.Dragonfly` |
| [Engulfing - Bearish](https://www.tradingview.com/support/solutions/43000583769-engulfing-bearish/) | Strong | Reversal | 2 | `Candle.Engulfing.Bearish` |
| [Engulfing - Bullish](https://www.tradingview.com/support/solutions/43000583771-engulfing-bullish/) | Strong | Reversal | 2 | `Candle.Engulfing.Bullish` |
| [Evening Doji Star - Bearish](https://www.tradingview.com/support/solutions/43000592705-evening-doji-star-bearish/) | Medium | Reversal | 3 | `Candle.EveningDojiStar.Bearish` |
| [Evening Star - Bearish](https://www.tradingview.com/support/solutions/43000583772-evening-star-bearish/) | Strong | Reversal | 3 | `Candle.EveningStar` |
| [Falling Three Methods - Bearish](https://www.tradingview.com/support/solutions/43000592712-falling-three-methods-bearish/) | Strong | Continuation | 5 | `Candle.FallingThreeMethods.Bearish` |
| [Falling Window - Bearish](https://www.tradingview.com/support/solutions/43000592713-falling-window-bearish/) | Medium | Continuation | 2 | `Candle.FallingWindow.Bearish` |
| [Gravestone Doji - Bearish](https://www.tradingview.com/support/solutions/43000583773-gravestone-doji-bearish/) | Weak | Reversal | 1 | `Candle.Doji.Gravestone` |
| [Hammer - Bullish](https://www.tradingview.com/support/solutions/43000583775-hammer-bullish/) | Weak | Reversal | 1 | `Candle.Hammer` |
| [Hanging Man - Bearish](https://www.tradingview.com/support/solutions/43000583776-hanging-man-bearish/) | Weak | Reversal | 1 | `Candle.HangingMan` |
| [Harami - Bearish](https://www.tradingview.com/support/solutions/43000583777-harami-bearish/) | Medium | Reversal | 2 | `Candle.Harami.Bearish` |
| [Harami - Bullish](https://www.tradingview.com/support/solutions/43000583778-harami-bullish/) | Medium | Reversal | 2 | `Candle.Harami.Bullish` |
| [Harami Cross - Bearish](https://www.tradingview.com/support/solutions/43000592707-harami-cross-bearish/) | Medium | Reversal | 2 | `Candle.HaramiCross.Bearish` |
| [Harami Cross - Bullish](https://www.tradingview.com/support/solutions/43000592708-harami-cross-bullish/) | Medium | Reversal | 2 | `Candle.HaramiCross.Bullish` |
| [Inverted Hammer - Bullish](https://www.tradingview.com/support/solutions/43000583780-inverted-hammer-bullish/) | Weak | Reversal | 1 | `Candle.InvertedHammer` |
| [Kicking - Bearish](https://www.tradingview.com/support/solutions/43000583781-kicking-bearish/) | Strong | Reversal | 2 | `Candle.Kicking.Bearish` |
| [Kicking - Bullish](https://www.tradingview.com/support/solutions/43000583782-kicking-bullish/) | Strong | Reversal | 2 | `Candle.Kicking.Bullish` |
| [Long Lower Shadow - Bullish](https://www.tradingview.com/support/solutions/43000583783-long-lower-shadow-bullish/) | Weak | Reversal | 1 | `Candle.LongShadow.Lower` |
| [Long Upper Shadow - Bearish](https://www.tradingview.com/support/solutions/43000583784-long-upper-shadow-bearish/) | Weak | Reversal | 1 | `Candle.LongShadow.Upper` |
| [Marubozu Black - Bearish](https://www.tradingview.com/support/solutions/43000583785-marubozu-black-bearish/) | Weak | Continuation | 1 | `Candle.Marubozu.Black` |
| [Marubozu White - Bullish](https://www.tradingview.com/support/solutions/43000583786-marubozu-white-bullish/) | Weak | Continuation | 1 | `Candle.Marubozu.White` |
| [Morning Doji Star - Bullish](https://www.tradingview.com/support/solutions/43000592704-morning-doji-star-bullish/) | Medium | Reversal | 3 | `Candle.MorningDojiStar.Bullish` |
| [Morning Star - Bullish](https://www.tradingview.com/support/solutions/43000583787-morning-star-bullish/) | Strong | Reversal | 3 | `Candle.MorningStar` |
| [On Neck - Bearish](https://www.tradingview.com/support/solutions/43000592722-on-neck-bearish/) | Weak | Continuation | 2 | `Candle.OnNeck.Bearish` |
| [Piercing - Bullish](https://www.tradingview.com/support/solutions/43000592558-piercing-bullish/) | Medium | Reversal | 2 | `Candle.Piercing.Bullish` |
| [Rising Three Methods - Bullish](https://www.tradingview.com/support/solutions/43000592711-rising-three-methods-bullish/) | Strong | Continuation | 5 | `Candle.RisingThreeMethods.Bullish` |
| [Rising Window - Bullish](https://www.tradingview.com/support/solutions/43000592721-rising-window-bullish/) | Medium | Continuation | 2 | `Candle.RisingWindow.Bullish` |
| [Shooting Star - Bearish](https://www.tradingview.com/support/solutions/43000583789-shooting-star-bearish/) | Weak | Reversal | 1 | `Candle.ShootingStar` |
| [Spinning Top Black](https://www.tradingview.com/support/solutions/43000583791-spinning-top-black/) | Weak | Reversal | 1 | `Candle.SpinningTop.Black` |
| [Spinning Top White](https://www.tradingview.com/support/solutions/43000583790-spinning-top-white/) | Weak | Reversal | 1 | `Candle.SpinningTop.White` |
| [Three Black Crows - Bearish](https://www.tradingview.com/support/solutions/43000583792-three-black-crows-bearish/) | Strong | Reversal | 3 | `Candle.3BlackCrows` |
| [Three White Soldiers - Bullish](https://www.tradingview.com/support/solutions/43000583793-three-white-soldiers-bullish/) | Strong | Reversal | 3 | `Candle.3WhiteSoldiers` |
| [Tri-Star - Bearish](https://www.tradingview.com/support/solutions/43000583794-tri-star-bearish/) | Medium | Reversal | 3 | `Candle.TriStar.Bearish` |
| [Tri-Star - Bullish](https://www.tradingview.com/support/solutions/43000583796-tri-star-bullish/) | Medium | Reversal | 3 | `Candle.TriStar.Bullish` |
| [Tweezer Bottom - Bullish](https://www.tradingview.com/support/solutions/43000592709-tweezer-bottom-bullish/) | Medium | Reversal | 2 | `Candle.TweezerBottom.Bullish` |
| [Tweezer Top - Bearish](https://www.tradingview.com/support/solutions/43000592710-tweezer-top-bearish/) | Medium | Reversal | 2 | `Candle.TweezerTop.Bearish` |
| [Upside Tasuki Gap - Bullish](https://www.tradingview.com/support/solutions/43000592725-upside-tasuki-gap-bullish/) | Medium | Continuation | 3 | `Candle.UpsideTasukiGap.Bullish` |

Daily fields have no suffix. Other intervals append `|1`, `|5`, `|15`, `|30`, `|60`, `|120`, `|240`, `|1W`, or `|1M`.

## Detector rules to preserve

- Default trend mode is `SMA50`: close below the current 50-bar SMA means downtrend; above means uptrend. Optional chart modes are SMA50 plus SMA200, and no trend detection. The recorded screener exposes an interval, not a trend-mode selector.
- Candle body average is a 14-period EMA of `abs(close - open)`. Small and long bodies use strict `<` and `>` comparisons against it. Pine EMA initializes from the first available non-missing sample; it does not require 14 samples before producing a value.
- A doji body is at most 5% of the nonzero high-low range. Ordinary Doji additionally requires approximately equal shadows and excludes dragonfly/gravestone shapes at the displayed signal condition. Dragonfly and gravestone use their separate shadow/body tests.
- Shadow-presence and marubozu tolerances use 5% of body. Hammer-family long shadows use a factor of 2. Long Lower/Upper Shadow uses strictly more than 75% of range. Spinning tops require each shadow to occupy at least 34% of range and exclude doji bodies.
- On Neck and Tweezer near-equality tolerance is 5% of the current body EMA. Tweezer Bottom uses the **previous downtrend**, a prior long black body, and a current white body. Tweezer Top mirrors that with the previous uptrend.
- Harami and Harami Cross require the current **entire high-low range** to be contained within the previous body in the official source. Do not replace that predicate with body-only containment based on prose alone.
- Engulfing checks trend at the current bar and requires a current long body, prior small body, opposite colors, complete prior body coverage, and at least one strict coverage boundary.
- Abandoned Baby requires full wick gaps around the middle doji and trend two bars ago. The source does not require long first/third bodies even though the article describes them as tall.
- Three White Soldiers and Three Black Crows have no SMA trend guard in the source. They require three long same-color bodies, consecutive opens inside prior bodies, advancing/declining closes, and the relevant shadow strictly below 5% of range.
- Rising/Falling Three Methods uses five bars with the three intervening small opposite-color bodies inside the first bar's high-low range. The last long body must close beyond the first close.
- The source uses strict versus inclusive comparisons deliberately and different trend offsets per pattern. Port the recognition predicates, not input visibility defaults or label drawing code.

## Research review

The official source supersedes an initially found community copy at `shunjizhan/all-candlestick-pattern-indicators`. That older copy incorrectly used `C_UpTrend[1]` for Tweezer Bottom; the official version uses `C_DownTrend[1]`. No third-party source is needed as implementation authority.

This document establishes catalog and detector references. Browser verification and cross-layer implementation checks belong to the task's main checklist. Temporary frame extracts, responses, and source downloads are disposable research artifacts and must be removed after implementation and review.

## Derived interval implementation checklist

- [x] Find the snapshot column mismatch for the recorded 2-hour interval.
- [x] Confirm the existing ProScript aggregation comment is stale; inspect the stock source session alignment.
- [x] Add session-aligned two-hour and four-hour aggregation and separate snapshot flags.
- [x] Verify DST, gaps, session boundaries, short final bars, forming trailing bars, and truncated history.
- [x] Verify snapshot writes and projected two-hour/four-hour reads with service tests.
- [x] Record implementation review.
- [x] Remove research artifacts after other task agents finish using them.


### Derived interval review

The existing `120` column mapping points at hourly snapshots. Reading a bare `Candle.*` key through that mapping would silently return one-hour patterns. Native four-hour stock history also aggregates at UTC boundaries, which does not preserve TradingView's 09:30 regular-session anchor.

`services/scanner/src/candlestick-timeframes.ts` groups verified US-listed stocks' hourly source bars from 09:30 New York time, with DST handled by `Intl`. It keeps forming trailing buckets and short session-final bars, excludes a truncated leading bucket, and preserves the session anchor across missing hours. The hourly snapshot stores separate `Candle.*|120` and `Candle.*|240` keys. Only candlestick column reads route to those keys; other indicator behavior stays unchanged.

The stock lake can contain imported international symbols. A bounded batch query to `symbol_directory` verifies the US exchange before using the New York session. Unknown exchanges and index series leave derived readiness absent because their exchange-session metadata is unavailable. A selected 2-hour or 4-hour candlestick filter therefore reports incomplete coverage for those rows. Other native candlestick intervals remain available where maintained.

Service TypeScript validation (`tsc --noEmit -p tsconfig.json`) passed. Narrow service verification: 41 tests passed across `candlestick-timeframes.test.mts`, `rows.test.mts`, and `snapshot-worker.test.mts`. This includes distinct one-hour/two-hour/four-hour Doji outputs, exact suffixed SQL projections, missing US exchange metadata, singleton native readiness, and existing snapshot worker regression cases. Browser/DevTools verification is owned by the main task.

Research cleanup: all 25 task-created frames, contact sheets, downloaded responses, and source extracts were removed after catalog/source validation and implementation review. The original user recording was retained.
