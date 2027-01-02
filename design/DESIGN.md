---
version: 1.0
name: ProCharting-Design-System
description: >
  ProCharting is a data-dense trading terminal with TradingView-derived ergonomics
  drawn on a violet-midnight canvas. Electric lime is the single action/positive
  accent, hot pink the single counter/negative accent. Typography follows the
  Sentry scale — Rubik at 400/500/600/700 carries every UI role, Monaco carries
  prices and code. Chrome is
  flat: depth comes from a four-step surface ladder and 1px hairlines, with real
  shadows reserved for floating layers (menus, modals). Density is the point —
  38px control rows, 2–8px gaps, zero decorative padding.

mobile-colors-light:
  background: "#ffffff"
  foreground: "#20212b"
  muted: "#858585"
  divider: "#ebebed"
  selected: "#efeff0"
  positive: "#008577"
  negative: "#c62435"
  icon: "#111214"
  focus: "#2962ff"
  warning: "#ff5900"
  scrim: "rgba(0, 0, 0, 0.32)"
mobile-colors-dark:
  background: "#131722"
  foreground: "#d1d4dc"
  muted: "#8a8d97"
  divider: "#2a2e39"
  selected: "#2a2e39"
  positive: "#4db6ac"
  negative: "#f77c80"
  icon: "#f8f9fd"
  focus: "#90b2ff"
  warning: "#ff9a57"
  scrim: "rgba(0, 0, 0, 0.32)"
mobile-badges:
  ink: "#ffffff"
  red: "#be1230"
  cyan: "#119dce"
  teal: "#087b6c"
  blue: "#0804b8"
  green: "#249125"
  pale: "#eaf0f8"
  black: "#111214"
  orange: "#ff5900"
  purple: "#7660d7"
mobile-layout:
  font-family: '-apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif'
  topbar-height: 48px
  tabs-height: 52px
  row-height: 60px
  badge-size: 36px
  content-inset: 16px
  item-gap: 12px
  bottom-bar-height: 52px
  label-size: 18px
  detail-size: 15px
  caption-size: 12px
  group-size: 14px
  group-height: 36px
  icon-size: 24px
  touch-size: 44px
  radius-pill: 9999px
  sheet-radius: 24px
  tab-radius: 14px
  chip-radius: 12px
  tab-label-size: 17px
  brand-size: 16px
  demo-size: 9px
  quote-width: 128px
  quote-max-width: 44%
  badge-long-size: 8px
  badge-four-size: 10px
  badge-medium-size: 14px
  badge-single-size: 25px
  disabled-opacity: 0.45
  chart-price-size: 32px
  chart-axis-width: 56px
  chart-axis-height: 20px
colors:
  surface-0: "#150f23"
  surface-1: "#1f1633"
  surface-2: "#271d3e"
  surface-3: "#362d59"
  surface-light: "#ffffff"
  border-subtle: "rgba(207, 207, 219, 0.16)"
  border-strong: "rgba(121, 98, 140, 0.48)"
  text-strong: "#fffaff"
  text-muted: "#bdb8c0"
  accent: "#c2ef4e"
  accent-contrast: "#150f23"
  accent-soft: "rgba(194, 239, 78, 0.14)"
  accent-pink: "#fa7faa"
  focus-ring: "#9dc1f5"
  positive: "#c2ef4e"
  negative: "#fa7faa"
  warn: "#fae07a"
  positive-dense: "#c2ef4e"
  negative-dense: "#fa7faa"
  warn-dense: "#fae07a"
  scrim: "rgba(0, 0, 0, 0.5)"
  chart-bull: "#089981"
  chart-bear: "#f23645"
  chart-badge-ink: "#ffffff"
  chart-axis-ink: "#b8b8b8"
  chart-axis-bg: "#1b132d"
  chart-drawing-stats-bg: "rgba(70, 70, 70, 0.9)"
  chart-drawing-stats-ink: "#ffffff"
  chart-earnings-upcoming: "#e040fb"
  chart-canvas-bottom: "#150f23"
  chart-session-pre: "rgba(255, 152, 0, 0.08)"
  chart-session-post: "rgba(41, 98, 255, 0.08)"
  skeleton-base: "{colors.surface-2}"
  skeleton-sheen: "{colors.surface-3}"

colors-light:
  surface-0: "#f8f5fb"
  surface-1: "#ffffff"
  surface-2: "#f0eef6"
  surface-3: "#e8e1f0"
  border-subtle: "rgba(31, 22, 51, 0.13)"
  border-strong: "rgba(66, 32, 130, 0.26)"
  text-strong: "#1f1633"
  text-muted: "#746783"
  accent: "#422082"
  accent-contrast: "#ffffff"
  accent-soft: "rgba(66, 32, 130, 0.10)"
  accent-pink: "#c84274"
  focus-ring: "#6a5fc1"
  positive: "#16846d"
  negative: "#c84274"
  warn: "#b98a12"
  positive-dense: "#0f6f5d"
  negative-dense: "#ad285b"
  warn-dense: "#7a5a00"
  scrim: "rgba(0, 0, 0, 0.5)"
  chart-bull: "#089981"
  chart-bear: "#f23645"
  chart-badge-ink: "#ffffff"
  chart-axis-ink: "#0f0f0f"
  chart-axis-bg: "#f0eef6"
  chart-drawing-stats-bg: "rgba(242, 242, 242, 0.9)"
  chart-drawing-stats-ink: "#0f0f0f"
  chart-earnings-upcoming: "#e040fb"
  chart-canvas-bottom: "#ffffff"
  chart-session-pre: "rgba(255, 152, 0, 0.08)"
  chart-session-post: "rgba(41, 98, 255, 0.08)"

# Financials view surface aliases (§ Financials view). Both themes carry TradingView's measured
# neutrals: dark its black theme (re-measured 2026-10-27 at 1301 and 1916), light its white one.
# The widget bar beside the view keeps the brand ladder in dark. The keys from fin-ink-strong on
# are TradingView's values in both themes, some declared before the work that reads them.
colors-financials:
  fin-bg: "#000000"
  fin-ink: "#b8b8b8"
  fin-ink-soft: "#b8b8b8"
  fin-ink-muted: "#8c8c8c"
  fin-ink-faint: "#555555"
  fin-rule: "#303030"
  fin-rule-strong: "#464646"
  fin-rule-soft: "#222222"
  fin-chart-grid: "#222222"
  fin-logo-bg: "#222222"
  fin-logo-ink: "#636363"
  fin-selection: "#143a87"
  fin-bar-hatch: "#0c3299"
  fin-fill: "#222222"
  fin-fill-hover: "#2b2b2b"
  fin-pill-active-bg: "#f2f2f2"
  fin-pill-active-ink: "#000000"
  fin-segment-thumb: "#464646"
  fin-segment-shadow: "0 0 6px #000000"
  fin-row-hover: "#222222"
  fin-seam: "#000000"
  fin-row-highlight: "#132042"
  fin-row-highlight-rule: "#131313"
  fin-card-quiet: "#131313"
  fin-hover-band: "rgba(26, 26, 26, 0.5)"
  fin-edge: "#2b2b2b"
  fin-tooltip-bg: "#2b2b2b"
  fin-tooltip-ink: "#ffffff"
  fin-tooltip-list-ink: "#dbdbdb"
  fin-series-tip-shadow: "0 2px 4px rgba(0, 0, 0, 0.4)"
  fin-series-tip-date: "#b8b8b8"
  fin-crosshair: "#464646"
  fin-series-axis-ink: "#dbdbdb"
  fin-up: "#089981"
  fin-down: "#f23645"
  fin-link: "#2962ff"
  fin-fund-link: "#5b9cf6"
  fin-fund-link-hover: "#3179f5"
  fin-fund-link-hover-fill: "#142e61"
  fin-scroll-thumb: "#555555"
  fin-ink-strong: "#ffffff"
  fin-back-hover-ink: "#ffffff"
  fin-link-hover: "#1e53e5"
  fin-common-tip-bg: "#2b2b2b"
  fin-common-tip-ink: "#f2f2f2"
  fin-pager-ink: "#b8b8b8"
  fin-pager-ink-hover: "#ffffff"
  fin-pager-ink-disabled: "#555555"
  fin-define-ink: "#555555"
  fin-define-ink-hover: "#8c8c8c"
  fin-term-underline: "#dbdbdb"
  fin-table-row-hover: "{colors-financials.fin-bg}"
  fin-menu-bg: "#131313"
  fin-menu-shadow: "0 2px 4px rgba(0, 0, 0, 0.4)"
  fin-menu-title: "#808080"
  fin-overflow-hover-ink: "#c9c9c9"
  fin-session-before-open: "#fb8c00"
  fin-session-after-close: "#2962ff"
  fin-popup-shadow: "0 0 2px 0 #000000, 0 3px 9px 0 #000000"
  fin-session-chip-before-open-bg: "rgba(255, 152, 0, 0.2)"
  fin-session-chip-before-open-ink: "#ff9100"
  fin-session-chip-after-close-bg: "rgba(68, 138, 255, 0.2)"
  fin-session-chip-after-close-ink: "#82b1ff"
  fin-region-0: "#222222"
  fin-region-1: "#491070"
  fin-region-2: "#6a1b9a"
  fin-region-3: "#8e24aa"
colors-financials-light:
  fin-bg: "#ffffff"
  fin-ink: "#000000"
  fin-ink-soft: "#464646"
  fin-ink-muted: "#707070"
  fin-ink-faint: "#b8b8b8"
  fin-rule: "#f2f2f2"
  fin-rule-strong: "#ebebeb"
  fin-rule-soft: "#f2f2f2"
  fin-chart-grid: "#f2f2f2"
  fin-logo-bg: "#ebebeb"
  fin-logo-ink: "#ffffff"
  fin-selection: "#bbd9fb"
  fin-bar-hatch: "#bbd9fb"
  fin-fill: "#f2f2f2"
  fin-fill-hover: "#ebebeb"
  fin-pill-active-bg: "#1a1a1a"
  fin-pill-active-ink: "#ffffff"
  fin-segment-thumb: "#ffffff"
  fin-segment-shadow: "0 0 6px #ebebeb"
  fin-row-hover: "#f2f2f2"
  fin-seam: "#ebebeb"
  fin-row-highlight: "#e3effd"
  fin-row-highlight-rule: "#ffffff"
  fin-card-quiet: "#f9f9f9"
  fin-hover-band: "#f8f8f8"
  fin-edge: "#ebebeb"
  fin-series-tip-shadow: "0 2px 4px rgba(0, 0, 0, 0.2)"
  fin-crosshair: "#dbdbdb"
  fin-series-axis-ink: "#000000"
  fin-up: "#089981"
  fin-down: "#f23645"
  fin-link: "#2962ff"
  fin-fund-link: "#2962ff"
  fin-fund-link-hover: "#1e53e5"
  fin-fund-link-hover-fill: "#e3effd"
  fin-scroll-thumb: "#dbdbdb"
  fin-ink-strong: "#000000"
  fin-back-hover-ink: "#000000"
  fin-common-tip-bg: "#1a1a1a"
  fin-pager-ink: "#000000"
  fin-pager-ink-hover: "#000000"
  fin-pager-ink-disabled: "#b8b8b8"
  fin-define-ink: "#dbdbdb"
  fin-define-ink-hover: "#707070"
  fin-term-underline: "#000000"
  fin-table-row-hover: "#f2f2f2"
  fin-menu-bg: "#ffffff"
  fin-menu-shadow: "0 2px 4px rgba(0, 0, 0, 0.2)"
  fin-overflow-hover-ink: "#000000"
  fin-popup-shadow: "0 0 2px 0 #dbdbdb, 0 3px 9px 0 #ebebeb"
  fin-session-chip-before-open-bg: "rgba(255, 152, 0, 0.15)"
  fin-session-chip-before-open-ink: "#ef6c00"
  fin-session-chip-after-close-bg: "rgba(41, 98, 255, 0.15)"
  fin-session-chip-after-close-ink: "#143eb2"
  fin-region-0: "#ebebeb"
  fin-region-1: "#ce93d8"
  fin-region-2: "#9c27b0"
  fin-region-3: "#6a1b9a"
# Widget bar aliases the Watchlist menu reads (§ Watchlist menu). A subset of the app's --wb-* set,
# values verbatim from globals.css. Dark resolves to the brand ladder; light carries TradingView's
# measured neutrals. wb-menu-* are new: the open list's inverted pill and the menu's own shadow.
colors-widgetbar:
  wb-bg: "color-mix(in srgb, {colors.surface-1} 94%, {colors.surface-0})"
  wb-text: "{colors.text-strong}"
  wb-muted: "{colors.text-muted}"
  wb-divider: "{colors.border-subtle}"
  wb-hover: "rgba(255, 255, 255, 0.06)"
  wb-primary-bg: "{colors.accent}"
  wb-primary-text: "{colors.accent-contrast}"
  wb-menu-current-bg: "{colors.text-strong}"
  wb-menu-current-text: "{colors.surface-0}"
  wb-menu-shadow: "0 2px 4px rgba(0, 0, 0, 0.4)"
  wb-switch-off: "color-mix(in srgb, {colors.text-muted} 50%, {colors.surface-1})"
colors-widgetbar-light:
  wb-bg: "#ffffff"
  wb-text: "#0f0f0f"
  wb-muted: "#707070"
  wb-divider: "#ebebeb"
  wb-hover: "#f2f2f2"
  wb-primary-bg: "#2e2e2e"
  wb-primary-text: "#ffffff"
  wb-menu-current-bg: "{colors-widgetbar-light.wb-primary-bg}"
  wb-menu-current-text: "{colors-widgetbar-light.wb-primary-text}"
  wb-menu-shadow: "0 2px 4px rgba(0, 0, 0, 0.2)"
  wb-switch-off: "#9c9c9c"
# Financials data marks: TradingView's series palette, identical in both themes except
# viz-estimate (light: #ebebeb) and viz-dividend-retained (light: #ebebeb).
colors-viz:
  viz-series-1: "#448aff"
  viz-series-2: "#4dd0e1"
  viz-series-3: "#f57f17"
  viz-series-4: "#b388ff"
  viz-series-5: "#fbc02d"
  viz-series-6: "#5b9cf6"
  viz-series-7: "#ea80fc"
  viz-series-8: "#3179f5"
  viz-series-9: "#42bda8"
  viz-series-10: "#f06292"
  viz-series-11: "#82b1ff"
  viz-series-12: "#ffab40"
  viz-series-13: "#66bb6a"
  viz-series-14: "#f7525f"
  viz-series-15: "#4dd0e1"
  viz-series-16: "#fdd835"
  viz-series-17: "#ff4081"
  viz-series-18: "#90bff9"
  viz-series-19: "#f57f17"
  viz-start: "#24b29b"
  viz-add: "#ffa726"
  viz-subtract: "#ff4081"
  viz-total: "#3179f5"
  viz-beat: "#24b29b"
  viz-miss: "#f7525f"
  viz-reported-eps: "#3179f5"
  viz-reported-revenue: "#ff9800"
  viz-free-cash-flow: "#00bcd4"
  viz-liabilities: "#26c6da"
  viz-minority-interest: "#26c6da"
  viz-preferred-stock: "#b388ff"
  viz-summary-income: "#4dd0e1"
  viz-summary-income-negative: "#f23645"
  viz-summary-revenue-negative: "#ffb74d"
  viz-summary-market-cap: "#9c9c9c"
  viz-estimate: "#464646"
  viz-estimate-mark: "#a8a8a8"
  viz-dividend-retained: "#464646"
  viz-dividend-retained-mark: "#a8a8a8"
# Financials view text (§ Financials view, Type): TradingView's body font and figures, both themes.
typography-financials:
  fin-font: "-apple-system, BlinkMacSystemFont, Trebuchet MS, Roboto, Ubuntu, sans-serif"
  fontFeatureSettings: '"tnum", "lnum"'
  textRendering: auto
  fontSmoothing: antialiased
  fin-axis-tracking: 0.4px # a card's y labels only; every other chart label keeps the font's spacing

typography:
  display-hero:
    fontFamily: "Rubik, -apple-system, system-ui, sans-serif"
    fontSize: clamp(44px, 7.5vw, 88px)
    fontWeight: 700
    lineHeight: 1.2
    letterSpacing: 0
  display-large:
    fontFamily: "Rubik, -apple-system, system-ui, sans-serif"
    fontSize: 60px
    fontWeight: 500
    lineHeight: 1.1
    letterSpacing: 0
  heading-xl:
    fontFamily: "Rubik, -apple-system, system-ui, Segoe UI, Helvetica, Arial, sans-serif"
    fontSize: 30px
    fontWeight: 500
    lineHeight: 1.2
    letterSpacing: 0
  heading-lg:
    fontFamily: "Rubik, -apple-system, system-ui, sans-serif"
    fontSize: 27px
    fontWeight: 500
    lineHeight: 1.25
    letterSpacing: 0
  heading-md:
    fontFamily: "Rubik, -apple-system, system-ui, sans-serif"
    fontSize: 24px
    fontWeight: 500
    lineHeight: 1.25
    letterSpacing: 0
  heading-sm:
    fontFamily: "Rubik, -apple-system, system-ui, sans-serif"
    fontSize: 20px
    fontWeight: 600
    lineHeight: 1.25
    letterSpacing: 0
  title-sm:
    fontFamily: "Rubik, -apple-system, system-ui, sans-serif"
    fontSize: 18px
    fontWeight: 600
    lineHeight: 1.33
    letterSpacing: 0
  body-lg:
    fontFamily: "Rubik, -apple-system, system-ui, sans-serif"
    fontSize: 16px
    fontWeight: 400
    lineHeight: 1.6
    letterSpacing: 0
  body-strong:
    fontFamily: "Rubik, -apple-system, system-ui, sans-serif"
    fontSize: 16px
    fontWeight: 600
    lineHeight: 1.5
    letterSpacing: 0
  body-md:
    fontFamily: "Rubik, -apple-system, system-ui, sans-serif"
    fontSize: 16px
    fontWeight: 500
    lineHeight: 1.5
    letterSpacing: 0
  eyebrow:
    fontFamily: "Rubik, -apple-system, system-ui, sans-serif"
    fontSize: 15px
    fontWeight: 500
    lineHeight: 1.4
    letterSpacing: 0
  button-cap:
    fontFamily: "Rubik, -apple-system, system-ui, sans-serif"
    fontSize: 14px
    fontWeight: 700
    lineHeight: 1.14
    letterSpacing: 0.2px
  button-cap-light:
    fontFamily: "Rubik, -apple-system, system-ui, sans-serif"
    fontSize: 14px
    fontWeight: 500
    lineHeight: 1.29
    letterSpacing: 0.2px
  caption:
    fontFamily: "Rubik, -apple-system, system-ui, sans-serif"
    fontSize: 14px
    fontWeight: 400
    lineHeight: 1.43
    letterSpacing: 0
  micro-cap:
    fontFamily: "Rubik, -apple-system, system-ui, sans-serif"
    fontSize: 10px
    fontWeight: 600
    lineHeight: 1.8
    letterSpacing: 0.25px
    transform: uppercase
  code:
    fontFamily: "Monaco, Menlo, Ubuntu Mono, Geist Mono, monospace"
    fontSize: 16px
    fontWeight: 400
    lineHeight: 1.5
    letterSpacing: 0
  code-strong:
    fontFamily: "Monaco, Menlo, Ubuntu Mono, Geist Mono, monospace"
    fontSize: 16px
    fontWeight: 700
    lineHeight: 1.5
    letterSpacing: 0
  input:
    fontFamily: "Rubik, -apple-system, system-ui, sans-serif"
    fontSize: 14px
    fontWeight: 500
    lineHeight: 1.29
    letterSpacing: 0
  body-dense:
    fontFamily: "Rubik, -apple-system, system-ui, sans-serif"
    fontSize: 13px
    fontWeight: 400
    lineHeight: 1.43
    letterSpacing: 0
  body-dense-strong:
    fontFamily: "Rubik, -apple-system, system-ui, sans-serif"
    fontSize: 13px
    fontWeight: 600
    lineHeight: 1.43
    letterSpacing: 0
  control:
    fontFamily: "Rubik, -apple-system, system-ui, sans-serif"
    fontSize: 12px
    fontWeight: 700
    lineHeight: 1.17
    letterSpacing: 0.2px
  control-light:
    fontFamily: "Rubik, -apple-system, system-ui, sans-serif"
    fontSize: 12px
    fontWeight: 500
    lineHeight: 1.33
    letterSpacing: 0.2px
  label-dense:
    fontFamily: "Rubik, -apple-system, system-ui, sans-serif"
    fontSize: 11px
    fontWeight: 500
    lineHeight: 1.36
    letterSpacing: 0
  price-mono:
    fontFamily: "Monaco, Menlo, Ubuntu Mono, Geist Mono, monospace"
    fontSize: 12px
    fontWeight: 500
    lineHeight: 1.2
    letterSpacing: 0
  mono-dense:
    fontFamily: "Monaco, Menlo, Ubuntu Mono, Geist Mono, monospace"
    fontSize: 11px
    fontWeight: 500
    lineHeight: 1.2
    letterSpacing: 0

rounded:
  xs: 4px
  sm: 6px
  md: 8px
  pill: 999px
  circle: 50%
# Financials view radii off the scale (§ Shapes): TradingView's, both themes.
rounded-financials:
  fin-radius-card: 12px # the "No dividends" quiet card (TradingView, re-measured 2026-10-31)
  fin-radius-popup: 10px # the chart's earnings card (TradingView)

spacing:
  s1: 2px
  s2: 4px
  s3: 6px
  s4: 8px
  s5: 10px
  s6: 12px
  s7: 16px
  s8: 20px
  s9: 24px

frame:
  topbar-height: 38px
  rail-width: 52px
  rail-width-mobile: 44px

motion:
  fast: 120ms ease
  ui: 160ms ease
  skeleton: 1400ms linear
  skeleton-in: 160ms ease 140ms

components:
  native-account-menu:
    scope: "React Native app; same project accounts as the website"
    appearance: "Light shipping; --mobile-* colors and platform system typography"
    anatomy: "Safe area / Back 44px / scrollable welcome and form / footer 64px + bottom inset"
    brand: "brand-logo tile on the 24 grid, V knocked out, 44px, mobile icon color"
    welcome: "20px/500, 26px line height, centered, 8px mark gap, 40px bottom gap"
    content: "24px vertical and 16px horizontal inset"
    action: "48px minimum, 12px radius and icon gap, 16px horizontal inset, native label18"
    providers: "Google / GitHub, 16px stack gap; 24px divider margins; Email below"
    providerMarks: "22px; existing Google multicolor SVG paths; GitHub path uses mobile-icon"
    input: "48px minimum, 12px radius/inset, 1px mobile-divider border, native label18"
    fieldLabel: "14px, 8px gap; fields separated by 16px"
    primary: "mobile-icon fill and mobile-background ink; 600 weight, centered"
    feedback: "15px/22px; mobile-negative errors and mobile-muted notices"
    reference: "gallery/components/native-account-menu.html"
  native-account-menu-hover:
    fill: "{mobile-colors-light.selected}"
    ink: "{mobile-colors-light.foreground}"
  native-account-menu-active:
    fill: "{mobile-colors-light.selected}"
    ink: "{mobile-colors-light.foreground}"
  native-account-menu-focused:
    outline: "2px {mobile-colors-light.focus}"
  native-account-menu-disabled:
    opacity: 0.45
  native-watchlist:
    scope: "React Native app entry screen only; user-provided 2026-09-06 video"
    appearance: "Light first; dedicated --mobile-* tokens, no desktop token changes"
    anatomy: "Safe area · 48px header · 52px horizontal watchlists · 44px minimum quote status strip · minimum 60px rows · 52px bottom bar + safe area"
    typography: "Platform system font; tabular price figures; ticker/price 18px, detail/change 15px, navigation 12px"
    badge: "36px circle; 12px gap; 16px horizontal inset"
    reference: "gallery/components/native-watchlist.html"
  native-watchlist-quote-status:
    anatomy: "44px minimum strip below collection tabs; 16px inset; 8px gap; 12px muted status; right-aligned 44px Refresh target"
    states: "Loading; ready with fetched time; stale; unavailable; unsupported"
    content: "Fetched HH:MM:SS · Prices may be delayed; missing quotes never receive invented numbers"
  native-watchlist-price-flash:
    anatomy: "As price-flash: unchanged digits, then the changed digits (the tail)"
    hold: 500ms
  native-watchlist-price-flash-up:
    textColor: "{mobile-colors-light.positive}"
  native-watchlist-price-flash-down:
    textColor: "{mobile-colors-light.negative}"
  native-watchlist-hover:
    fill: "{mobile-colors-light.selected}"
    ink: "{mobile-colors-light.foreground}"
  native-watchlist-active:
    fill: "{mobile-colors-light.selected}"
    ink: "{mobile-colors-light.foreground}"
    marker: "Selected 14px-radius watchlist tab / filled bookmark and bold bottom label on the plain bottom bar"
  native-watchlist-focused:
    outline: "2px {mobile-colors-light.focus}"
  native-watchlist-disabled:
    opacity: 0.45
  native-watchlist-sheet:
    anatomy: "Bottom-aligned modal; 24px upper corners; 16px inset; 44px close target; 52px sort choices"
    scrim: "{mobile-colors-light.scrim}"
    content: "Sort original order/A–Z/gainers within each section, or selected symbol's market quote with source, fetched time and explicit status"
  native-chart-screen:
    scope: "React Native chart destination opened from a watchlist row; light first"
    anatomy: "Safe area · 48px header with 44px back and 44px overflow targets · badge + two-line identity · flexible plot · 52px timeframe row · 52px bottom bar + safe area"
    typography: "Platform system font; price 32px tabular, change 18px tabular, company 15px muted, axis labels 12px muted tabular"
    plot: "Right price axis 56px; bottom time axis 20px; 8px top pad; five horizontal grid lines on the price ticks; no vertical grid"
    candles: "Body 70% of column pitch, minimum 1px tall; 1px centred wick; up {mobile-colors-light.positive}, down {mobile-colors-light.negative}"
    range: "Lowest low to highest high, padded 4% each side; a flat series takes a symmetric 2% range"
    timeframes: "1D 1W 1M 3M 1Y 5Y — 5m/96, 30m/120, 1d/24, 1d/66, 1d/252, 1w/260"
    reference: "gallery/components/native-chart-screen.html"
  native-chart-screen-loading:
    content: "Centred 15px muted Loading chart…; no axes and no skeleton candles"
  native-chart-screen-pending:
    opacity: 0.45
    note: "A timeframe switch dims the previous candles rather than blanking the plot"
  native-chart-screen-empty:
    content: "No price history for this timeframe."
  native-chart-screen-error:
    content: "Chart unavailable. plus a Retry control on the Refresh recipe"
  native-chart-timeframe:
    fill: "{mobile-colors-light.background}"
    ink: "{mobile-colors-light.muted}"
    rounded: "{mobile-layout.tab-radius}"
    typography: "17px/600"
    minHeight: 36px
    padding: 0 13px
  native-chart-timeframe-hover:
    fill: "{mobile-colors-light.selected}"
    ink: "{mobile-colors-light.foreground}"
  native-chart-timeframe-active:
    fill: "{mobile-colors-light.selected}"
    ink: "{mobile-colors-light.foreground}"
  native-chart-timeframe-focused:
    outline: "2px {mobile-colors-light.focus}"
  native-chart-timeframe-disabled:
    opacity: 0.45
  native-symbol-page:
    scope: "React Native symbol page opened from a watchlist row; light first; 2026-09-15 recording"
    anatomy: "Safe area · 48px top bar with 44px Back and 44px overflow · identity row (36px badge, 18/600 name, 15 muted SYMBOL · kind, 8px session dot) · quote block (32/600 tabular price + 15/600 muted unit, 18/600 change + 15 muted suffix, 15/500 range return) · flexible plot · 52px range row · 52px bottom bar + safe area"
    plot: "Left 56px price gutter with labels at the 16px inset; 20px time axis; dashed 4-4 muted previous-close rule; crosshair with a 12px tabular tooltip card (1px divider border, 8px radius, 8px from the top, 16px from the near side); 44px circular style toggle over the plot, 16px from the right and 8px above the time axis"
    ranges: "1D 5D 1M 3M YTD 1Y 5Y All → 5m 30m 1d 1d 1d 1d 1w 1M; bars per venue: 78/288, 65/240, 22/30, 66/90, calendar, 252/365, 260/260, 240/240"
    reference: "gallery/components/native-symbol-page.html"
  native-symbol-range:
    fill: "{mobile-colors-light.background}"
    ink: "{mobile-colors-light.muted}"
    rounded: "{mobile-layout.chip-radius}"
    typography: "15px/600"
    minHeight: 36px
    padding: 0 9px
  native-symbol-range-hover:
    fill: "{mobile-colors-light.selected}"
    ink: "{mobile-colors-light.foreground}"
  native-symbol-range-active:
    fill: "{mobile-colors-light.selected}"
    ink: "{mobile-colors-light.foreground}"
  native-symbol-range-focused:
    outline: "2px {mobile-colors-light.focus}"
  native-symbol-range-disabled:
    opacity: 0.45
  native-symbol-chart:
    scope: "React Native Chart tab; the plot runs to every edge"
    anatomy: "Safe area · plot with right 56px price gutter and 20px time axis · 52px toolbar (18/600 symbol, 18/500 interval, 44px tools and fullscreen targets, hairline top) · 52px bottom bar, hidden in fullscreen"
    legend: "8px inset over the plot: 14/600 SYMBOL · INTERVAL with a muted dot, 14/500 tabular quote in the direction color, or the scrubbed bar's O H L C"
    lastPrice: "18px tag in the gutter, 3px radius, direction fill with background ink, 12/600 tabular; 1-3 dotted rule in the same color across the plot"
    lineStyles: "1.5px close polyline in the drawn range's direction color; area adds that color at 12% fill opacity"
    gestures: "One finger pans the window over 500 loaded bars (empty space past the last bar, five bars kept); two fingers pinch around their focal column between 10 bars and the series; a finger held 350ms without moving is the crosshair"
    timeAxis: "Clock intraday; day and month inside 400 days on screen; month and year beyond"
    reference: "gallery/components/native-symbol-page.html?view=chart (&bars=500 for the pinched-out axis)"
  native-symbol-tool:
    fill: "{mobile-colors-light.background}"
    ink: "{mobile-colors-light.foreground}"
    rounded: "{mobile-layout.chip-radius}"
    typography: "18px/500; the symbol at 600"
    minHeight: 44px
    padding: 0 12px
  native-symbol-tool-hover:
    fill: "{mobile-colors-light.selected}"
  native-symbol-tool-focused:
    outline: "2px {mobile-colors-light.focus}"
  native-symbol-sheet:
    anatomy: "Bottom-aligned modal, 24px upper corners, 36×4 divider handle, 52px header with a 20/600 title and 44px close, 16px inset, 80% maximum height; the search variant is full height with a 48px bar holding a 44px field (10px radius, selected fill, 18px glyph, 15px text) and a 15/600 Close text action, then the 52px All/Stocks/Crypto tab row on the watchlist tab recipe"
    scrim: "{mobile-colors-light.scrim}"
    caption: "12/600 uppercase muted, 0.4px tracking, 16px above and 8px below"
    reference: "gallery/components/native-symbol-page.html?view=interval|search|more"
  native-symbol-chip:
    fill: "{mobile-colors-light.selected}"
    ink: "{mobile-colors-light.foreground}"
    rounded: "{mobile-layout.chip-radius}"
    typography: "15px/600"
    minHeight: 44px
    minWidth: 44px
    padding: 0 14px
    gap: 8px
  native-symbol-chip-hover:
    fill: "{mobile-colors-light.divider}"
  native-symbol-chip-active:
    fill: "{mobile-colors-light.icon}"
    ink: "{mobile-colors-light.background}"
  native-symbol-chip-focused:
    outline: "2px {mobile-colors-light.focus}"
  native-symbol-chip-disabled:
    opacity: 0.45
  native-symbol-tile:
    fill: "{mobile-colors-light.selected}"
    ink: "{mobile-colors-light.foreground}"
    rounded: "{mobile-layout.chip-radius}"
    anatomy: "Three per row, 8px gap, 84px minimum, 24px glyph over a 12/500 centred label"
  native-symbol-tile-hover:
    fill: "{mobile-colors-light.divider}"
  native-symbol-tile-active:
    fill: "{mobile-colors-light.icon}"
    ink: "{mobile-colors-light.background}"
  native-symbol-tile-focused:
    outline: "2px {mobile-colors-light.focus}"
  native-symbol-tile-disabled:
    opacity: 0.45
  native-symbol-result:
    anatomy: "Watchlist row anatomy: 36px badge, 18/500 symbol over 15 muted name, right-aligned 15 exchange over 12 muted kind, 60px minimum, hairline divider"
    messages: "15px muted centred with 40px vertical padding: Type a symbol or company name. / Searching… / No symbols found. / Search unavailable. Check your connection and try again."
  native-financials:
    scope: "React Native symbol page tabs and their bodies: Financials for a stock, Profile and Holdings for a fund; light; TradingView's phone web pages, 2026-10-25"
    anatomy: "Page tab row under the quote · Financials: 24/600/32 'Fundamentals and stats' (32 above, 24 below), six 34px pills, the chosen pill's sections · Profile and Holdings: TradingView's ETF sections · Overview keeps the plot and range row"
    palette: "Content in the light colors-financials-light and colors-viz values (app/mobile/features/financials/lib/financials-colors.ts); chrome in mobile-colors-light"
    inset: "{mobile-layout.content-inset}"
    sections: "Title 20/600/24 (20px chevron when it opens a tab), description 14/400/18 8 under, 13px muted meta on the title line, 16 to the content, 32 under the pills, 48 between sections; fund titles 24/600/32 with a 16/24 description, 24 to the content"
    card: "16/600/24 title with its help glyph on the last word, meta and control on the first line, 8 to the content, 32 between cards; Earnings 24 under the key facts, 16 segment to chart, 16 legend to table, 40 between cards; Segments 5 title to chart, 32 legend to table"
    keyFacts: "One column, 62px pitch: label 14/600/18, value 18/400/28 tabular, unit 11/400 uppercase; fund pairs 16/400 over 16/600 on a 70 pitch"
    table: "Frozen 200px label column (16 inset, 14/400/18, ellipsis), values right-aligned 14/400/18 tabular, 80 wide on a 96 stride, the last 112; 48px head (period over its 12px end date); rows 40, or 56 with a 13px YoY line in fin-up / fin-down; charted row fin-row-highlight with a 4px series accent; opens on its newest columns, edge to edge"
    charts: "The web's phone geometry from the shared libs; a period label on a column under 50px wraps into two 17px lines and the chart grows 17; a price-axis label under the 16px last-value badge is not drawn (native only, until G5d: TradingView paints its 17px badge over the label, as the web does)"
    states: "No skeleton figures: 28px spinner over 16px muted copy; 44px actions on the chip radius at 15/600, the primary icon-filled"
    reference: "gallery/components/native-financials.html (?view=…, ?states=1, ?full=1)"
  native-financials-tab:
    ink: "{colors-financials-light.fin-ink}"
    typography: "16px/600/24px"
    minHeight: 44px
    padding: 12px 0 8px
    gap: 24px
    track: "4px {colors-financials-light.fin-rule}, radius 2, across the inset"
  native-financials-tab-hover:
    bar: "4px {colors-financials-light.fin-rule-strong}"
  native-financials-tab-active:
    bar: "4px {colors-financials-light.fin-ink}, radius 2, the label's width"
  native-financials-tab-focused:
    outline: "2px {mobile-colors-light.focus}"
  native-financials-pill:
    fill: "{colors-financials-light.fin-fill}"
    ink: "{colors-financials-light.fin-ink}"
    rounded: 17px
    typography: "16px/400/24px"
    height: 34px
    hitSlop: "5px above and below: a 44px touch height"
    padding: 0 15px
    gap: 8px
  native-financials-pill-hover:
    fill: "{colors-financials-light.fin-fill-hover}"
  native-financials-pill-active:
    fill: "{colors-financials-light.fin-pill-active-bg}"
    ink: "{colors-financials-light.fin-pill-active-ink}"
  native-financials-pill-focused:
    outline: "2px {mobile-colors-light.focus}"
  native-financials-toggle:
    fill: "transparent"
    ink: "{colors-financials-light.fin-ink}"
    rounded: 6px
    typography: "14px/400/18px"
    height: 28px
    hitSlop: "8px above and below: a 44px touch height"
    padding: 0 8px
    gap: 4px
  native-financials-toggle-hover:
    fill: "{colors-financials-light.fin-fill-hover}"
  native-financials-toggle-active:
    fill: "{colors-financials-light.fin-fill}"
    typography: "14px/600/18px"
  native-financials-toggle-focused:
    outline: "2px {mobile-colors-light.focus}"
  native-financials-toggle-disabled:
    opacity: 0.45
  native-financials-segment:
    fill: "{colors-financials-light.fin-fill}"
    ink: "{colors-financials-light.fin-ink-soft}"
    rounded: 8px
    typography: "14px/500/18px"
    size: "185 × 34 track, padding 3, gap 3; 88 × 28 buttons, radius 5"
    hitSlop: "8px above and below: a 44px touch height"
  native-financials-segment-hover:
    ink: "{colors-financials-light.fin-ink}"
  native-financials-segment-active:
    fill: "{colors-financials-light.fin-segment-thumb}"
    ink: "{colors-financials-light.fin-ink}"
    shadow: "{colors-financials-light.fin-segment-shadow}"
  native-financials-segment-focused:
    outline: "2px {mobile-colors-light.focus}"
  native-financials-pager:
    ring: "28px circle, 1px {colors-financials-light.fin-rule-strong}"
    size: 44px
    icon: 18px
  native-financials-pager-hover:
    fill: "{colors-financials-light.fin-fill-hover}"
  native-financials-pager-focused:
    ring: "2px {mobile-colors-light.focus} inside the ring"
  native-financials-pager-disabled:
    opacity: 0.45
  button-toolbar:
    backgroundColor: "color-mix(in srgb, {colors.surface-1} 18%, transparent)"
    textColor: "color-mix(in srgb, {colors.text-muted} 84%, {colors.text-strong})"
    typography: "{typography.control}"
    rounded: "{rounded.md}"
    border: "1px solid transparent"
    minHeight: 38px
    padding: 0 8px
  button-toolbar-hover:
    backgroundColor: "{colors.surface-2}"
    textColor: "{colors.text-strong}"
  button-toolbar-active:
    backgroundColor: "{colors.accent-soft}"
    textColor: "{colors.text-strong}"
    border: "1px solid color-mix(in srgb, {colors.accent} 40%, transparent)"
  chart-history-control:
    backgroundColor: "transparent"
    textColor: "{colors.text-strong}"
    border: "1px solid transparent"
    rounded: "{rounded.xs}"
    size: 38px
    iconSize: 28px
    iconStrokeWidth: 1.5
  chart-history-control-hover:
    backgroundColor: "color-mix(in srgb, {colors.text-strong} 7%, transparent)"
    textColor: "{colors.text-strong}"
  chart-history-control-focused:
    backgroundColor: "color-mix(in srgb, {colors.text-strong} 7%, transparent)"
    outline: "2px solid color-mix(in srgb, {colors.accent} 62%, transparent)"
    outlineOffset: -2px
  chart-history-control-disabled:
    opacity: 0.5
  button-danger:
    backgroundColor: "{colors.negative}"
    textColor: "{colors.surface-0} — #ffffff in the light theme"
    rounded: "{rounded.md}"
    height: 32px
    padding: "0 14px"
    hoverBackgroundColor: "color-mix(in srgb, {colors.negative} 92%, {colors.surface-0})"
    note: "the commit on a destructive confirm; never more than one per surface"
  button-primary:
    backgroundColor: "{colors.accent}"
    textColor: "{colors.accent-contrast}"
    typography: "{typography.control}"
    rounded: "{rounded.md}"
    minHeight: 32px
    padding: 0 14px
  button-ghost:
    backgroundColor: "transparent"
    textColor: "{colors.text-muted}"
    border: "1px solid {colors.border-strong}"
    typography: "{typography.control}"
    rounded: "{rounded.md}"
    minHeight: 32px
    padding: 0 12px
  button-buy:
    backgroundColor: "{colors.positive}"
    textColor: "{colors.accent-contrast}"
    typography: "{typography.control}"
    rounded: "{rounded.sm}"
  button-sell:
    backgroundColor: "{colors.negative}"
    textColor: "{colors.surface-0}"
    typography: "{typography.control}"
    rounded: "{rounded.sm}"
  menu:
    backgroundColor: "color-mix(in srgb, {colors.surface-1} 97%, #000000)"
    border: "1px solid {colors.border-strong}"
    rounded: "{rounded.md}"
    shadow: "{shadow-menu}"
    padding: 5px
    gap: 2px
    minWidth: 198px
  layout-setup:
    backgroundColor: "color-mix(in srgb, {colors.surface-1} 96%, #000000)"
    textColor: "{colors.text-strong}"
    width: "min(428px, 100vw - 16px)"
    rounded: 6px
    matrixPadding: 10px 12px 0
    choiceSize: 29px 27px
    glyphSize: 21px 19px
    syncRowMinHeight: 32px
    syncSwitchSize: 38px 20px
    syncThumbSize: 14px
  layout-setup-choice-hover:
    backgroundColor: "{colors.surface-2}"
  layout-setup-choice-active:
    backgroundColor: "{colors.accent}"
    textColor: "{colors.accent-contrast}"
  indicator-plot-style-menu:
    extends: menu
    backgroundColor: "{colors.surface-1}"
    width: 256px
    maxHeight: "min(502px, 100dvh - 16px)"
    glyphSize: 22px
    viewportInset: 8px
  auto-trend-line-length-inputs:
    extends: "existing indicator settings numeric rows"
    anatomy: "Minimum line length (bars), Maximum line length (bars), shared explanatory note"
    range: "0–1500 in steps of 1; minimum 0 = Auto, maximum 0 = Any"
    measure: "Bars between first and last confirmed touches; excludes projected extension"
    reference: "gallery/components/dialogs.html#auto-trend-line-length"
  indicator-settings-section:
    extends: "the Style tab's Output values / Input values sections"
    reference: "gallery/components/dialogs.html#vwap-settings"
    borderTop: "none in VWAP's dialog (Inputs and Style), as in TradingView; other indicators' Style sections keep 1px solid {colors.border-subtle}; never on the first section of a tab"
    marginTop: "12px; 0 on the first section; 4px on VWAP's Input values section"
    paddingTop: "VWAP Inputs: 19px, 18px on the first section (its title 41.5px under the tab strip); VWAP Style: 12px on Output values, 2px on Input values; other indicators: 17px under the hairline, 0 on the first section"
    gap: 5px
    titleColor: "{colors.text-muted}"
    titleTypography: "{typography.label-dense} size, micro-cap weight and tracking, uppercase; VWAP's titles take the label-dense leading"
    titleMarginBottom: "VWAP Inputs 12px, VWAP Style 3px, other indicators 4px"
    vwapRhythm: "TradingView's, measured on tv-02, tv-03 and tv-10 from title ink to control and checkbox centres: Inputs title to a checkbox row 41px, to a control row 48.5px, control rows every 50px, last row to the next title 67px; Style last plot row to OUTPUT VALUES 58px, title to Precision 40px, Precision to a checkbox row 42px, checkbox rows every 34px, Values in status line to INPUT VALUES 34px"
  indicator-settings-inputs-row:
    extends: auto-trend-line-length-inputs
    reference: "gallery/components/dialogs.html#vwap-settings"
    minHeight: "42px; 45px in VWAP's dialog (rows every 50px, as in TradingView)"
    columns: "minmax(0, 1fr) 100px with a 16px gap; with an info column (VWAP): minmax(0, 170px) 100px 24px with a 6px gap, so every control starts 176px from the content edge and the info glyph 10px after it, TradingView's measured positions; on a narrow phone the label column gives way first"
    labelTypography: "{typography.input} size at body-dense weight, {colors.text-strong}"
    controlSize: 100px x 35px
    controlBackground: "{colors.surface-0}"
    controlBorder: "1px solid {colors.border-subtle}"
    controlRounded: "{rounded.sm}"
    controlPadding: "0 8px"
    controlOverflow: "a long selected option ellipsizes"
    checkboxRowMinHeight: "34px; 29px in VWAP's dialog"
    checkboxSize: 18px
    checkboxAccent: "color-mix(in srgb, {colors.text-strong} 88%, transparent)"
    checkboxGap: 8px
    pairedRow: "one inline run, as in TradingView: checkbox, 16px, label in a label cell up to 161px, then the number it gates 167px from the content edge (9px left of the select column)"
  indicator-settings-inputs-row-focus:
    controlBorder: "1px solid {colors.accent}"
    controlShadow: "0 0 0 1px {colors.accent}"
    checkboxOutline: "2px solid {colors.focus-ring}, 2px offset"
  indicator-settings-inputs-row-disabled:
    opacity: 0.45
    value: "stays visible"
    description: "aria-describedby to a visually hidden note naming the checkbox that re-enables it"
  settings-info:
    reference: "gallery/components/dialogs.html#vwap-settings"
    size: 24px
    rounded: "{rounded.circle}"
    backgroundColor: transparent
    glyph: "TradingView's mark: a 16px filled circle in the button's ink holding an i (Bands Calculation Mode) or a ? (Timeframe) knocked out in {colors.surface-1}, 1.6px stroke"
    textColor: "{colors.text-muted}, the circle's fill"
    accessibleName: "About <control label>"
  settings-info-hover:
    backgroundColor: "{colors.surface-2}"
    textColor: "{colors.text-strong}, the circle's fill; the glyph stays {colors.surface-1}"
  settings-info-open:
    backgroundColor: "{colors.surface-2}"
    textColor: "{colors.text-strong}"
  settings-info-focus:
    outline: "2px solid {colors.focus-ring}"
    outlineOffset: 1px
  settings-tooltip:
    backgroundColor: "{colors.surface-1}"
    border: "1px solid {colors.border-strong}"
    rounded: "{rounded.md}"
    shadow: "{shadow-menu}"
    padding: 8px 10px
    maxWidth: 240px
    typography: "{typography.body-dense}"
    textColor: "{colors.text-strong}"
    placement: "fixed layer 6px below the button, right edges aligned; flips above when there is no room below; never clipped by the dialog's scrolling body"
    semantics: "role=tooltip, always in the DOM, referenced by aria-describedby from the button and from the control it explains"
    opensOn: "hover, keyboard focus, click or tap; stays open while hovered; Escape and blur close it"
  indicator-style-row:
    extends: "the Style tab's existing plot rows"
    reference: "gallery/components/dialogs.html#vwap-settings"
    minHeight: 42px
    rowGap: 8px
    controlsColumn: "144px from the content edge, right after the labels, shared by the Precision select (label cell up to 128px, 16px gap); the label columns shrink on a narrow phone; VWAP only (the --aligned row modifier), other indicators keep their rows"
    colorButton: "75px x 35px, {colors.surface-0}, 1px {colors.border-subtle}, {rounded.sm}, padding 0 7px 0 4px: a 24px {rounded.xs} colour square, 8px, a 30px x 1px solid line sample, both in the plot colour"
    colorInput: "the native colour input covers the button at opacity 0: a click opens the platform picker; it keeps the accessible name '<plot> color'"
    trigger: "35px plot-style trigger 8px after the colour button (menus.html#snr-plot-style-menu)"
    fillRow: "35px square swatch, padding-left 4px: a 24px {rounded.xs} checkerboard (6px cells of color-mix(in srgb, {colors.text-muted} 60%, {colors.surface-0}) and {colors.surface-0}) under the fill colour at its stored opacity"
    vwapRows: "VWAP, Upper Band #1, Lower Band #1, #2 and #3 pairs, then Bands Fill #1-#3; only bands switched on in Inputs"
    seriesDefaults: "VWAP #2962FF, band 1 #4CAF50, band 2 #808000, band 3 #089981, each fill its band colour at 5% opacity: plot data, not chrome"
  indicator-style-row-hover:
    colorButtonBackground: "{colors.surface-2}"
  indicator-style-row-focus:
    colorButtonOutline: "2px solid {colors.focus-ring}, 2px offset, drawn while the covering colour input has keyboard focus"
  indicator-style-row-disabled:
    opacity: 0.45
  menu-item:
    backgroundColor: "transparent"
    textColor: "{colors.text-strong}"
    typography: "{typography.body-dense}"
    rounded: "{rounded.md}"
    minHeight: 38px
    padding: 6px 8px
  menu-item-hover:
    backgroundColor: "{colors.surface-2}"
  menu-item-active:
    backgroundColor: "{colors.accent-soft}"
    check: "{colors.accent} box with {colors.accent-contrast} tick"
  menu-header-row:
    extends: menu-item
    minHeight: 32px
    padding: 0 8px
  menu-header-row-stacked:
    extends: menu-header-row
    minHeight: 52px
    gap: 2px
    descriptionColor: "{colors.text-muted}"
    descriptionTypography: "{typography.label-dense}"
  menu-header-row-hover:
    backgroundColor: "{colors.surface-2}"
  menu-header-row-focus:
    backgroundColor: "{colors.surface-2}"
    shadow: "inset 0 0 0 2px {colors.focus-ring}"
  menu-header-row-disabled:
    opacity: 0.45
  menu-header-status:
    textColor: "{colors.text-muted}"
    typography: "{typography.label-dense}"
  scanner-filter-deck:
    backgroundColor: "{colors.surface-1}"
    border: "1px solid {colors.border-subtle}"
    rounded: "{rounded.md}"
    commandHeight: 34px
    laneGap: 6px
  scanner-filter-chip:
    backgroundColor: "{colors.accent-soft}"
    hoverBackgroundColor: "{colors.accent-soft} on the hovered button, over the chip's own; the chip holds"
    textColor: "{colors.text-strong}"
    border: "1px solid color-mix(in srgb, {colors.accent} 40%, transparent)"
    divider: "1px solid color-mix(in srgb, {colors.accent} 40%, transparent)"
    rounded: "{rounded.sm}"
    height: 34px
  scanner-filter-panel:
    backgroundColor: "{colors.surface-1}"
    border: "1px solid {colors.border-strong}"
    rounded: "{rounded.md}"
    shadow: "{shadow-menu}"
    width: 340px
    maxHeight: 560px
    viewportGutter: "20px desktop / 12px compact"
  scanner-candlestick-patterns:
    inherits: scanner-filter-panel
    reference: "gallery/components/scanner-candlestick-patterns.html"
    anatomy: "Existing Back/title/Close header; interval/help/clear row; Search; alphabetical checklist; fixed Select all footer"
    options: "All 44 TradingView candlestick patterns; 10 intervals from 1 minute through 1 month; 1 day default"
    rowHeight: 32px
    checkboxSize: 16px
    glyphSize: 20px
    searchHeight: 36px
    listMaxHeight: 384px
    footerHeight: 40px
    rowGap: 8px
  scanner-candlestick-patterns-hover:
    fill: "{colors.surface-2}"
  scanner-candlestick-patterns-active:
    fill: "{colors.accent-soft}"
  scanner-candlestick-patterns-focus:
    outline: "2px {colors.focus-ring}"
  scanner-candlestick-patterns-disabled:
    opacity: 0.45
  scanner-sector-checklist:
    inherits: scanner-candlestick-patterns
    reference: "gallery/components/scanner-sector-checklist.html"
    anatomy: "Existing Back/title/Close header; Search; alphabetical checklist; fixed Select all footer. No interval/help/clear row and no glyph"
    options: "The 21 TradingView US sectors, in TradingView's alphabetical order"
    searchInset: "10px below the header, 10px from each panel side"
    chip: "Sector is <name> for one; Sector · <n> sectors for two or more, the names in the tooltip; never All"
    sameChecklist: "Country (the provider's home countries, alphabetical; chip counts countries) and Listing type (Depositary receipt, Dual-listed, US listing only; chip counts types)"
  scanner-strategies:
    inherits: scanner-filter-panel
    reference: "gallery/components/scanner-filter-builder.html#strategies"
    anatomy: "Strategies control in the first lane; panel with Close header, Search, one Strategies · Stocks section of option rows; the same section inside the Add filter catalog"
    options: "Community scripts that draw a triangle_up (buy) or triangle_down (sell) plotshape marker"
    trigger: "scanner-filter-control: surface-1, border-subtle hairline, 34px; hover and open surface-2; keyboard focus 2px focus-ring"
    rowCheck: "{colors.accent} check on a strategy already applied"
    status: "text-muted, body-dense, 8px 6px — loading, empty and unavailable"
  scanner-filter-value:
    backgroundColor: "{colors.surface-0}"
    border: "1px solid {colors.border-strong}"
    rounded: "{rounded.md}"
    minHeight: 34px
    padding: "0 {spacing.s3} 0 {spacing.s4}"
    unitColor: "{colors.text-muted}"
  scanner-filter-value-invalid:
    reference: "gallery/components/scanner-filter-builder.html#value-validation"
    border: "1px solid {colors.negative} on the field and its well"
    errorTextColor: "{colors.negative}"
    message: "<Value | From | To | From % | To %> must be a number."
    apply: disabled
    universePicker: "gallery/components/dialogs.html#universe-cap-validation; red holds over the focus tint; no Apply, so the screen is held: no request, empty list, Add all hidden, no empty state, scope line 'Market cap not applied. Nothing is screened until it is a number.'"
  scanner-filter-value-compact:
    appliesTo: "fields carrying the K/M/B/T hint, and the universe picker's market cap Value, From and To"
    rewrite: "plain number >= 1000 to its exact K/M/B/T form on blur and on Apply; 1000000000 reads 1B"
  scanner-filter-parameter-fixed:
    backgroundColor: "{colors.surface-0}"
    border: "1px solid transparent"
    rounded: "{rounded.md}"
    textColor: "{colors.text-strong}"
    typography: "{typography.body-dense}"
    height: 34px
  scanner-extreme-editor:
    width: 340px
    headerHeight: 48px
    headerButtonSize: 30px
    bodyPadding: 14px
    bodyGap: 14px
    title: "New high / New low"
  scanner-extreme-field:
    backgroundColor: "{colors.surface-1}"
    border: "1px solid {colors.border-strong}"
    rounded: "{rounded.sm}"
    padding: "{spacing.s3} 9px 5px"
    captionTypography: "{typography.micro-cap}"
    valueTypography: "{typography.body-dense}"
    numericFont: "{typography.price-mono.fontFamily}"
    controlHeight: 22px
  scanner-extreme-field-focus:
    border: "1px solid {colors.accent}"
    outline: "2px solid {colors.focus-ring}"
  scanner-extreme-field-invalid:
    border: "1px solid {colors.negative}"
    errorTextColor: "{colors.negative}"
  scanner-extreme-period:
    columns: "equal number / unit; unit only for All time"
    gap: "{spacing.s4}"
  scanner-extreme-range:
    columns: "equal From / To"
    gap: "{spacing.s4}"
    unit: "% inside each value well"
  scanner-extreme-apply:
    backgroundColor: "{colors.accent}"
    textColor: "{colors.accent-contrast}"
    border: "1px solid {colors.accent}"
    rounded: "{rounded.sm}"
    height: 32px
    padding: "0 14px"
  scanner-extreme-apply-hover:
    backgroundColor: "{colors.surface-2}"
    textColor: "{colors.text-strong}"
  scanner-extreme-apply-focus:
    outline: "2px solid {colors.focus-ring}"
  scanner-extreme-apply-disabled:
    opacity: 0.45
  scanner-price-range-editor:
    inherits: scanner-extreme-editor
    reference: "gallery/components/scanner-filter-builder.html#price-range"
    title: "Price range"
    order: "Period / Condition / Percentage (From / To for Between) / hint / Apply; no Direction"
    opening: "1 month, At most, empty percentage"
    reading: "(period high - period low) / period low x 100, from the stored daily highs and lows"
    chip: "Price range · 30 days · ≤10%, Price range · 3 months · 5–15%"
    column: "Custom view: one sortable Price range column per period, sublabel the period, percent format"
  scanner-trendline-editor:
    inherits: scanner-extreme-editor
    title: "Existing support/resistance distance title; Auto Trend Lines subtitle"
    order: "Side / Condition / Timeframe / condition value / explanation / Trend line settings / validation / Apply"
    settingsOrder: "Pivot strength / Lookback bars / Minimum touches / Lines per side / Minimum line length / Maximum line length / ATR tolerance, as the chart's own Inputs dialog renders them"
  scanner-trendline-settings:
    borderTop: "1px solid {colors.border-subtle}"
    paddingTop: "{spacing.s5}"
    summaryMinHeight: 30px
    summaryWeight: 500
    summaryHoverBackgroundColor: "{colors.surface-2}"
    summaryFocusOutline: "2px solid {colors.focus-ring}"
    columns: "two equal columns"
    gridGap: "{spacing.s4}"
    gridMargin: "{spacing.s4} 0 14px"
    inputHeight: 22px
    inputFont: "{typography.price-mono.fontFamily}"
    resetHeight: 32px
    resetRecipe: scanner-filter-option
  scanner-volume-zone-settings:
    inherits: scanner-trendline-settings
    summary: "S/R Vol settings"
    settingsOrder: "Pivot lookback bars / Max zones / Min strength / History bars per timeframe / Fib confirmation % / Merge distance %, as the chart's own Inputs dialog renders them"
    placement: "Inside the shared filter editor, after the condition's explanation and before Apply; the Min strength floor stays above in the parameters row"
  scanner-vwap-editor:
    inherits: scanner-extreme-editor
    reference: "gallery/components/scanner-vwap-editor.html"
    presets: "Price above VWAP, Price below VWAP, Price crosses up VWAP, Price crosses down VWAP, Price above Upper Band, Price below Lower Band, Price crosses up Upper Band, Price crosses down Lower Band"
    presetHeader: "back arrow (Back to filter list) / title over the settings line / close"
    presetRow: "scanner-filter-option, 49px: {typography.body-dense} title over a {typography.label-dense} {colors.text-muted} subtitle, 7px 8px padding at the editor's 1.43 leading, check centred on both lines; the row's minimum height is its content"
    presetList: "widened 6px past the body padding on each side, max-height 320px, scrolls inside itself"
    manualButton: "Manual setup is the footer's right-aligned button, not a list row: 14px sliders icon, gap 7px, {colors.surface-1} fill, 1px {colors.border-subtle} border, {colors.text-strong}, {typography.control.fontSize} at weight 400, 32px tall, 0 14px padding, {rounded.sm}"
    panel: "max-height 560px; the header stays fixed and the body scrolls under it"
    selectWeight: "{typography.body-dense}, weight 400"
    presetParameters: "Timeframe only; each preset chooses its plot"
    presetTitle: "filter name over a label-dense line stating the anchor and band width the presets carry"
    order: "Plot + Timeframe (parameters row) / Condition / Target / Value in USD (Value target only) / plot explanation / VWAP settings / validation / Apply"
    plots: "VWAP | Upper Band | Lower Band"
    chip: "[VWAP] [anchor] [band and width] [timeframe] [condition] [target], for example VWAP Year upper ×2 1D below price; Percentage mode reads upper +1.5%; a percentage range reads by 0%–2%, the range format every average's chip uses"
  scanner-vwap-settings:
    inherits: scanner-trendline-settings
    summary: "VWAP settings"
    settingsOrder: "Anchor Period / Source / Bands Calculation Mode / Bands Multiplier, the chart dialog's order"
    anchorOptions: "Session, Week, Month, Quarter, Year, Decade, Century, Earnings (stocks only); Dividends and Splits disabled under the optgroup label No dividend or split history"
    source: "stated, not offered: (H + L + C)/3 in a borderless {colors.surface-0} field, full ink"
    multiplier: "number, min 0, step 0.5, 22px mono"
    captionWrap: "a wrapped caption keeps its row's controls on one baseline (fields align their control to the bottom)"
    placement: "collapsed; after the plot explanation and before Apply"
  scanner-vwap-settings-disabled:
    opacity: 0.45
    appliesTo: "Bands Calculation Mode and Bands Multiplier while Plot is VWAP; values kept; the visible note is referenced by aria-describedby"
  scanner-bollinger-editor:
    inherits: scanner-extreme-editor
    reference: "gallery/components/scanner-bollinger-editor.html"
    header: "back arrow / title over a second line of quiet parameters / close; 9px 8px 5px padding, items aligned to the top, title 5px down so the buttons centre on it (63px tall)"
    headerParameters: "Length and Timeframe: the selected option as {typography.body-dense} {colors.text-muted} text with a 13px caret 2px after it, 22px tall, 4px 0 3px padding, {rounded.sm}, {spacing.s3} apart; a transparent native select covers each word; hover {colors.surface-2} + {colors.text-strong}; keyboard focus 2px {colors.focus-ring}"
    presets: "Upper below Price, Upper below Price by 0% to 5%, Upper crosses down Price (Overbought re-entry), Basis below Price, Basis above Price, Lower crosses up Price (Oversold re-entry), Lower above Price by 0% to 5%, Lower above Price, Upper above Lower by 100% or more, Upper above Lower by 0% to 20%"
    presetParameters: "none in the body; each preset names its plot"
    manualOrder: "Plot / Condition / Target (+ length, timeframe, line on one row) / Value or From % + To % / hint / Apply"
    manualField: "34px box, 0 9px padding, {spacing.s5} apart, caption visually hidden but kept as the accessible name; a single Value row is its own well"
    captionedFields: "From % / To % and Between's From / To keep their micro-cap captions"
    opening: "a new condition: Basis / Above or equal / Value / empty Enter value well; a saved chip reopens on its own plot"
  scanner-vwap-settings-invalid:
    border: "1px solid {colors.negative}"
    message: "Bands Multiplier: enter 0 or more."
    apply: disabled
  modal:
    backgroundColor: "color-mix(in srgb, {colors.surface-1} 97%, #000000)"
    border: "1px solid {colors.border-strong}"
    rounded: "{rounded.md}"
    shadow: "{shadow-modal}"
  text-input:
    backgroundColor: "{colors.surface-0}"
    textColor: "{colors.text-strong}"
    border: "1px solid {colors.border-strong}"
    typography: "{typography.input}"
    rounded: "{rounded.md}"
    minHeight: 32px
    padding: 0 9px
  text-input-focused:
    border: "1px solid {colors.accent}"
    shadow: "0 0 0 3px {colors.accent-soft}"
  number-input:
    reference: "gallery/components/inputs.html#number-input"
    component: "app/procharts/components/ui/number-input.tsx, the one field for every number setting"
    skin: "the context's well (indicator-settings-inputs-row control, drawing settings, chart alert); no skin of its own"
    spinner: "none; globals.css hides the native arrows of every input[type=number]; ArrowUp/ArrowDown still step"
    editing: "keeps the typed text while focused; a cleared field stays empty and applies nothing"
    endOfEdit: "blur or Enter (Enter does not blur); a rejected number applies clamped to min/max when accepted, otherwise the applied value shows again"
    emptyValue: "per field: chart alert values apply NaN (no value yet); trend-line Minimum/Maximum line length apply 0 (Auto / any)"
  status-dot:
    size: 8px
    rounded: "{rounded.circle}"
    halo: "0 0 0 3px color-mix(in srgb, currentColor 16%, transparent)"
  chip:
    backgroundColor: "{colors.surface-2}"
    textColor: "{colors.text-muted}"
    typography: "{typography.label-dense}"
    rounded: "{rounded.pill}"
    padding: 2px 8px
  chip-selected:
    backgroundColor: "{colors.accent-soft}"
    textColor: "{colors.text-strong}"
    border: "1px solid color-mix(in srgb, {colors.accent} 40%, transparent)"
  legend-row:
    backgroundColor: "color-mix(in srgb, {colors.surface-1} 72%, transparent)"
    textColor: "{colors.text-strong}"
    typography: "{typography.label-dense}"
    rounded: "{rounded.sm}"
    padding: 3px 6px
  legend-row-touch:
    minHeight: 32px
    padding: 2px 4px 2px 7px
    gap: 6px
    maxWidth: "pane width minus the price scale"
    contentOverflow: ellipsis
    actionSize: 28px
    actionPlacement: trailing
    actions: "⋯ only; hide / settings / remove move into its panel"
  legend-row-touch-open:
    backgroundColor: "{colors.accent-soft}"
    textColor: "{colors.text-strong}"
  chart-navigation-controls:
    buttons: "Zoom out, Zoom in | Scroll to the left, Scroll to the right | Reset chart view"
    backgroundColor: "color-mix(in srgb, {colors.surface-1} 94%, {colors.surface-0})"
    border: "1px solid color-mix(in srgb, {colors.border-subtle} 88%, transparent)"
    rounded: 5px
    shadow: "0 4px 14px color-mix(in srgb, #000000 22%, transparent)"
    padding: 3px
    gap: "3px between groups and dividers, 2px inside a group"
    size: "160 x 34"
    position: "absolute, centred (left 50%), bottom 32px above the time scale's top edge (38px or, compact, 31px of time scale), so it clears the time scale and the earnings markers"
    bottomOffset: "plus 42px per collapsed pane row below the time-scale owner"
    zIndex: 18
    buttonSize: 26px
    buttonRounded: 3px
    buttonBackgroundColor: transparent
    buttonTextColor: "{colors.text-muted}"
    buttonHover: "color-mix(in srgb, {colors.surface-2} 84%, {colors.accent}) fill, {colors.text-strong} ink"
    buttonFocus: "2px solid {colors.accent} outline, 1px offset"
    buttonDisabled: "opacity 0.42, no hover fill; all five are disabled while the pane has no candles"
    icons: "lucide minus 15px, plus 15px, chevron-left 16px, chevron-right 16px, rotate-ccw 15px; stroke 2"
    divider: "1px x 16px, color-mix(in srgb, {colors.border-subtle} 78%, transparent), margin 0 1px"
    rest: "opacity 0, transform translate(-50%, 4px), pointer-events none"
    transition: "opacity and transform {motion.fast}"
  chart-navigation-controls-revealed:
    opacity: 1
    transform: "translate(-50%, 0)"
    pointerEvents: auto
    hook: "data-nav-controls='visible' on the pane stack, written by the pane for mouse proximity and touch"
    mouse: "pointerType mouse inside the 72px band at the bottom of the price pane (chart-navigation-controls-trigger, pointer-events none, hit-tested from pointer events), or :hover on the bar itself"
    focus: "after mouse input, :focus-within inside the bar; after touch input only :focus-visible"
  chart-navigation-controls-touch:
    appliesTo: "every pointer whose pointerType is not mouse (touch, pen)"
    rest: hidden
    reveal: "any touch that goes down on the pane stack, except on another control there (the price-scale menu button, a legend action): iOS Safari drops the click of a tap that makes content appear"
    hideDelay: "3000ms after the last finger lifts"
    barTouch: "a touch on the bar restarts the 3000ms timer"
    revealingTouch: "inert: the click of the touch that revealed the bar (within 600ms of it going down) is dropped; a touch that goes down on the visible bar presses it, whatever showed it"
    keyboardClick: "never blocked (event.detail 0)"
    stickyStates: "ignored: iOS's sticky :hover and Android Chrome's :focus-within on a tapped button never hold the bar open"
    inputHook: "data-nav-input='touch' or 'mouse' on the pane stack, from the last pointer, not (hover: none): a touch laptop gets the touch rules and an iPad driven by a trackpad keeps the mouse rules"
    compatibilityMouseEvents: "ignored: the desktop band filters on pointerType mouse, so the mousemove/mouseleave after a tap cannot hide the bar the touch revealed"
    paneControls: "after a touch, a row's chart-pane-controls (move, maximize, delete) follow the same timer: the tapped row keeps :hover, which would otherwise hold them until the next tap elsewhere"
  chart-touch-reset-gesture:
    gesture: "two-finger double tap on any chart canvas of the pane (price pane or indicator panes)"
    action: "what Reset chart view does: setActivePaneIndex(paneIndex), then resetView(paneIndex); nothing while the pane has no candles"
    tap: "exactly two fingers, both down, then both lifted"
    maxTravel: "24px per finger"
    maxTapDuration: "333ms from the first finger down to the last lift"
    maxInterval: "300ms from the first tap's last lift to the second tap's first touch"
    ignored: "three fingers, a single tap, a slow second tap, a moved finger, touchcancel"
  price-scale-gear:
    layer: "z-index 30, as the session switch beside it: over the pane's own chrome (active-cell border 20, pane controls 28), under the floating drawing toolbar (38), the widget bar (40) and the phone drawer, overlays and modal backdrops (60)"
    menuLayer: "its menu is portalled into the terminal at z-index 73 and the Labels and Lines flyouts at 74, so the button needs no higher layer to show them"
  session-switch:
    labels: "RTH (regular trading hours) / ETH (extended trading hours)"
    accessibleName: "starts with the visible label (WCAG 2.5.3 Label in Name): `RTH: Regular trading hours, pane N` / `ETH: Extended trading hours, pane N`"
    backgroundColor: "color-mix(in srgb, {colors.surface-1} 18%, transparent)"
    textColor: "color-mix(in srgb, {colors.text-muted} 84%, {colors.text-strong})"
    typography: "{typography.control}"
    rounded: "{rounded.sm}"
    border: "1px solid transparent"
    height: 28px
    minWidth: "44px, one box for RTH (43.3px of label and padding) and ETH (42.8px)"
    padding: 0 8px
    position: "in the pane's time-scale strip, right edge 6px left of the price-scale column (left of the price-scale corner's gear), bottom 4px of the strip, as the gear; the strip's tick labels stop short of it"
    visibility: "rendered only while the pane can show extended hours: a US stock on an intraday timeframe"
    shortcut: "Alt+Shift+E toggles the active pane"
    layer: "z-index 30: over the pane's own chrome (active-cell border 20, pane controls 28), under the floating drawing toolbar (38), the widget bar (40) and the phone drawer, overlays and modal backdrops (60)"
  session-switch-hover:
    backgroundColor: "{colors.surface-2}"
    textColor: "{colors.text-strong}"
  session-switch-active:
    backgroundColor: "{colors.accent-soft}"
    textColor: "{colors.text-strong}"
    border: "1px solid color-mix(in srgb, {colors.accent} 40%, transparent)"
    note: "while its menu is open"
  session-switch-focused:
    outline: "2px solid {colors.focus-ring}, 1px offset"
  session-menu:
    extends: menu
    eyebrow: "Session ({menu-eyebrow})"
    rows: "Regular, Extended ({menu-item} with the check column; the current one {menu-item-active})"
    rowFocused: "2px solid {colors.focus-ring} outline, inset (-2px offset), over the row's own fill, so focus shows on the checked row too"
    placement: "opens upward, right edge on the switch's right edge; below the switch when it does not fit above and there is more room below (a short top-row pane); kept 8px inside the viewport and below the top bar, as the price-scale menu is; re-placed every frame while open, so it stays on the switch when the price scale's width moves it"
    keyboard: "arrows, Home and End move between the rows; Escape (the dismiss stack) closes it; Tab and Shift+Tab close it and go on from the switch; other keys stay in it; focus moving to another control closes it"
  chart-session-band:
    preColor: "{colors.chart-session-pre}"
    postColor: "{colors.chart-session-post}"
    extent: "one fill per run of consecutive same-session bars, first bar's left cell edge to last bar's right edge; the plot's full height, volume strip included"
    layer: "over the pane background, under the grid and the series; price pane and every indicator pane, never the scales"
    session: "by the bar's open in New York: pre 04:00-09:30, regular to the close, post to the close + 4h; close 16:00, or 13:00 on July 3 and December 24 when they fall Monday-Thursday and the day after Thanksgiving"
  session-glyph:
    size: 12px
    dotSize: 8px
    strokeWidth: 1.2px
  session-glyph-open:
    textColor: "{colors.positive}"
    halo: "0 0 0 3px color-mix(in srgb, {colors.positive} 16%, transparent)"
  session-glyph-pre:
    textColor: "{colors.warn}"
    glyph: sunrise
  session-glyph-post:
    textColor: "{colors.warn}"
    glyph: moon
  session-glyph-closed:
    textColor: "{colors.text-muted}"
    halo: none
  session-stale:
    label: STALE
    typography: "{typography.micro-cap}"
    textColor: "{colors.warn}"
    fill: none
    border: none
    padding: 0
    placement: "legend line, after the title, before the OHLC fields"
    condition: "the feed has reported it is not vouching for this series (relay status
      degraded, transport offline, or an unverified lake tail) for at least one delivery
      grace, AND the newest bar's interval closed more than one grace ago, AND that close
      is no older than seven days (or two intervals)"
    grace: "3 x the /api/stocks/stream poll (30s)"
  session-quote:
    labelTypography: "{typography.micro-cap}"
    labelColor: "{colors.warn}"
    priceTypography: "{typography.price-mono}"
    priceColor: "{colors.text-strong}"
    changeColor: "{colors.positive} / {colors.negative}"
    gap: 4px
  session-quote-details:
    label: none
    priceTypography: "{typography.body-lg}, tabular-nums, nowrap"
    priceColor: "{colors.positive} / {colors.negative}"
    changeTypography: "{typography.body-strong}, tabular-nums, nowrap"
    changeColor: "{colors.positive} / {colors.negative}"
    gap: 6px
    marginTop: 6px
  watchlist-extended-column:
    column: "Ext%"
    menuLabel: Ext. hours change %
    defaultOn: false
    order: after changePercent, before volume
    width: 60px
    typography: "{typography.input}, tabular-nums (the watchlist row's own type)"
    textColor: "{colors.positive} / {colors.negative}"
    emptyColor: "{colors.text-muted}"
  symbol-details-name:
    typography: "{typography.input}, weight 500"
    textColor: "{colors.text-strong}"
    wrap: allowed
  symbol-details-quote:
    priceTypography: "{typography.heading-md} at {typography.control} weight, tabular-nums"
    priceWhiteSpace: nowrap
    changeTypography: "{typography.body-strong} at {typography.body-dense-strong} weight, tabular-nums"
    changeWhiteSpace: nowrap
    rowGap: 6px
    marginTop: 10px
    wrapsBetween: "roles only — never inside a value"
  symbol-details-band:
    typography: "{typography.label-dense} size at {typography.micro-cap} weight + tracking, uppercase"
    textColor: "{colors.text-muted}, via the bar's own --wb-section alias"
    borderTop: "1px {colors.border-subtle}"
    marginTop: 16px
    paddingTop: 12px
    appliesTo: "every band, including the first"
    sameAs: "the watchlist's own .wb-section-label, one widget above"
  symbol-details-stat-row:
    minHeight: 26px
    typography: "{typography.input}"
    gap: 6px
    justify: space-between
    labelColor: "{colors.text-muted}"
    labelOverflow: "min-width 0 + ellipsis + nowrap — the row's only shrinkable item"
    valueColor: "{colors.text-strong}"
    valueTypography: "{typography.input} at {typography.body-dense-strong} weight, tabular-nums"
    valueWhiteSpace: nowrap
    sameAs: "the data window's own .wb-dw-row"
  symbol-details-classification:
    typography: "{typography.input}"
    textColor: "{colors.text-muted}"
    marginTop: 4px
    separator: " · "
    fallback: "per-asset-class constant (Stocks · Equity, Crypto · Spot, Futures · Contract)"
  symbol-details-performance:
    title: "Performance (stocks, closed-end funds, unit trusts) / Returns (TradingView ETFs); DOM text exact, the band uppercases it"
    periods: "performance: 1W 1M 3M 6M YTD 1Y; returns: 1M 3M YTD 1Y 3Y 5Y"
    head: "{components.symbol-details-band}, as a baseline-aligned flex row: title left, toggle right, 8px gap"
    placement: "last section of the details body; not rendered when the details carry no performance"
    container: "inline-size (the block root), so the column count follows the width the tiles get"
    grid: "3 x minmax(0, 1fr), 8px column and row gap; 2 columns when the block is under 248px"
    marginTop: 8px
    overflowGuard: "value ellipsis; unreachable below 100,000% on a grid of 162px or more"
  symbol-details-performance-tile:
    height: 40px
    rounded: "{rounded.xs}"
    paddingTop: 4px
    layout: "flex column-reverse, centred on both axes (label is the <dt>, first in the DOM; value drawn on top)"
    valueTypography: "{typography.body-dense-strong} size + weight, 18px line, tabular-nums, nowrap"
    valueTop: "tile top + 4"
    labelTypography: "{typography.label-dense} size at {typography.body-dense} weight, 16px line, uppercase, {typography.micro-cap} tracking, 2px bottom padding"
    labelTop: "tile top + 22"
    labelColor: "{colors.text-strong}"
    upColor: "{colors.positive}"
    downColor: "{colors.negative}"
    noneColor: "{colors.text-muted}"
    fill: "color-mix(in srgb, <tint colour> <level>, transparent); tint colour = the tile's own ink family, none = {colors.text-muted}"
    tintLevels: "low / medium / high = 8 / 16 / 24% dark, 10 / 20 / 30% light"
    thresholds: "raw value: >= 10 high, >= 5 medium, >= 0 low; <= -10 high, <= -5 medium, else low; null none"
    none: "U+2212 in none ink, none tint at low; screen readers get 'no data'"
    zero: "U+2212 in none ink on the up tint at low (TradingView quirk, kept); screen readers get '0.00%'"
  symbol-details-performance-tile-pending:
    skeleton: "{components.skeleton} block, 40px, {rounded.xs}, one per tile slot"
    title: "{components.skeleton} text pill, 11px x 84px, inline in the title so the band keeps its line box"
    toggle: none
  symbol-details-performance-toggle:
    role: "radiogroup (aria-label 'Return basis') of two radio buttons, roving tabindex"
    options: "Price (default) | Total"
    typography: "{typography.label-dense}, sentence case, 0 tracking, the band's line box"
    gap: 16px
    textColor: "{colors.text-muted}"
    underline: "1px transparent, hung on a -1px bottom margin"
    cursor: pointer
    visibility: "not rendered when the symbol has no total values; never drawn disabled"
    reset: "back to Price on every symbol change"
  symbol-details-performance-toggle-hover:
    underline: "1px color-mix(in srgb, currentColor 45%, transparent)"
  symbol-details-performance-toggle-selected:
    textColor: "{colors.text-strong}"
    underline: "1px {colors.accent}"
    cursor: default
  symbol-details-performance-toggle-focus:
    outline: "2px solid {colors.focus-ring}, 2px offset"
  axis-badge:
    height: 22px
    width: "full price-scale width, flush to the outer edge"
    rounded: none
    paddingInline: 8px
    valueTypography: "14px/400 desktop, 13px/400 compact"
    textAlign: "outer edge (right on a right scale, left on a left scale)"
    verticalAlign: "optically centred — canvas textBaseline: middle"
  axis-badge-last-price:
    backgroundColor: "{colors.chart-bull} / {colors.chart-bear}"
    textColor: "{colors.chart-badge-ink}"
    priority: 100
  axis-badge-last-price-countdown:
    height: 36px
    valueRowHeight: 22px
    subtextTypography: "11px/400"
    subtextOpacity: 0.84
    anchor: "value row centred on the price line (not the block)"
  axis-badge-neutral:
    backgroundColor: "{colors.chart-axis-bg}"
    textColor: "{colors.text-strong}"
    usedBy: "crosshair price, crosshair time, symbol name, previous close"
  axis-badge-drawing:
    backgroundColor: "the drawing's own colour"
    textColor: "{colors.chart-badge-ink}"
    opacity: 1
  axis-badge-drawing-rest:
    opacity: 0.86
  drawing-stats-card:
    backgroundColor: "{colors.chart-drawing-stats-bg}"
    textColor: "{colors.chart-drawing-stats-ink}"
    iconColor: "{colors.chart-drawing-stats-ink}"
    typography: "12px/400, the chart's canvas face"
    padding: 12px
    rowHeight: 18px
    rowGap: 8px
    iconSize: 18px
    iconGap: 12px
    rounded: "{rounded.xs}"
    border: none
    width: "widest row + 54px, rounded up to an even number"
    placement: "Center: segment midpoint + 12px right; above when the line falls to the right, below otherwise"
  regression-pearson-label:
    textColor: "the drawing's own colour"
    typography: "12px/400"
    anchor: "centred on the start bar, baseline 21px below the lower band's start"
  drawing-toolbar-color-button:
    size: 30px
    rounded: "{rounded.sm}"
    textColor: "{colors.text-muted}"
    icon: "lucide Pencil, 20px box (17px of ink), stroke 1.85"
    gap: 3px
    barWidth: 22px
    barHeight: 3px
    barRounded: 2px
    barColor: "the drawing's own colour"
    usedBy: "the floating drawing toolbar's line-colour button; the plain Text tool keeps the 16px round swatch"
  drawing-toolbar-color-button-hover:
    backgroundColor: "{colors.surface-2}"
    textColor: "{colors.text-strong}"
  drawing-toolbar-color-button-active:
    backgroundColor: "{colors.surface-2}"
    textColor: "{colors.text-strong}"
  earnings-marker:
    size: "24px box (a 28-unit icon at 24/28), centred on the bar, bottom 2px above the plot's bottom edge"
    shape: "house up = EPS met or beat; house down = missed; rounded square = no estimate, or the next report"
    beatColor: "{colors.chart-bull}"
    missColor: "{colors.chart-bear}"
    neutralColor: "{colors-financials.fin-ink-muted}"
    upcomingColor: "{colors.chart-earnings-upcoming}"
    fill: "{colors.chart-canvas-bottom}"
    halo: "1px of {colors.chart-canvas-bottom} outside the shape"
    ring: "1.5 units inside the silhouette"
    glyph: "an E, 6.5 × 11 units, 1.7-unit strokes"
    projectedDate: "two waves cut into the square's left side"
  earnings-marker-selected:
    fill: "the marker colour"
    glyph: "{colors.chart-canvas-bottom}"
  earnings-card:
    width: 300px
    backgroundColor: "{colors-financials.fin-menu-bg}"
    textColor: "{colors-financials.fin-ink}"
    rounded: "{rounded-financials.fin-radius-popup}"
    shadow: "{colors-financials.fin-popup-shadow}"
    padding: "16px 16px 16px 20px"
    stripe: "4px down the left edge, the marker colour"
    typography: "{typography-financials.fin-font}: title 600 18/24, rows 14/21 (date, period) and 14/22, group titles 11/16 uppercase 0.4px"
    columns: "132px label, 132px value"
    surprise: "700, {colors-financials.fin-up} or {colors-financials.fin-down}"
    placement: "centred over its marker, bottom 11px above it, kept inside the plot"
  earnings-card-session-chip:
    size: 18px
    rounded: 9px
    beforeOpen: "{colors-financials.fin-session-chip-before-open-ink} on {colors-financials.fin-session-chip-before-open-bg}"
    afterClose: "{colors-financials.fin-session-chip-after-close-ink} on {colors-financials.fin-session-chip-after-close-bg}"
  earnings-card-link:
    height: 28px
    border: "1px {colors-financials.fin-rule-strong}"
    rounded: "{rounded.md}"
    padding: "0 11px"
    typography: "14px/18px"
  earnings-card-link-hover:
    backgroundColor: "{colors-financials.fin-fill}"
  axis-tick:
    textColor: "{colors.chart-axis-ink}"
    typography: "14px/400 desktop, 13px/400 compact"
    paddingInline: 8px
    omittedWhen: "its y falls inside a painted badge band"
  price-line:
    strokeWidth: "1px (default) · 2 · 3 · 4"
    strokeColor: "{colors.chart-bull} / {colors.chart-bear} by the last bar's direction, or a user colour"
    dash: "[w × 1.5, w × 3] — the gap scales with the stroke"
    pixelSnap: "odd widths at round(y) + 0.5, even widths at round(y)"
  settings-row:
    minHeight: 34px
    gap: 9px
    typography: "{typography.body-dense}"
    labelColor: "{colors.text-strong}"
  settings-row-disabled:
    opacity: 0.45
  settings-select:
    backgroundColor: "{colors.surface-0}"
    border: "1px solid {colors.border-strong}"
    rounded: "{rounded.md}"
    minHeight: 32px
    paddingInline: 9px
    typography: "{typography.input}"
  settings-select-focus:
    borderColor: "{colors.accent}"
    boxShadow: "0 0 0 3px {colors.accent-soft}"
  settings-swatch:
    size: 24px
    rounded: "{rounded.xs}"
    border: "1px solid {colors.surface-1}"
    boxShadow: "0 0 0 1px {colors.border-strong}"
  price-flash:
    anatomy: "Unchanged digits, then the changed digits (the tail)"
    hold: 500ms
    reference: "gallery/components/price-flash.html"
  price-flash-up:
    textColor: "{colors.positive}"
  price-flash-down:
    textColor: "{colors.negative}"
  panel:
    backgroundColor: "{colors.surface-1}"
    border: "1px solid {colors.border-subtle}"
    headerTypography: "{typography.body-strong}"
    rowTypography: "{typography.body-dense}"
  watchlist-menu:
    backgroundColor: "{colors-widgetbar.wb-bg}"
    textColor: "{colors-widgetbar.wb-text}"
    typography: "{typography.input} size, 400 weight, 18px leading"
    rounded: "{rounded.sm}"
    shadow: "{colors-widgetbar.wb-menu-shadow}"
    border: none
    padding: 6px
    width: "fit to content, 210px minimum, 320px maximum"
    anatomy: "Share list (switch) · Add alert on the list… · Make a copy… · Rename · Add section · Clear list · divider · Create new list… · Upload list… · divider · RECENTLY USED + 1-5 rows · divider · Open list… (⇧ W); the block and its leading divider are omitted without recents"
    height: "523px with five recents (6 + 6×32 + 13 + 2×32 + 13 + 184 + 13 + 32 + 6), 326px without"
    position: "2px below the trigger, left edge on the trigger's left edge; slides up to the viewport bottom, then pins to top 0 and scrolls"
    reference: "gallery/components/watchlist-menu.html"
    scope: "Right widget bar and the phone widget drawer, Watchlist header dropdown"
  watchlist-menu-row:
    textColor: "{colors-widgetbar.wb-text}"
    typography: "{typography.input} size, 400 weight, 18px leading"
    rounded: "{rounded.sm}"
    height: 32px
    padding: "0 8px 0 4px; label 4px further in, so 8px from the row edge, or 36px after a 28px icon"
    iconSize: 28px
    hotkeyTypography: "{typography.control} size, {colors-widgetbar.wb-muted}"
    switchSize: "38px × 20px, 14px thumb (the sync switch)"
  watchlist-menu-row-hover:
    backgroundColor: "{colors-widgetbar.wb-hover}"
  watchlist-menu-row-focused:
    boxShadow: "inset 0 0 0 2px {colors.focus-ring}"
  watchlist-menu-row-current:
    backgroundColor: "{colors-widgetbar.wb-menu-current-bg}"
    textColor: "{colors-widgetbar.wb-menu-current-text}"
    hover: "no change"
    focused: "inset 0 0 0 2px {colors.focus-ring}, then inset 0 0 0 4px {colors-widgetbar.wb-bg}"
  watchlist-menu-recent-label:
    textColor: "{colors-widgetbar.wb-muted}"
    typography: "{typography.label-dense} size, 400 weight, 16px leading, 0.4px tracking, uppercase"
    height: 24px
    padding: "4px 8px"
    note: "not a row: no hit target, no state"
  watchlist-menu-divider:
    backgroundColor: "{colors-widgetbar.wb-divider}"
    height: "1px line inside a 13px block (6px above, 6px below), full row width"
  divider:
    backgroundColor: "{colors.border-subtle}"
    size: "1px (24px tall inside 38px bars)"
  command-bar:
    backgroundColor: "color-mix(in srgb, {colors.surface-1} 96%, {colors.surface-0})"
    borderBottom: "1px solid {colors.border-subtle}"
    minHeight: 48px
    padding: "0 {spacing.s7}"
    gap: "{spacing.s4}"
    titleTypography: "{typography.heading-sm}"
    markSize: 24px
    markRounded: "{rounded.md}"
  rail:
    backgroundColor: "color-mix(in srgb, {colors.surface-0} 68%, {colors.surface-1})"
    borderBottom: "1px solid {colors.border-subtle}"
    minHeight: 41px
    padding: "{spacing.s3} {spacing.s7}"
    clusterGap: "{spacing.s4}"
    labelTypography: "{typography.eyebrow-cap}"
  rail-field:
    backgroundColor: "{colors.surface-1}"
    border: "1px solid {colors.border-subtle}"
    textColor: "{colors.text-strong}"
    typography: "{typography.label-dense}"
    fontFamily: mono
    rounded: "{rounded.sm}"
    minHeight: 28px
    padding: "0 {spacing.s3}"
  rail-field-focused:
    border: "1px solid {colors.accent}"
    shadow: "{glow-accent}"
  progress-rail:
    backgroundColor: "color-mix(in srgb, {colors.accent} 15%, transparent)"
    fill: "{colors.accent}"
    height: 2px
    offset: "bottom: -1px (overlays the rail hairline)"
  segmented:
    backgroundColor: transparent
    border: "1px solid {colors.border-subtle}"
    textColor: "{colors.text-muted}"
    typography: "{typography.label-dense}"
    rounded: "{rounded.sm}"
    minHeight: 28px
    padding: "0 {spacing.s4}"
  segmented-hover:
    backgroundColor: "{colors.surface-2}"
    textColor: "{colors.text-strong}"
  segmented-selected:
    backgroundColor: "{colors.accent-soft}"
    textColor: "{colors.text-strong}"
    border: "inset 0 0 0 1px color-mix(in srgb, {colors.accent} 40%, transparent)"
  tab:
    backgroundColor: transparent
    textColor: "{colors.text-muted}"
    typography: "{typography.label-dense}"
    borderBottom: "2px solid transparent"
    minWidth: 70px
    padding: "0 {spacing.s5}"
  tab-selected:
    textColor: "{colors.text-strong}"
    borderBottom: "2px solid {colors.accent}"
  data-table:
    backgroundColor: "{colors.surface-1}"
    textColor: "{colors.text-strong}"
    typography: "{typography.mono-cell}"
    numerals: tabular-nums
    padding: "{spacing.s4} {spacing.s5}"
    rowBorder: "1px solid {colors.border-subtle}"
  data-table-header:
    backgroundColor: "color-mix(in srgb, {colors.surface-2} 60%, {colors.surface-1})"
    textColor: "{colors.text-muted}"
    typography: "{typography.body-dense-strong}"
    fontWeight: 700
    textTransform: none
    borderBottom: "1px solid {colors.border-strong}"
    position: sticky
  data-table-header-sortable:
    hitTarget: whole header cell (button fills it; header padding moves to the button)
    padding: "{spacing.s4} {spacing.s5}"
    backgroundColor: transparent
    textColor: "{colors.text-muted}"
    caret: 7x4px CSS triangle, currentColor, {spacing.s3} after the label
    caretLayout: "visibility (always reserved — sorting must not reflow the column)"
    caretRest: hidden
  data-table-header-sortable-hover:
    backgroundColor: "{colors.surface-2}"
    textColor: "{colors.text-strong}"
    caretOpacity: 0.45
  data-table-header-sortable-active:
    backgroundColor: "{colors.accent-soft}"
    textColor: "{colors.text-strong}"
    borderBottom: "inset 1px color-mix(in srgb, {colors.accent} 40%, transparent)"
    caretColor: "{colors.accent}"
    caretDirection: "down = descending, up = ascending"
  data-table-header-sortable-focus:
    shadow: "inset 0 0 0 2px {colors.focus-ring}"
  data-table-resizer:
    hitTarget: 7px zone straddling the boundary, full header height
    cursor: col-resize
    line: "1px {colors.border-subtle}, header height"
    lineRest: hidden — no boundary is drawn until the header is hovered
    lineReveal: "hover anywhere on the header row reveals every boundary at once"
    lineActive: "2px {colors.accent}"
    guide: "2px color-mix(in srgb, {colors.accent} 12%, transparent), header top → body bottom"
    model: "numeric dividers resize their left column and pay the last column; the Symbol divider pays the first visible numeric column and stops at its widest rendered value"
    lastColumn: no resizer
  data-table-detached-header:
    scrollbar: hidden (scrollbar-width none + ::-webkit-scrollbar display none)
    reason: "a scrollbar that takes layout width narrows the rows but not the header"
    edgeGutter: "16px both sides — first cell content and last cell digits"
    lastColumnInset: "8px table edge + 8px cell padding"
  data-table-sticky-col:
    backgroundColor: "{colors.surface-1}"
    shadow: "1px 0 0 {colors.border-subtle}"
    position: sticky
    align: left
  scanner-results-symbol-col:
    inherits: data-table-sticky-col
    position: "sticky, left 0"
    width: 330px
    phoneWidth: "194px at max-width 720px (TradingView's screener frozen column, measured 194px at 390px and 402px)"
    padding: "0 12px; content 306px, 170px at phone width"
    headerWidth: "the Symbol header cell is exactly as wide as the body symbol cells, in every engine"
    rowHeight: "41px, 43px at max-width 720px"
    cellDisplay: table-cell
    layout: "an inner flex wrapper holds badge, ticker chip and name; the cell itself is never display flex"
    reason: "a display flex td is not a table cell: the table's min-width surplus flows into column 0, the sticky header grows to ~393px and covers the titles that scroll under it, and in WebKit the body cell's sticky containing block becomes an anonymous wrapper cell, so it scrolls away after ~63px"
    contentRow: "24px circle badge, 9px gap, ticker chip, 10px gap, company name; one line"
    chip: "unchanged: {colors.surface-2} fill, 5px radius, 4px 9px padding, 11px, 0.04em tracking; keeps its width while the name gives way"
    nameOverflow: "ellipsis; the name takes whatever width is left and can shrink to nothing (210px cap on desktop)"
    longTicker: "a ticker wider than the room beside the badge ellipsizes inside the chip; the column never widens"
  scanner-results-pinned-header:
    inherits: data-table-detached-header
    position: "sticky, top = the topbar height (64px, 48px at max-width 720px), for the whole results panel"
    zIndex: "20: over the frozen Symbol cells (2-5), under the topbar (30) and the scanner's dialogs and menus (40+)"
    structure: "a header-only table above the rows' viewport; the rows' table keeps a zero-height copy of the title row (aria-hidden, inert)"
    columnWidths: "each sizer cell's rendered width is written onto the header table's col (table-layout fixed), before paint, whenever one changes"
    sidewaysScroll: "both containers scroll sideways and follow the one the reader last touched, wheeled or focused"
    scrollbar: "hidden on the header; the rows' viewport keeps its own"
    reason: "the page scrolls the document and the rows' viewport scrolls only sideways, so a sticky header row inside that viewport left with the first rows"
  data-table-row-hover:
    backgroundColor: "{colors.surface-2}"
  data-table-lead:
    fontWeight: "{typography.body-dense-strong}"
    textColor: "{colors.positive-dense} / {colors.negative-dense}"
  metric-tile:
    borderRight: "1px solid {colors.border-subtle}"
    padding: "{spacing.s5} {spacing.s6}"
    labelTypography: "{typography.cell-label}"
    labelTextTransform: none
    valueTypography: "{typography.body-strong}"
    valueFontFamily: mono
    detailTypography: "{typography.label-dense}"
    detailOpacity: 0.78
  metric-tile-primary:
    valueTypography: "{typography.heading-sm}"
  metric-band:
    backgroundColor: "color-mix(in srgb, {colors.surface-2} 40%, transparent)"
    textColor: "{colors.text-muted}"
    typography: "{typography.eyebrow-cap}"
    borderBottom: "1px solid {colors.border-subtle}"
    padding: "{spacing.s3} {spacing.s6}"
  skeleton:
    backgroundColor: "{colors.skeleton-base}"
    sheen: "linear-gradient(90deg, transparent, {colors.skeleton-sheen}, transparent)"
    rounded: "{rounded.xs}"
    textRounded: "{rounded.pill}"
    circleRounded: "{rounded.circle}"
    sweep: "{motion.skeleton}"
    appear: "{motion.skeleton-in}"
  empty-state:
    border: "1px dashed {colors.border-subtle}"
    rounded: "{rounded.md}"
    padding: "{spacing.s9}"
    maxWidth: 420px
    titleTypography: "{typography.body-strong}"
    bodyTypography: "{typography.body-dense}"
    bodyColor: "{colors.text-muted}"
  error-banner:
    backgroundColor: "color-mix(in srgb, {colors.negative} 6%, transparent)"
    textColor: "{colors.negative-dense}"
    borderBottom: "1px solid color-mix(in srgb, {colors.negative} 45%, {colors.border-subtle})"
    labelTypography: "{typography.micro-cap}"
    typography: "{typography.body-dense}"
    padding: "{spacing.s5} {spacing.s6}"
  route-error:
    backgroundColor: "color-mix(in srgb, {colors.negative} 6%, transparent)"
    border: "1px solid color-mix(in srgb, {colors.negative} 45%, {colors.border-subtle})"
    rounded: "{rounded.md}"
    padding: "{spacing.s9}"
    maxWidth: 420px
    labelTypography: "{typography.micro-cap}"
    labelColor: "{colors.negative-dense}"
    titleTypography: "{typography.body-strong}"
    bodyTypography: "{typography.body-dense}"
    bodyColor: "{colors.text-muted}"
    actionGap: "{spacing.s4}"
  notice-warn:
    backgroundColor: "color-mix(in srgb, {colors.warn} 7%, {colors.surface-1})"
    textColor: "{colors.text-muted}"
    borderBottom: "1px solid color-mix(in srgb, {colors.warn} 28%, {colors.border-subtle})"
    typography: "{typography.label-dense}"
    padding: "{spacing.s4} {spacing.s6}"
  pager:
    backgroundColor: "color-mix(in srgb, {colors.surface-1} 94%, {colors.surface-0})"
    borderTop: "1px solid {colors.border-subtle}"
    textColor: "{colors.text-muted}"
    typography: "{typography.mono-dense}"
    minHeight: 40px
    padding: "{spacing.s3} {spacing.s5}"
    buttonMinHeight: 28px
    buttonRounded: "{rounded.sm}"
  code-editor:
    backgroundColor: "{colors.surface-0}"
    border: "1px solid {colors.border-subtle}"
    rounded: "{rounded.md}"
    lineHeight: 21px
    wrap: "off — one logical line is one visual row"
  code-editor-focused:
    outline: "2px solid {colors.focus-ring}"
    outlineOffset: -2px
  code-editor-frozen:
    sourceBackgroundColor: "{colors.surface-2}"
    caretColor: transparent
    textColor: "{colors.text-strong} — unchanged; you still have to read it"
  code-editor-gutter:
    width: 44px
    backgroundColor: "{colors.surface-1}"
    borderRight: "1px solid {colors.border-subtle}"
    textColor: "{colors.text-muted}"
    typography: "{typography.mono-cell}"
    textAlign: right
    numericVariant: tabular-nums
    padding: "{spacing.s5} {spacing.s5} {spacing.s5} 0"
  code-editor-gutter-caret:
    textColor: "{colors.text-strong}"
  code-editor-gutter-error:
    textColor: "{colors.negative-dense}"
    fontWeight: 600
    marker: "● 8px, in the gutter's left slot"
  code-editor-source:
    textColor: "{colors.text-strong}"
    typography: "{typography.mono-cell}"
    caretColor: "{colors.accent}"
    padding: "{spacing.s5} {spacing.s6}"
  code-editor-error-row:
    backgroundColor: "color-mix(in srgb, {colors.negative} 9%, transparent)"
    height: "{components.code-editor.lineHeight}"
  code-editor-diagnostic:
    backgroundColor: "color-mix(in srgb, {colors.negative} 6%, transparent)"
    textColor: "{colors.negative-dense}"
    borderTop: "1px solid color-mix(in srgb, {colors.negative} 45%, {colors.border-subtle})"
    typography: "{typography.body-dense}"
    lineTypography: "{typography.mono-dense}"
    minHeight: 28px
    padding: "{spacing.s3} {spacing.s6}"
  code-editor-diagnostic-hover:
    backgroundColor: "color-mix(in srgb, {colors.negative} 10%, transparent)"
  code-editor-head:
    backgroundColor: "color-mix(in srgb, {colors.surface-1} 90%, {colors.surface-2})"
    borderBottom: "1px solid {colors.border-subtle}"
    minHeight: 32px
    gap: "{spacing.s5}"
    padding: "0 {spacing.s5}"
    labelTypography: "{typography.label-dense}, {colors.text-strong}"
  code-editor-lang:
    labelTypography: "{typography.micro-cap}, {colors.text-muted}, uppercase"
    height: 26px
    backgroundColor: "{colors.surface-0}"
    border: "1px solid {colors.border-subtle}"
    rounded: "{rounded.sm}"
    textColor: "{colors.text-strong}"
    typography: "{typography.label-dense} size, {typography.mono-dense} family"
    padding: "0 22px 0 {spacing.s3}"
  code-editor-lang-hover:
    backgroundColor: "{colors.surface-2}"
    borderColor: "{colors.border-strong}"
  code-editor-lang-focus:
    borderColor: "{colors.accent}"
    boxShadow: "{glow-accent}"
  code-editor-lang-disabled:
    opacity: 0.45
    cursor: not-allowed
  code-editor-action:
    backgroundColor: transparent
    textColor: "{colors.text-muted}"
    typography: "{typography.label-dense}"
    hoverTextColor: "{colors.text-strong}"
  code-editor-footer:
    backgroundColor: "color-mix(in srgb, {colors.surface-1} 90%, {colors.surface-0})"
    borderTop: "1px solid {colors.border-subtle}"
    textColor: "{colors.text-muted}"
    typography: "{typography.micro-cap} size, sentence case, {typography.mono-dense} family"
    minHeight: 24px
    padding: "0 {spacing.s5} 0 {spacing.s6}"
  code-editor-name:
    labelTypography: "{typography.micro-cap}, {colors.text-muted}, uppercase, Rubik"
    valueTypography: "{typography.mono-dense} family, {colors.text-strong}, 600"
    gap: "{spacing.s3}"
    overflow: "ellipsis — one line, never wraps the footer"
    note: "read out of the source on every keystroke; the footer's leading slot"
  code-editor-name-unset:
    valueTextColor: "{colors.text-muted}"
    valueFontWeight: inherit
  script-row-kind:
    textColor: "{colors.text-muted}"
    typography: "{typography.label-dense} size, {typography.mono-dense} family"
    note: "the language the author wrote in, never the language it is stored as"
  script-row-edit-slot:
    width: 56px
    note: "held open on rows without owner controls, so the language stays a column"
  script-row-mine:
    backgroundColor: "{colors.accent-soft}"
    border: "1px solid color-mix(in srgb, {colors.accent} 40%, transparent)"
    textColor: "{colors.accent}"
    rounded: "{rounded.pill}"
    typography: "{typography.micro-cap}"
    padding: "1px 7px"
  script-row-delete-hover:
    backgroundColor: "{colors.surface-3}"
    textColor: "{colors.negative}"
  script-row-edit:
    width: 28px
    rounded: "{rounded.md}"
    textColor: "{colors.text-muted}"
    icon: "15px, 1.4 stroke, fill none"
    opacity: "1 — owner-only, never hover-revealed"
  script-row-edit-hover:
    backgroundColor: "{colors.surface-2}"
    textColor: "{colors.text-strong}"
  script-row-edit-focus:
    boxShadow: "inset 0 0 0 2px {colors.focus-ring}"
  menu-eyebrow:
    textColor: "{colors.text-muted}"
    typography: "{typography.micro-cap}"
    textTransform: uppercase
    padding: "{spacing.s3} {spacing.s4} {spacing.s1}"
  menu-glyph:
    textColor: "{colors.text-muted}"
    size: 16px
    note: "replaces the check column on rows that name a mode rather than toggle one"
  menu-glyph-hover:
    textColor: "{colors.text-strong}"
  chart-alert-editor:
    backgroundColor: "{colors.surface-1}"
    textColor: "{colors.text-strong}"
    border: "1px solid {colors.border-strong}"
    rounded: "{rounded.md}"
    shadow: "{shadow-modal}"
    width: 480px
    labelTrack: 92px
  chart-alert-field:
    backgroundColor: "{colors.surface-0}"
    textColor: "{colors.text-strong}"
    border: "1px solid {colors.border-strong}"
    rounded: "{rounded.sm}"
    typography: "{typography.input}"
    height: 34px
    padding: "0 {spacing.s5}"
  chart-alert-field-hover:
    border: "1px solid color-mix(in srgb, {colors.text-muted} 60%, {colors.border-strong})"
  chart-alert-field-focus:
    border: "1px solid {colors.accent}"
    shadow: "{glow-accent}"
  chart-alert-and:
    backgroundColor: "{colors.accent-soft}"
    textColor: "{colors.accent}"
    border: "1px solid color-mix(in srgb, {colors.accent} 40%, transparent)"
    rounded: "{rounded.pill}"
    typography: "{typography.micro-cap}"
  chart-alert-delivery:
    backgroundColor: transparent
    textColor: "{colors.text-strong}"
    borderBottom: "1px solid {colors.border-subtle}"
    padding: "{spacing.s5} {spacing.s2}"
  chart-alert-delivery-disabled:
    opacity: 0.45
    pointerEvents: none
  chart-alert-widget-row:
    backgroundColor: transparent
    textColor: "{colors.text-strong}"
    borderBottom: "1px solid {colors.border-subtle}"
    padding: "{spacing.s6} {spacing.s7}"
  chart-alert-widget-row-hover:
    backgroundColor: "{colors.surface-2}"
  chart-alert-status-active:
    textColor: "{colors.positive-dense}"
    dot: "{colors.positive-dense}"
    typography: "{typography.micro-cap}"
  chart-alert-status-unmonitored:
    textColor: "{colors.warn-dense}"
    dot: "{colors.warn}"
    typography: "{typography.micro-cap}"
  chart-alert-toast:
    backgroundColor: "{colors.surface-1}"
    textColor: "{colors.text-strong}"
    border: "1px solid {colors.border-strong}"
    accentEdge: "3px solid {colors.accent}"
    rounded: "{rounded.md}"
    shadow: "{shadow-menu}"
    width: 340px
    padding: "{spacing.s6}"
  replay-bar:
    backgroundColor: "color-mix(in srgb, {colors.surface-1} 97%, #000000)"
    border: "1px solid {colors.border-strong}"
    rounded: "{rounded.md}"
    shadow: "{shadow-menu}"
    minHeight: 36px
    padding: "{spacing.s1} {spacing.s3}"
    gap: "{spacing.s1}"
    dock: "bottom-centre of the chart stage, {spacing.s6} above the time axis"
  replay-btn:
    backgroundColor: transparent
    textColor: "color-mix(in srgb, {colors.text-muted} 84%, {colors.text-strong})"
    border: "1px solid transparent"
    typography: "{typography.control}"
    rounded: "{rounded.sm}"
    minHeight: 28px
    minWidth: 28px
    padding: "0 {spacing.s2}"
    iconSize: 16px
  replay-btn-hover:
    backgroundColor: "{colors.surface-2}"
    textColor: "{colors.text-strong}"
  replay-btn-active:
    backgroundColor: "{colors.accent-soft}"
    textColor: "{colors.text-strong}"
    border: "1px solid color-mix(in srgb, {colors.accent} 40%, transparent)"
  replay-btn-focus:
    shadow: "0 0 0 2px {colors.focus-ring}"
  replay-btn-disabled:
    opacity: 0.45
    pointerEvents: none
  replay-value:
    typography: "{typography.mono-dense}"
    fontFamily: mono
    numericVariant: tabular-nums
    minWidth: 32px
  replay-sep:
    backgroundColor: "{colors.border-subtle}"
    width: 1px
    height: 18px
    margin: "0 {spacing.s2}"
  replay-badge:
    backgroundColor: "{colors.accent}"
    textColor: "{colors.accent-contrast}"
    typography: "{typography.label-dense}"
    rounded: "{rounded.xs}"
    height: 22px
    padding: "0 {spacing.s4}"
    line: "1px {colors.accent}, from the badge up through the panes"
  replay-veil:
    backgroundColor: "color-mix(in srgb, {colors.surface-0} 62%, transparent)"
  replay-watermark:
    textColor: "color-mix(in srgb, {colors.text-muted} 18%, transparent)"
    typography: "{typography.display-large}"
    glyph: "filled disc, chevrons knocked out in the canvas colour, 0.74em"
    gap: "{spacing.s4}"
  replay-day:
    backgroundColor: transparent
    textColor: "{colors.text-strong}"
    typography: "{typography.mono-dense}"
    fontFamily: mono
    numericVariant: tabular-nums
    rounded: "{rounded.sm}"
    cell: 30px
    lineHeight: 28px
  replay-day-hover:
    backgroundColor: "{colors.surface-2}"
  replay-day-active:
    backgroundColor: "{colors.accent-soft}"
    border: "1px solid color-mix(in srgb, {colors.accent} 40%, transparent)"
  replay-day-disabled:
    opacity: 0.45
    pointerEvents: none
  replay-check:
    box: "16px, 1px {colors.border-strong}, {rounded.xs}"
    typography: "{typography.body-dense}"
    gap: "{spacing.s4}"
  replay-check-checked:
    backgroundColor: "{colors.accent}"
    border: "1px solid {colors.accent}"
    tick: "{colors.accent-contrast}"
  candle-scenario-panel:
    backgroundColor: "color-mix(in srgb, {colors.surface-1} 97%, #000000)"
    border: "1px solid {colors.border-strong}"
    rounded: "{rounded.md}"
    shadow: "{shadow-menu}"
    width: 388px
    maxWidth: "the plot less {spacing.s6} each side"
    dock: "bottom-left of the chart's grid cell, {spacing.s6} from the plot edge and {spacing.s6} above the time axis"
    buttons: "replay-btn"
  candle-scenario-head:
    minHeight: 36px
    padding: "{spacing.s1} {spacing.s3}"
    gap: "{spacing.s1}"
    typography: "{typography.control}"
    textColor: "{colors.text-strong}"
  candle-scenario-grip:
    skin: "replay-btn"
    minWidth: 20px
    padding: 0
    cursor: "grab, grabbing while held"
  candle-scenario-cols:
    columns: "36px, four equal wells, 28px"
    gap: "{spacing.s2}"
    minHeight: 20px
    padding: "0 {spacing.s3} 0 {spacing.s5}"
    typography: "{typography.micro-cap}"
    textColor: "{colors.text-muted}"
  candle-scenario-rows:
    gap: "{spacing.s2}"
    maxHeight: 194px
    padding: "3px {spacing.s3} 3px {spacing.s5}"
  candle-scenario-label:
    typography: "{typography.mono-dense}"
    fontFamily: mono
    textColor: "{colors.text-muted}"
  candle-scenario-well:
    backgroundColor: "{colors.surface-0}"
    textColor: "{colors.text-strong}"
    border: "1px solid {colors.border-strong}"
    rounded: "{rounded.sm}"
    typography: "{typography.mono-dense}"
    fontFamily: mono
    numericVariant: tabular-nums
    height: 28px
    padding: "0 {spacing.s3}"
  candle-scenario-well-focused:
    border: "1px solid {colors.accent}"
    shadow: "{glow-accent}"
  candle-scenario-foot:
    border: "1px solid {colors.border-subtle} on the top edge"
    marginTop: "{spacing.s1}"
    padding: "{spacing.s2} {spacing.s3}"
  candle-scenario-band:
    backgroundColor: "color-mix(in srgb, {colors.text-muted} 7%, transparent)"
    edge: "1px dashed {colors.accent}, 4px on and 4px off, on the frozen bar's left cell edge"
  mobile-shell:
    height: 100dvh
    overflow: hidden
    overscrollBehavior: none
    grid: "bar {frame.topbar-height} / chart (full width; the rail overlays it)"
    widgetBar: hidden
    bottomNavigation: none
  mobile-shell-bar:
    height: "{frame.topbar-height}"
    padding: "0 max({spacing.s3}, env(safe-area-inset-right)) 0 max({spacing.s3}, env(safe-area-inset-left))"
    flexWrap: nowrap
    overflowX: auto
    scrollPaddingInline: "32px 44px"
    scrollbarWidth: none
    childFlex: "0 0 auto"
    gap: "{spacing.s1}"
    controlMinWidth: 32px
    controlPadding: "0 {spacing.s2}"
  mobile-shell-menu:
    position: "sticky left"
    size: "38 x full row height"
    rounded: "{rounded.sm}"
    backgroundColor: "color-mix(in srgb, {colors.surface-1} 96%, #000000)"
    textColor: "{colors.text-muted}"
    iconSize: 19px
  mobile-shell-menu-open:
    fill: "{colors.accent-soft}"
    ink: "{colors.text-strong}"
  mobile-shell-bar-fade:
    width: 12px
    fill: "linear-gradient to transparent from color-mix(in srgb, {colors.surface-1} 96%, #000000)"
    anchors: "left fade on the pinned menu; right fade on the bar, and on the guest cluster when it is pinned"
    shownWhen: "data-scroll-start / data-scroll-end, written onto the bar"
  mobile-shell-auth:
    position: "sticky right for the guest cluster only; the signed-in cluster scrolls"
    backgroundColor: "color-mix(in srgb, {colors.surface-1} 96%, #000000)"
    typography: "{typography.label-dense}"
    minHeight: 30px
    padding: "0 {spacing.s4}"
    accountMaxWidth: 88px
  mobile-shell-rail:
    width: "{frame.rail-width-mobile}"
    button: "44 x 38"
    default: closed
    position: "absolute over the chart, left 0"
    shadow: "{shadow.menu}"
    overflowY: auto
    padding: "{spacing.s2} 0 calc({spacing.s2} + env(safe-area-inset-bottom))"
  mobile-shell-rail-tab:
    size: "14 x 48"
    position: "absolute, left 0 (closed) / {frame.rail-width-mobile} (open), vertically centered"
    backgroundColor: "color-mix(in srgb, {colors.surface-1} 94%, {colors.surface-0})"
    border: "1px solid {colors.border-subtle}; no left edge"
    rounded: "0 {rounded.sm} {rounded.sm} 0"
    textColor: "{colors.text-muted}"
  mobile-shell-rail-tab-open:
    fill: "{colors.accent-soft}"
    ink: "{colors.text-strong}"
  account-menu-destination:
    element: "{components.account-row}"
    group: "Go to / Account, {typography.micro-cap} uppercase headings"
    destinations: "Watchlist, Chart, Explore, Community"
    current: "aria-current=page wears {colors.accent-soft} + 40% accent hairline at rest"
    iconSize: 22px
    minHeight: 48px
  account-surface:
    backgroundColor: "{colors.surface-0}"
    textColor: "{colors.text-strong}"
    mobile: "full viewport, 100dvh, no border or radius"
    desktopMaxWidth: 402px
    backMinHeight: 44px
    headerPadding: "{spacing.s4} {spacing.s4} 0"
    bodyPadding: "{spacing.s9} {spacing.s7}"
  brand-logo:
    lockup: "712 x 130 view box: 130 tile, 28 gap, wordmark; contained in its box, never stretched"
    tile: "130 square, radius 28.44 (the mark's 64 grid, radius 14, scaled)"
    tileColor: "{colors.accent}"
    tileLetterColor: "{colors.accent-contrast}"
    wordmark: "TradingVoo, Rubik 700 outlined at 100 units per em, tracking -1.5, baseline 100"
    wordmarkTradingColor: "{colors.text-strong}"
    wordmarkVooColor: "{colors.accent}"
    oneColor: "tradingvoo_logo_mask.svg as a CSS mask, V knocked out, painted {colors.text-strong}"
    boxes: "chart legend 126 x 30; admin 148 x 42; scanner 122 x 32 (106 x 28 narrow); backtester 114 x 30 (98 x 26 narrow); account menu 178 x 44; auth pages mark 30"
    favicon: "the tile at 16, 32 and 48 in dark-theme values"
  account-welcome:
    logo: "brand-logo one-color mask, 178 x 44px, contain"
    logoColor: "{colors.text-strong}"
    typography: "{typography.heading-sm}"
    alignment: center
    gap: "{spacing.s4}"
    marginBottom: 40px
  account-provider:
    backgroundColor: "{colors.surface-1}"
    textColor: "{colors.text-strong}"
    typography: "{typography.body-lg}"
    rounded: "{rounded.md}"
    border: "1px solid transparent"
    minHeight: 48px
    width: "100%"
    padding: "0 {spacing.s7}"
    gap: "{spacing.s6}"
    iconSize: 22px
    stackGap: "{spacing.s7}"
    githubMark: "existing asset as 18px monochrome mask in 22px box, {colors.text-strong}"
  account-divider:
    textColor: "{colors.text-muted}"
    typography: "{typography.caption}"
    border: "1px {colors.border-subtle} lines either side"
    margin: "{spacing.s9} 0"
    gap: "{spacing.s6}"
  account-footer:
    borderTop: "1px solid {colors.border-subtle}"
    typography: "{typography.caption}"
    minHeight: "64px + env(safe-area-inset-bottom)"
    linkColor: "{colors.accent}"
    linkMinHeight: 44px
  account-identity:
    avatar: "44px circle, {colors.accent-soft}, 40% accent hairline"
    typography: "{typography.heading-sm}"
    subtitle: "{typography.caption}, {colors.text-muted}"
    gap: "{spacing.s6}"
    marginBottom: "{spacing.s9}"
  account-row:
    extends: account-provider
    backgroundColor: transparent
    padding: "0 {spacing.s6}"
  account-action-hover:
    appliesTo: "provider, row, back, footer link, mobile-nav-item"
    backgroundColor: "{colors.surface-2}"
    textColor: "{colors.text-strong}"
  account-action-active:
    appliesTo: "provider, row, back, footer link, mobile-nav-item"
    backgroundColor: "{colors.accent-soft}"
    textColor: "{colors.text-strong}"
    border: "1px solid color-mix(in srgb, {colors.accent} 40%, transparent)"
  account-action-focused:
    outline: "2px solid {colors.focus-ring}"
    outlineOffset: 2px
  account-action-disabled:
    opacity: 0.45
    cursor: default
  account-error:
    textColor: "{colors.negative}"
    typography: "{typography.caption}"
    marginTop: "{spacing.s7}"

# ---------------------------------------------------------------------------
# Admin console — a SEPARATE, single-theme system from the terminal above.
# Lives at /admin; mirrors app/procharts/app/globals.css -> .admin-shell and
# design/tokens.css -> .admin-scope. Never mix these with {colors.*}.
# ---------------------------------------------------------------------------
colors-admin:
  admin-bg: "#101316"
  admin-ink: "#f7faf9"
  admin-muted: "#9fa9a5"
  admin-soft: "#cbd5d0"
  admin-panel: "#181d20"
  admin-panel-raised: "#20272a"
  admin-panel-muted: "#14181b"
  admin-border: "rgba(213, 222, 218, 0.14)"
  admin-border-strong: "rgba(213, 222, 218, 0.26)"
  admin-green: "#9be564"
  admin-blue: "#78c7ff"
  admin-yellow: "#f0c866"
  admin-red: "#ff8585"
  admin-select: "rgba(120, 199, 255, 0.16)"
  admin-mono-ink: "#d7e4dd"

components-admin:
  admin-health-card:
    backgroundColor: "{colors-admin.admin-panel}"
    border: "1px solid {colors-admin.admin-border}"
    rounded: 10px
    padding: 16px
    gap: 12px
    minWidth: 280px
  admin-health-control:
    minHeight: 36px
    padding: "8px 12px"
    rounded: 6px
    backgroundColor: "{colors-admin.admin-panel-muted}"
    textColor: "{colors-admin.admin-soft}"
    typography: "{typography.control}"
  admin-health-control-hover:
    backgroundColor: "{colors-admin.admin-panel-raised}"
    border: "1px solid {colors-admin.admin-border-strong}"
  admin-health-control-active:
    backgroundColor: "{colors-admin.admin-select}"
    border: "1px solid color-mix(in srgb, {colors-admin.admin-blue} 40%, transparent)"
  admin-health-control-focus:
    outline: "2px solid {colors-admin.admin-blue}"
    outlineOffset: 2px
  admin-health-control-disabled:
    opacity: 0.45
  admin-health-log-table:
    minWidth: 720px
    maxHeight: 620px
    cellPadding: 12px
    headerPadding: "10px 12px"
    rowBorder: "1px solid {colors-admin.admin-border}"
    typography: "{typography.control}"
    headerBackground: "{colors-admin.admin-panel-muted}"
    metadataBackground: "{colors-admin.admin-panel-muted}"
    metadataPadding: 12px
  admin-studio-subnav:
    backgroundColor: "{colors-admin.admin-panel-muted}"
    border: "1px solid {colors-admin.admin-border}"
    rounded: 10px
    padding: 6px
    gap: 6px
  admin-studio-subnav-link:
    height: 34px
    padding: "0 14px"
    textColor: "{colors-admin.admin-muted}"
    typography: "{typography.control}" uppercase
    rounded: 8px
  admin-studio-subnav-link-hover:
    backgroundColor: "{colors-admin.admin-panel-raised}"
    border: "1px solid {colors-admin.admin-border-strong}"
    textColor: "{colors-admin.admin-ink}"
  admin-studio-subnav-link-current:
    backgroundColor: "{colors-admin.admin-select}"
    border: "1px solid color-mix(in srgb, {colors-admin.admin-blue} 40%, transparent)"
    textColor: "{colors-admin.admin-ink}"
  admin-studio-subnav-link-focused:
    outline: "2px solid {colors-admin.admin-blue}"
    outlineOffset: 2px
  admin-studio-schema:
    height: 26px
    padding: "0 10px"
    backgroundColor: "{colors-admin.admin-panel}"
    border: "1px solid {colors-admin.admin-border}"
    rounded: "{rounded.pill}"
    textColor: "{colors-admin.admin-soft}"
    count: mono "{typography.mono-dense}" "{colors-admin.admin-muted}"
  admin-studio-schema-current:
    backgroundColor: "{colors-admin.admin-select}"
    border: "1px solid color-mix(in srgb, {colors-admin.admin-blue} 40%, transparent)"
    count: "{colors-admin.admin-blue}"
  admin-studio-card:
    backgroundColor: "{colors-admin.admin-panel}"
    border: "1px solid {colors-admin.admin-border}"
    rounded: 10px
    padding: 16px
    gap: 10px
    minWidth: 268px
    title: mono "{typography.body-dense-strong}" "{colors-admin.admin-ink}"
    metricLabel: "{typography.micro-cap}" 700 uppercase "{colors-admin.admin-muted}"
    metricValue: mono "{typography.price-mono}" "{colors-admin.admin-mono-ink}"
  admin-studio-card-hover:
    backgroundColor: "{colors-admin.admin-panel-raised}"
    border: "1px solid {colors-admin.admin-border-strong}"
  admin-studio-pill:
    height: 22px
    padding: "0 8px"
    rounded: "{rounded.pill}"
    backgroundColor: "{colors-admin.admin-panel-muted}"
    border: "1px solid {colors-admin.admin-border}"
    typography: "{typography.label-dense}" 600
    tones: "good={colors-admin.admin-green} warn={colors-admin.admin-yellow} danger={colors-admin.admin-red} info={colors-admin.admin-blue}"
  admin-studio-badge:
    height: 18px
    padding: "0 6px"
    rounded: "{rounded.xs}"
    typography: "{typography.micro-cap}" 700 uppercase
    tones: "pk={colors-admin.admin-yellow} fk={colors-admin.admin-blue} unique={colors-admin.admin-green}"
  admin-studio-table:
    backgroundColor: "{colors-admin.admin-panel}"
    cellPadding: "8px 10px"
    rowBorder: "1px solid {colors-admin.admin-border}"
    typography: "{typography.control-light}"
    headerBackground: "{colors-admin.admin-panel-muted}"
    headerTypography: "{typography.micro-cap}" 700 uppercase "{colors-admin.admin-muted}"
    headerSticky: true
    monoCell: mono "{colors-admin.admin-mono-ink}"
    nullCell: italic "{colors-admin.admin-muted}"
  admin-studio-table-row-hover:
    backgroundColor: "{colors-admin.admin-panel-raised}"
  admin-studio-erd-node:
    fill: "{colors-admin.admin-panel}"
    headerFill: "{colors-admin.admin-panel-raised}"
    stroke: "{colors-admin.admin-border-strong}"
    rounded: 8px
    title: "{typography.label-dense}" 700 "{colors-admin.admin-ink}"
    column: mono "{typography.micro-cap}" "{colors-admin.admin-mono-ink}"
    keyColumn: "{colors-admin.admin-yellow}"
  admin-studio-erd-edge:
    stroke: "{colors-admin.admin-blue}"
    strokeWidth: 1.25
    opacity: 0.75
    endpointDot: 3px "{colors-admin.admin-blue}"
    label: mono "{typography.micro-cap}" "{colors-admin.admin-muted}"
  admin-studio-editor:
    minHeight: 132px
    padding: 12px
    backgroundColor: "{colors-admin.admin-panel-muted}"
    border: "1px solid {colors-admin.admin-border}"
    rounded: 10px
    typography: mono "{typography.mono-cell}" 1.55 "{colors-admin.admin-mono-ink}"
  admin-studio-notice:
    padding: "10px 12px"
    backgroundColor: "{colors-admin.admin-panel}"
    border: "1px solid {colors-admin.admin-border}"
    borderLeft: "3px solid <tone>"
    rounded: 8px
    typography: "{typography.control-light}" "{colors-admin.admin-soft}"
  admin-studio-empty:
    padding: 24px
    border: "1px dashed {colors-admin.admin-border-strong}"
    backgroundColor: "{colors-admin.admin-panel-muted}"
    textColor: "{colors-admin.admin-muted}"
    align: center
  # Financials view (§ Financials view). Geometry measured on TradingView 2026-10-09.
  financials-frame:
    backgroundColor: "{colors-financials.fin-bg}"
    textColor: "{colors-financials.fin-ink}"
    rounded: "0 {rounded.xs} 0 0"  # TradingView's; square at phone width (§ Shapes)
    headerPadding: "15px 40px 7px"
    headerMinHeight: 56px
    tabbarHeight: 34px
    tabbarMargin: "9px 0"
    contentInset: 40px
    sideGap: "TradingView's, by analysis area: 20px under 1214, 40px from 1214, 100px from 1854; the header and the tab bar pad it, the content starts at it"
    firstContentTop: "TradingView's --v-rhythm-header-3-space: the first content on every tab 24px under the tab bar's margin from a 1214 analysis area, 16px under it (--fin-rhythm-header-3)"
    sectionGap: "TradingView's spacing-4 (--fin-rhythm-spacing-4): 80px from a 1374 analysis area, 64px from 1214, 48px under 1214 and at phone width"
    cardGap: 64px
  financials-title:
    typography: "{typography.body-strong}"
    kindTextColor: "{colors-financials.fin-ink-muted}"
    logo: "20px circle, 8px gap (financials-logo)"
  # TradingView's letter logo (re-measured 2026-10-31 at 1916, SPY and AAOI, both themes).
  financials-logo:
    backgroundColor: "{colors-financials.fin-logo-bg}"
    textColor: "{colors-financials.fin-logo-ink}"
    typography: "{typography.label-dense} at weight 700: the first letter of the ticker (the header, the holdings and Top 10 rows; TradingView's, re-measured 2026-11-01: KO's is K) or of the issuer's name"
    rounded: "{rounded.circle}"
    sizes: "20px in the header, 18px for the Issuer (TradingView's issuer slot), 24px in the holdings and Top 10 rows; the letter is 11/700 at every size"
    header: "the letter always, with the symbol's image (the widget bar's SymbolLogo, its own fallback hidden) laid over it; a symbol without an image, or whose image fails, shows the letter"
  # Back to chart: TradingView's × (re-measured 2026-11-01 at windows 801, 1101, 1301 and 1916, both themes).
  financials-back:
    size: "34px × 34px, icon-only at every width; its right edge on Share's, at the area less the side gap"
    rounded: "{rounded.md}"
    padding: "0 2px"
    border: "1px solid transparent"
    icon: "28px, TradingView's × (one filled path)"
    textColor: "{colors-financials.fin-ink}"
    phone: "≤767px window: 44 × 44 (padding 0 7px, margin −5px −5px −5px 0), header stays 56px"
  financials-back-hover:
    backgroundColor: "{colors-financials.fin-fill}"
    borderColor: "{colors-financials.fin-fill}"
    textColor: "{colors-financials.fin-back-hover-ink}"
    transition: none
  financials-pill:
    height: 34px
    rounded: "{rounded.pill}"
    padding: "0 15px"
    gap: 8px
    typography: "{typography.body-lg} at leading 1.5"
    backgroundColor: "{colors-financials.fin-fill}"
    overflow: "the ••• pill: padding 0 11px around a 28px three-dot glyph (aria-hidden), 52 × 34"
  financials-pill-hover:
    backgroundColor: "{colors-financials.fin-fill-hover}"
    textColor: "{colors-financials.fin-ink-strong}"
  financials-pill-active:
    backgroundColor: "{colors-financials.fin-pill-active-bg}"
    textColor: "{colors-financials.fin-pill-active-ink}"
    also: "the ••• pill while its menu is open; hover never changes it"
  financials-section-title:
    typography: "{typography.heading-sm} at leading 1.2"
    subtitle: "{typography.body-lg} at leading 1.5, 4px below; under a 958 analysis area and at phone width {typography.cell-label} at leading 18px"
    meta: "{typography.body-dense}, key {colors-financials.fin-ink-muted}, value {colors-financials.fin-ink}; right edge, 5px down (Key facts: Price as of)"
    link: "a title that opens its tab ends in TradingView's arrow: a 6 × 11 glyph centred in an 18 × 18 slot right after the text (6px margins), on vertical-align middle (re-measured 2026-11-01)"
    marginBottom: 16px
  financials-card-head:
    typography: "{typography.body-strong}"
    minHeight: 24px
    marginBottom: 8px
    help: "18px glyph, TradingView's disc with the question mark cut out (one filled path), {colors-financials.fin-ink-faint}"
    meta: "{typography.body-dense}, key {colors-financials.fin-ink-muted}, value {colors-financials.fin-ink} tabular; right edge, 4px down (\"Period: 2025\", \"Next: Nov 5, 2026\")"
  financials-fact:
    labelTypography: "{typography.body-strong}"
    valueTypography: "{typography.heading-sm} at weight 400, leading 1.5"
    unit: "{typography.label-dense} caps, 4px after the value"
    grid: "4 columns, gap 16px × 48px"
    narrow: "under a 958 analysis area: 2 columns, the label {typography.cell-label} at leading 18px, the value 18px at leading 28px (an item 46 tall); under 548: 1 column. About keeps its {typography.body-strong} label. A label is one line at every area, cut with an ellipsis, the chevron after its text"
    tabInset: "padding 0 20px 24px; the first block of an Earnings or Dividends tab, at the first-content top"
    soon: "{colors-financials.fin-down} for a Next report date fewer than 7 days out"
    session: "18px glyph in {colors-financials.fin-ink-muted}, 4px after the value (sun before the open, moon after the close)"
  financials-legend-chip:
    dot: "8px circle, 4px gap"
    typography: "{typography.control-light} at weight 400, leading 16px (TradingView's legend label; the token's 1.33 gives 15.96 and puts every chart under a legend on a fractional row)"
    textColor: "{colors-financials.fin-ink-muted}"
  financials-toggle:
    height: 28px
    rounded: "{rounded.sm}"
    padding: "0 8px"
    typography: "{typography.caption} at leading 18px"
    width: "the bold label's: each button holds a hidden 600 copy of its label (TradingView's tabHiddenContent), so neither button changes width when the committed one changes"
    textColor: "{colors-financials.fin-ink}"
    hover: "{colors-financials.fin-fill} with {colors-financials.fin-ink-strong}; none while disabled"
  financials-toggle-active:
    backgroundColor: "{colors-financials.fin-fill}"
    textColor: "{colors-financials.fin-ink-strong}"
    fontWeight: 600
  financials-segment:
    backgroundColor: "{colors-financials.fin-fill}"
    rounded: "{rounded.md}"
    padding: 3px
    button: "88 × 28, radius {rounded.md} − 3px, {typography.button-cap-light} without tracking, leading 18px"
    textColor: "{colors-financials.fin-ink-soft}"
  financials-segment-active:
    backgroundColor: "{colors-financials.fin-segment-thumb}"
    shadow: "{colors-financials.fin-segment-shadow}"
    textColor: "{colors-financials.fin-ink-strong}"
  financials-statement-row:
    layout: "statement pills, then the period segment at the row's right end, at least 40px apart"
    wrap: "when they do not fit together, the segment takes its own row 16px under the pills, at the left; the table 12px under it"
    overflow: "a desktop window: a pill that does not fit joins the ••• pill whole (the tab bar's ••• grammar); a phone window scrolls the row (financials-phone.statementPills)"
  financials-waterfall:
    split: "Capital structure: the waterfall beside its side legend in two equal halves 20px apart from a 548px analysis area; under 548 the waterfall spans the card and the legend follows 12px under it (TradingView's breakpoint class)"
    columns: "Revenue to profit conversion: five (Revenue, COGS, Gross profit, Expenses & adjustments, Net income) at an analysis area under 548px or of 958–1213px, eight at 548–957px and from 1214px (TradingView's in-chart container query); a phone window: financials-phone.waterfall"
  # Bar spacing on a desktop window (§ Financials view, Layout). TradingView's in-chart view
  # measured 2026-10-24 at analysis areas of 451, 551, 751, 951 and 1566.
  financials-bar-spacing:
    columnGap: "by analysis area (TradingView's in-chart Breakpoint list): 48px from 958, 32 at 702–957, 24 at 300–701, 16 under 300; every grouped and stacked bar chart"
    fundColumnGap: "the fund Profile's Dividends, by analysis area (TradingView's content-container query): 48px above 979, 32 at ≤979, 24 at ≤767, 16 at ≤479"
    groupedBars: "padding gap / 2 a side; inset max(floor, slot / 22), floor 2px at a gap of 32 or 48, 1 at 24, none at 16; cap 80; bars at least 3px, a group wider than its column centred on it; every column, spacer and bar a whole layout unit, as financials-chart.columns lays them out"
    phone: "a ≤767px window: financials-phone.groupedBars, by the window"
  financials-chart:
    axisTypography: "{typography.label-dense} at weight 400 (card; its y labels at {typography-financials.fin-axis-tracking}); {typography.control-light} at weight 400 (large)"
    xLabelInset: "2px a side on a card's category labels, 5px on a large chart's and the fund Profile's Dividends period labels; a period label wraps at its space once its width + 10 passes the pitch and the chart grows 17 (SPY at 801: Mar '25, Sep '25, Dec '25, Mar '26 and Sep '26 on two lines, Jun '25 and Jun '26 on one, a 179px pane); a card's labels never wrap, its narrowest column (56.44, area 451) wider than \"Q2 '25\" (36.03)"
    grid: "1px {colors-financials.fin-chart-grid}, 5 bands on TradingView's fractional 32.5 bands, cards and large charts alike: each rule is TradingView's 1px rule box centred on its row (7.5/40/72.5/105/137.5, the fund chart's too; Capital structure 0.5/33/65.5/98/130.5), drawn as a rect with each edge snapped half up to a device pixel (snapRuleBox), so it paints rows 7/40/72/105/137 at a device pixel ratio of 1 and 39.5–40.5, 104.5–105.5 at 2 with GPU and software raster alike, as TradingView's; a crispEdges line on a whole row paints two half-tone rows with GPU raster at 1"
    valueRows: "values map onto TradingView's 129px pane between the outer rules: rows 8/40.25/72.5/104.75/137, 32.25 apart, on cards and large charts; bars of both signs start on the zero row"
    labelRows: "TradingView's labels are HTML line boxes, 16px on a card (11px text) and 17px on a large chart (12px): a y label's box starts 8 above its value row (0/32.25/64.5/96.75/129), the x labels' at 145, a wrapped line one line box lower. Each label's alphabetic baseline is its box top plus the offset an HTML line box with its font measures at the window's pixel ratio (useLabelBaseline; preview.js on the gallery): 12 on a card and 13 on a large chart at ratios 1 and 2 on macOS, so a card's y labels ink rows 4–11/36–43/69–76/101–108/133–140 and its x labels 149–156 at a ratio of 1, a large chart's 4–12 … 133–141 and 149–157, as TradingView's (live 2026-11-07)"
    barFloor: "every bar is at least 1px tall (TradingView's max(h, 1px)): a 0 rises 1px from zero (hangs under a top zero rule), a drop under 1px keeps its lower edge on the value; stacks have no minimum"
    labelColumn: "a y label column is its widest label rounded up to a layout unit (a 64th of a device pixel), as Chromium sizes TradingView's max-content column: −76% 32.828125, −200.00 M 60.1875 (60.1796875 at a device pixel ratio of 2)"
    columns: "Chromium's flex layout of TradingView's DetailsChart columns in layout units (layoutBarColumns): the large charts' columns a 1/n share of the plot with the units left over spread from the last column (a paged chart's page: financials-chart.strip), the cards', waterfalls' and the fund chart's grown or shrunk from their bars' widths; inside a column spacer · bar · spacer per series shrinks by width or centres. AAOI's Performance on a 785.984375 plot: columns 157.203125 / 157.1875, bars 56.921875 / 56.90625"
    strip: "a paged grouped chart (Statements, Statistics, Earnings; more than 7 columns) lays every column on one strip, each a seventh of the plot floored to a layout unit, the strip scrolled by whole device pixels: to its end on the newest page (the strip's snapped width less the plot's), back a page at a time by the plot's offsetWidth (its width rounded to a whole pixel; TradingView's pager adds ±offsetWidth to scrollLeft), stopping at 0 (layoutPageColumns): fourteen quarters on 1344.47 scroll 1345 then 1, 1344.5 then 0.5 at a ratio of 2. AAOI's ten Earnings years on a 1364.203125 plot: 194.875 a column, scrolled 1949 − 1364 = 585, so 2022 starts at −0.375; bars, x labels, the hover band and the forecast hatch follow the columns. The Dividends tab and Segments keep the divided page: TradingView's are not paged logged out, so not measured"
    barEdges: "every bar and stack edge on a whole device pixel, round half up, as Chromium paints TradingView's CSS bar boxes: a bar from 70.641 to 104.75 fills rows 71–104 at a ratio of 1 and 70.5–105 at 2; the corner radius follows the snapped box"
    waterfallBar: "1px taller over its upper end (TradingView's padding-top: 1px), except a hatched subtotal and a bar with another stacked on it (Market cap under Debt)"
    waterfallConnector: "TradingView's 1px dashed border, {colors-financials.fin-ink-muted}, on the 1px row above its level: from its column's content centre, the plot / column count long, between those ends rounded to device pixels; dashes 3 on, the gap fitted to the length so it starts and ends on a dash, anti-aliased (2.1 on a 105px line)"
    waterfallHatch: "a hatched subtotal: TradingView's repeating-linear-gradient(-45deg, transparent 0 11px, {colors-financials.fin-bar-hatch} 11px 12px) on an HTML box over the painted bar, so the stripe is one crisp pixel a row"
    baseline: "1px {colors-financials.fin-ink-muted} (card only), with a bold 0.00, on the zero rule when TradingView's float arithmetic lands it on exactly 0 (boldRuleIndex): always on the bottom rule, higher up only on a step without float noise"
    hoverBand: "{colors-financials.fin-hover-band}"
    valueAxis: "Every Financials chart: five rules over every column the chart holds, zero on a rule (a percent line's axis is floored at its lowest value instead); the step rounds up to one digit, half steps, two digits or half the second digit, the first wasting under 15% (Financials view, Value axes)"
  financials-tooltip:
    backgroundColor: "{colors-financials.fin-tooltip-bg}"
    textColor: "{colors-financials.fin-tooltip-ink}"
    rounded: "{rounded.xs}"
    padding: "6px 8px"
    typography: "{typography.body-dense}: 18px rows, the label and figure lines 16 centred in them"
    unit: "{typography.label-dense} caps at leading 16, tracked 0.4px, 3px after the figure"
    list: "the Earnings list: 17px lines in {colors-financials.fin-tooltip-list-ink}"
    notch: "12 × 4 under the box"
    motion: "fades in over 150ms, linear, on first show and on each new column; jumps between columns; leaves at once; no fade under prefers-reduced-motion; the donut and sunburst tooltips show at once (TradingView's pie tooltip has no fade)"
  financials-metrics-menu:
    backgroundColor: "{colors-financials.fin-menu-bg}"
    shadow: "{colors-financials.fin-menu-shadow}"
    rounded: 10px  # TradingView's; a Financials radius off the scale (§ Shapes)
    padding: 6px
    width: "its longest label + 56"
    eyebrow: "24px row, {typography.label-dense} at weight 400, leading 16, tracked 0.4px, caps, {colors-financials.fin-ink-muted}, padding 4px 8px"
    row: "32px, {rounded.sm}, padding 2px 8px 2px 4px, a 28px glyph 4px before the label, 14/18 at weight 400, glyph and label in {colors-financials.fin-ink}; hover {colors-financials.fin-fill}"
    separator: "1px {colors-financials.fin-rule-strong}, 6px above and below"
    committed: "the open view's row: {colors-financials.fin-pill-active-bg} with {colors-financials.fin-pill-active-ink}, hover never changes it"
    unavailable: "glyph and label at 45%, the glyph still in the row ink, no hover (menu-item-unavailable)"
    placement: "a desktop window: flush under the Metrics button, its left edge 2px in from the button's; a phone window (the widget drawer): 6px under the button, right edges aligned"
  financials-overflow-menu:
    backgroundColor: "{colors-financials.fin-menu-bg}"
    shadow: "{colors-financials.fin-menu-shadow}"
    rounded: "{rounded.sm}"
    padding: "6px 0"
    width: "its longest label + 26"
    title: "More, {typography.label-dense} at weight 400, leading 16, tracked 0.4px, caps, {colors-financials.fin-menu-title}, padding 0 12px, margin 6px 0 (aria-hidden)"
    row: "32px, padding 2px 14px 2px 12px, 14px at weight 400 in {colors-financials.fin-ink}, no radius; hover {colors-financials.fin-fill} with {colors-financials.fin-overflow-hover-ink}; no committed row"
    placement: "flush under the ••• pill, its left edge on the pill's (the tab bar and the statement row)"
  financials-table-header:
    height: 50px
    rule: "1px {colors-financials.fin-rule} top and bottom"
    period: "18px doc glyph + 4px + {typography.caption}, over {typography.control-light} date, {colors-financials.fin-ink-muted}"
    current: "Current over the settled close's date, {typography.control-light}; none without a price"
  financials-table-row:
    height: "40px; 56px with a YoY line"
    labelColumn: "370px frozen (200px under a 548 analysis area and at a ≤767px window), text at 20px; a label wider than its column less 32 ends in an ellipsis"
    lastRow: "no rule under a table's last row (a transparent border, as TradingView's); Earnings and Segments keep it under a 958 analysis area (TradingView's lastRowBorder rows), a charted last row its highlight rule"
    valueColumn: "80px on a 96px pitch, right-aligned"
    typography: "{typography.caption} at leading 18px"
    box: "the cells sit 0.5 above the row: TradingView's cells take the row's height in the 39 (55) above its hidden rule, so at a ratio of 2 the fill and the rule are one device row higher than the row's whole pixels, at 1 they snap to them; group captions and notes stay on whole pixels"
    content: "label and values on 18px lines 9 under the cell's top, 8.5 under the row's (a YoY line and the caption at +26.5)"
    title: "a Quarterly YoY row's label over its caption in one column as wide as the wider line, after the chevron, up to the label column less its insets and the chevron's 16; each line ellipsizes; the caption stays 400 under an expanded label"
    rule: "1px {colors-financials.fin-rule}"
  financials-table-row-hover:
    backgroundColor: "{colors-financials.fin-table-row-hover}"
    also: "the payout history rows; the holdings rows hover {colors-financials.fin-row-hover}"
  financials-table-row-charted:
    backgroundColor: "{colors-financials.fin-row-highlight}"
    accent: "inset 4px series colour on the label cell"
    rule: "1px {colors-financials.fin-row-highlight-rule}, also under the row just above a charted row, a Statistics group's last row above the next group's charted first row included"
  financials-yoy:
    typography: "{typography.body-dense} at leading 18px"
    up: "{colors-financials.fin-up}"
    down: "{colors-financials.fin-down}"
  financials-note-row:
    height: "32px; 50px when the note wraps"
    typography: "{typography.body-dense} at leading 18px"
    textColor: "{colors-financials.fin-ink-muted}"
    placement: "Statistics' guard notes: frozen column, first under the header; wraps, never ellipsed. ADR tables have none (TradingView's head reads only Currency: USD)"
  financials-seam:
    shadow: "0 0 6px {colors-financials.fin-seam} from a 5px strip at the label column's edge, twice its row's height, once scrolled off the oldest end"
    clip: "the 20px past the edge and the row: a body row's whole height, its rule included; the head's 48 between its rules; none on a Statistics group caption. The row's clip snaps to device pixels (an overflow clip, as TradingView's overflow-hidden box), so two rows' strips never blend on the rule between them"
    holder: "the 0-wide filler cell after the label, sticky at the label column's width"
  financials-source-badge:  # native period tables only until G5; the web draws none (TradingView has none)
    typography: "{typography.micro-cap}"
    border: "1px {colors-financials.fin-rule-strong}"
    rounded: "{rounded.xs}"
  financials-fact-empty:
    maxWidth: 680px
    illustration: 120px
    title: "{typography.title-sm}"
    body: "{typography.body-lg} at leading 1.5"
    tabOffset: 67px
  financials-quiet-card:
    backgroundColor: "{colors-financials.fin-card-quiet}"
    rounded: "{rounded-financials.fin-radius-card}"  # TradingView's 12; off the scale (§ Shapes)
    padding: "12px 16px"
    minHeight: 68px
  financials-forecast:
    hatch: "-45°, 1px every 7px, {colors-financials.fin-fill}"
    chip: "20px, {typography.label-dense} at 600 with 0.55px tracking, uppercase, on {colors-financials.fin-bg}, shadow 0 4px 16px + 0 0 2px {colors-financials.fin-edge}; TradingView's badge box: its text a normal-height line centred in the 20px box (an inline flex box), baseline 14.5 under the top at a ratio of 1 (ink rows 116–123 of the plot) and 14 at 2"
  financials-history:
    title: "{typography.body-strong}, padding 9px 0 9px 20px"
    typography: "{typography.caption} at leading 18px"
    row: "40px; head 50px between two 1px {colors-financials.fin-rule}, {colors-financials.fin-ink-muted}"
    tracks: "20% 20% 20% 13% 7% 1fr (Amount right-aligned in track 4, Frequency in track 6 at 32px: 32 past 80%)"
    minWidth: "774px, 604px under a 548 analysis area and at a ≤567px window; the list scrolls sideways under it with no scrollbar"
    textTops: "18px lines: a row's date at +9, its other cells at +11, the other heads at +10; the head's Ex-dividend date centred on a normal line above a 5px margin (+14, +14.25 at a ratio of 2) in a box one track wide from +20 (it runs 20 into the next track and stays on one line), the other heads at +10"
    phone: "a ≤767px window: the row at least 604px (774 at 568–767), scrolling sideways"
    rows: "every distribution of the source, newest first, no Show more"
    note: "{typography.body-dense} at leading 18px, {colors-financials.fin-ink-muted}, padding 0 20px 9px"
    blockGap: 48px
  financials-pager:
    size: "28px; 44px at a ≤767px window"
    rounded: "{rounded.md}"
    border: "1px solid {colors-financials.fin-rule-strong}"
    backgroundColor: "{colors-financials.fin-bg}"
    textColor: "{colors-financials.fin-ink}"
    icon: 18px
    shown: "only when the chart holds more than 7 columns (TradingView's filmstrip hasOverflow); 7 or fewer draw none and the plot takes their 2 × 36"
    placement: "8px beside the plot, 58.5px down: centred on the 145px band; at a ≤767px window a row 8px under the x labels, ‹ at the left edge and › at the right"
    names: "Earlier periods / Later periods"
    disabled: "aria-disabled at either end (keeps focus), {colors-financials.fin-ink-faint} at 45%, no hover; full strength while focused, so the ring reads"
  financials-pager-hover:
    backgroundColor: "{colors-financials.fin-fill}"
  financials-stacked-bar:
    width: "clamp(3px, pitch − gap, 116px), centred, no inset; gap financials-bar-spacing.columnGap on a desktop window, 24 / 16 at a ≤767 / ≤479 window"
    segments: "square marks in series order, series 1 at the bottom; values above zero only"
    outline: "clipPath rect from the stack top to 4px under the base, rx 2: only the top corners round"
    base: "on the zero value row with no gap, as every bar (137 on the large frame, TradingView's 129px pane)"
    axis: "bounded rule over the largest positive column total of every column held"
    fewColumns: "7 columns or fewer: no pagers, the plot takes their space, pitch = plot / count"
  financials-segment-block:
    title: "{typography.body-strong}, padding 0 20px"
    chart: "padding 5px 20px var(--fin-rhythm-spacing-5) (48; 40 under a 1374 area, 32 under 1214); legend 8px under the 162px band"
    table: "flush at x20; every fiscal year held, opened at the newest; drawn 4px thumb"
    gap: "var(--fin-rhythm-spacing-5) between blocks (48; 40 under a 1374 area, 32 under 1214); the first at the first-content top"
    palette: "series n takes viz-series-((n − 1) mod 19 + 1)"
    unavailable: "{typography.caption}, {colors-financials.fin-ink-muted}, 5px under the title"
  financials-donut-stack:
    size: 160px
    ring: 24px
    track: none
    offset: "26px under the card head; the chip legend 8px under the donut"
    arcs: "the newest period's values above zero, largest first, coloured by rank, exact shares (no minimum arc)"
  financials-external-link:
    textColor: "{colors-financials.fin-ink}"
    glyph: "18px, {colors-financials.fin-ink-muted}, 4px after the host, inside the link"
    hover: "host and glyph {colors-financials.fin-link}, no underline; the fund Home page's {colors-financials.fin-link-hover}"
    box: "Key facts' Website spans its cell (a block on the value line, 335.5 × 30 at a 1566 area, 411 × 28 at 451), so the whole cell is its hover; the fund Home page is shrink-wrapped with padding 2px and margin −2px (107 × 28 for ssga.com, 98.95 × 28 at the 16px value under a 702 area), the host, glyph and value line where they were"
    glyphTop: "Website 7 under its 30px line's top (6 on the 28px line); Home page 4 under the 24px value line's top at 16 and 18px alike"
    focus: "2px {colors.focus-ring} ring"
  financials-about:
    typography: "{typography.body-lg} at leading 24px"
    width: "by analysis area, TradingView's (re-measured 2026-11-08): the content's width under 958, 632 from 958, 592 from 1214, 664 from 1374, 828 from 1854, 1148 from 2494; a fund's description 664"
    collapsed: "max-height 72px, overflow hidden, no ellipsis"
    control: "Show more button, {typography.body-strong} in {colors-financials.fin-link} ({colors-financials.fin-fund-link} on a fund's About), absolute at line 3's end over a 50px fade in {colors-financials.fin-bg}; not rendered when the text fits"
  financials-about-expanded:
    control: "Show less, a static block 8px under the text"
  financials-series-chart:
    plot: "240px tall over a 28px time row; the chart (plot and axis) is its box floored to a whole and then an even px, lightweight charts' own size rule, so an odd box leaves its last px empty (710 of a 711 box at a 751 area, 712 of 712 at 752); the value axis as TradingView's lightweight chart sizes it: the widest of the first label, the last label and the badge's text, + 21, up to an even px (SPY's AUM 72, Fund Flows 46 and 54; re-measured 2026-11-08)"
    slots: "one per weekday of the range; an AUM point on its slot centre; a flow bar its slot less 1px, both edges floored"
    line: "2px {colors.chart-bull} when the range closes at or above where it opened, else {colors.chart-bear}"
    area: "the line colour from 30% at the plot top to 0 at its bottom"
    bars: "{colors.chart-bull} for an inflow, {colors.chart-bear} for an outflow, from zero; a zero day 1px; no rules, no zero line"
    valueAxis: "the range's extremes 1% inside the plot; steps {1, 2, 2.5, 4, 5} × 10^k, the smallest 30px apart; {typography.control-light} at 400 in {colors-financials.fin-series-axis-ink} (TradingView's canvas ink, the time labels' too: #000 light, #dbdbdb dark, re-measured 2026-11-08), compact without trailing zeros, 10px after the plot"
    timeAxis: "labels by weight (year, month, day), each at least 80px from every label placed; a label of a higher weight than the lowest shown is bold, 700 (TradingView's canvas 'bold 12px', re-measured 2026-11-08)"
    badge: "the last value, 17px tall from round(y) − 8 (round(2y) / 2 − 8.5 at a ratio of 2, its line box 16.5 there), {typography.control-light} untracked 10px from the plot edge and 6 before its end (the text rounded up + 16 wide), the line colour with {colors.chart-badge-ink}; the fill an SVG path square at the plot with 2px arcs at its two outer corners, which anti-aliases as TradingView's canvas roundRect does in GPU-raster Chrome (a border-radius does not); the value to two decimals with trailing zeros dropped ('166.5 B'); painted over the axis labels (none is left out) and clipped at the plot's top and bottom"
    lastPoint: "AUM only, while TradingView's AUM session is open when the chart loads (09:30–16:00 New York, Monday to Friday, no holiday list): a 3px-radius disc in the line colour at the last point, no ring; it stays while another point is hovered"
    ranges: "AUM 1M 3M 1Y 5Y ALL; Fund Flows 1M 3M 6M YTD 1Y; both open on 1M; no range is disabled; one row 24px under the chart that scrolls sideways with no scrollbar rather than wrap; a button is 40px, radius {rounded.md}, padding 0 16px inside a 1px border, 12px apart; it rests in {colors-financials.fin-ink} with a transparent border, and hovered or committed takes {colors-financials.fin-fill} as fill and border with {colors-financials.fin-ink-strong}, the committed one unchanged under the pointer"
  financials-series-hover:
    crosshair: "1px solid {colors-financials.fin-crosshair} at the hovered point's slot centre, over the bars"
    dot: "AUM only: 4.5px in the line colour, ringed 1.5px {colors-financials.fin-bg}"
  financials-series-tip:
    backgroundColor: "{colors-financials.fin-tooltip-bg}"
    textColor: "{colors-financials.fin-tooltip-ink}"
    rounded: "{rounded.sm}"
    shadow: "{colors-financials.fin-series-tip-shadow}"
    padding: "6px 12px"
    value: "{typography.control-light} at 600, leading 18px, tabular, compact to two decimals with trailing zeros dropped ('825.3 B', '802 B', '−8.2 B'), as TradingView's"
    date: "{typography.label-dense}, leading 14px, 4px under the value, {colors-financials.fin-series-tip-date}, dd MMM 'yy"
    placement: "12px right of the pointer and centred on it vertically; 12px left of it near the chart's right edge; clamped inside the chart"
  financials-holdings-note:
    typography: "{typography.body-dense} at leading 20px"
    textColor: "{colors-financials.fin-ink-muted}"
    placement: "16px under the last row of a holdings list cut at 1,000"
  # Financials at phone width (§ Financials view, Phone). A ≤767px window; TradingView's phone
  # pages measured 2026-10-19 at 390 (iPhone 13).
  financials-phone:
    breakpoint: "window ≤767px (@media (max-width: 767px)), not the analysis area"
    labelColumn: 200px
    pagers: "44 × 44, in a row 8px under the x labels; the plot takes the content width"
    groupedBars: "every grouped bar chart, large and card: column gap 24px (16 at ≤479) as padding, inset max(floor, slot / 22) with floor 1px (none at ≤479)"
    categoryBars: "Financial position analysis' bars abut at every width: no inset, cap 80"
    waterfall: "a ≤567px window: Revenue to profit conversion in five columns, Revenue, COGS, Gross profit, Expenses & adjustments (Net income − Gross profit), Net income"
    statementPills: "one row scrolling sideways under the window's edges (padding 4px 20px, margin −4px −20px, no scrollbar); the segment on its own row 16px under it, at the left"
    returns: "frozen 200px label column with {colors-financials.fin-seam}, then 6 × 144px periods (1,064); scrolls sideways"
    payoutHistory: "the row at least 604px (774 at 568–767), scrolling sideways; no frozen column; Ex-dividend date on one line in a box one track wide from +20"
    holdings: "by analysis area, not the window (financials-holdings, § Fund Profile): under 702, the phone included, a frozen 160px Symbol column (logo and ticker; the name visually hidden after a ticker), then three figure columns of at least 140; scrolls sideways with no scrollbar, the {colors-financials.fin-seam} seam once scrolled 5px"
    sunburst: "the 320 × 344 box at 200 × 215 (× 0.625); labels {typography.micro-cap} size on a 16px line, centre title {typography.control} size"
    exposure: "the sunburst first, the exposure list 32px under the 200px circle; loading: a 200px circle first"
    touchTargets: "Back to chart, the drawer's Metrics and the chart pagers 44 × 44"
---

# ProCharting Design System

> Source of truth for every visual decision in ProCharting. The app
> (`app/procharts`) may only ship what exists here first —
> see `design/WORKFLOW.md` for the flow and `design/gallery/index.html`
> for the drawn components.

## Overview

ProCharting is a **trading terminal**, not a marketing site: nearly every surface
is an instrument. The design language is a violet-midnight canvas carrying dense,
flat chrome, with a single electric-lime accent doing all "action/positive" work
and hot pink doing all "counter/negative" work. Ergonomics are TradingView-derived
(38px control bars, hairline-separated panes, hover-revealed affordances), but the
palette and voice are ProCharting's own.

**Key Characteristics:**

- **Four-step surface ladder, no shadows in the plane.** `{colors.surface-0}` →
  `{colors.surface-3}` encodes depth for everything docked in the layout. Real
  shadows exist only on floating layers (menus `{shadow-menu}`, modals
  `{shadow-modal}`).
- **One accent, used sparingly.** Lime `{colors.accent}` marks the selected tool,
  the active menu row, the focused input, the primary button, the live feed. It is
  never body-text color, never a background wash beyond `{colors.accent-soft}`.
- **Pink is the counterweight**, not a second brand color: sell, offline,
  destructive hovers.
- **Direction is color-coded everywhere**: lime up / pink down in dark theme;
  the light theme swaps to accessible green `#16846d` / crimson `#c84274` and
  a deep-violet accent `#422082` because lime fails contrast on white.
- **The chart canvas is the one exception**, and it is deliberate. Candles, volume
  bars, footprint and every other painted mark use TradingView's `#089981` /
  `#f23645` in **both** themes — traders read those two as up/down without
  thinking. Those values live in `PALETTES` (`app/procharts/app/page.tsx`), not in
  the tokens; `{colors.positive}` / `{colors.negative}` own everything *around* the
  canvas.
- **Density over air.** Core chrome text is 11–12px Rubik at heavy weights
  (620–720). Gaps are 2–8px. A 1px `{components.divider}` — not padding — is what
  separates command clusters.
- **Hover reveals, active commits.** Resting chrome is quiet (muted ink,
  near-transparent fills); hover lifts to `{colors.surface-2}`; the committed
  state is always `{colors.accent-soft}` + stronger ink, often with a 40% accent
  hairline.

## Colors

### Surfaces (dark, default)

- **Surface 0** (`{colors.surface-0}` — `#150f23`): App canvas, chart backdrop,
  input wells, code wells. The deepest layer; everything else sits on it.
- **Surface 1** (`{colors.surface-1}` — `#1f1633`): Chrome — top bar, side rails,
  widget-bar panels, menu/modal base (mixed 97% with black when floating).
- **Surface 2** (`{colors.surface-2}` — `#271d3e`): The universal hover fill.
- **Surface 3** (`{colors.surface-3}` — `#362d59`): Active/pressed fill, drag
  handles, strongest structural hairline color.
- **Surface Light** (`{colors.surface-light}` — `#ffffff`): Rare paper surface
  (print/export previews). Never mixed into terminal chrome.

### Hairlines

- **Border Subtle** (`{colors.border-subtle}`): Panel seams, bar borders, row
  dividers. The default line; it separates, it doesn't outline.
- **Border Strong** (`{colors.border-strong}`): Edges of floating chrome (menus,
  modals, inputs) and anything that must read as a discrete object.

### Ink

- **Text Strong** (`{colors.text-strong}` — `#fffaff`): Primary ink. Warm white,
  never pure `#fff`.
- **Text Muted** (`{colors.text-muted}` — `#bdb8c0`): Secondary ink, resting
  labels, captions. Chrome labels often sit between the two via
  `color-mix(… 84% …)` — resting controls are deliberately not full-strength.

### Accent & Semantic

- **Accent Lime** (`{colors.accent}` — `#c2ef4e`): THE action color. Selected
  tool, active row, focused border, primary button fill, live dot.
- **Accent Contrast** (`{colors.accent-contrast}` — `#150f23`): Ink on lime fills.
- **Accent Soft** (`{colors.accent-soft}`): 14% lime wash — selection fill and the
  3px focus/selection glow `{glow-accent}`.
- **Accent Pink** (`{colors.accent-pink}` — `#fa7faa`): Sell/offline/danger.
- **Focus Ring** (`{colors.focus-ring}` — `#9dc1f5`): Keyboard focus only. The
  only blue in the system — reserved so `:focus-visible` is unmistakable.
- **Warn** (`{colors.warn}` — `#fae07a`): Connecting/stale feed states only.

### Dense/ledger tones

`{colors.positive-dense}` · `{colors.negative-dense}` · `{colors.warn-dense}` are
the same three semantic roles at a second luminance, for **11px numerals on
`{colors.surface-1}` and on the `{colors.surface-2}` row-hover fill** — data
tables, metric tiles, ledger cells.

On dark they alias `{colors.positive}` / `{colors.negative}` / `{colors.warn}`
exactly; only the light theme re-tunes them (`#0f6f5d` / `#ad285b` / `#7a5a00`),
because the light base tones are built for large saturated marks on
`{colors.surface-0}` and fall under 4.5:1 at ledger size on paper.

They are **not new hues and not a third accent** — the two-accent rule is intact.
Status marks, dots and buttons keep the base tones; only dense type reaches for
the `-dense` sibling. Candles answer to `PALETTES`, not to either.

### Light theme

Same token names, different values (see `colors-light` frontmatter). Rules that
change with polarity: accent becomes deep violet `#422082` (lime fails on white);
positive/negative become `#16846d`/`#c84274`, with the `-dense` siblings one step
darker again for ledger type; everything else is a straight surface/ink inversion.
Components never reference raw hex, so they inherit the swap for free.

## Typography

The scale is the **Sentry** design analysis (`getdesign.md/sentry`), adapted to
terminal density. Every value below is a token in `design/tokens.css` as
`--type-<role>-{size,weight,leading,tracking}` — never write a literal.

### Font Family

- **UI tier — Rubik.** Every label, button, menu, panel, dialog. Loaded through
  `next/font/local` from bundled assets in `app/layout.tsx`; fallback `-apple-system, system-ui`.
  Exception: the Financials view and its Metrics menu use TradingView's system stack,
  `typography-financials.fin-font` (§ Financials view, Type).
- **Display tier — Rubik.** Sentry pairs its own proprietary display sans with
  Rubik; lacking that face, the display tier rides Rubik at 700.
- **Mono tier — Monaco → Menlo → Ubuntu Mono → Geist Mono.** Sentry's stack,
  with Geist Mono appended as the cross-platform net (Monaco and Menlo are
  Apple-only; without the fallback, Windows drops to Courier and the price
  columns lose their alignment). Prices, OHLC readouts, ProScript, shortcuts.

### The two hard rules

1. **Weights are 400, 500, 600 or 700. Nothing else.** The pre-Sentry system
   used 17 weights including 620/650/720/860 and justified them as "optical
   tuning"; they were noise. Four weights carry the whole hierarchy.
2. **Sizes are whole pixels.** Fractional sizes (10.4px, 12.5px) land glyph
   stems on half-pixels and render visibly soft. The ladder is
   10 · 11 · 12 · 13 · 14 · 15 · 16 · 20 · 24 · 27 · 30 · 60 · 88.

### Hierarchy

Sentry verbatim — marketing surfaces, dialogs, onboarding:

| Token | Size | Weight | Leading | Tracking | Use |
|---|---|---|---|---|---|
| `{typography.display-hero}` | clamp(44–88px) | 700 | 1.2 | 0 | Landing hero |
| `{typography.display-large}` | 60px | 500 | 1.1 | 0 | Section hero |
| `{typography.heading-xl}` | 30px | 500 | 1.2 | 0 | Page title |
| `{typography.heading-lg}` | 27px | 500 | 1.25 | 0 | Major section |
| `{typography.heading-md}` | 24px | 500 | 1.25 | 0 | Sub-section |
| `{typography.heading-sm}` | 20px | 600 | 1.25 | 0 | Dialog headline |
| `{typography.body-lg}` | 16px | 400 | 1.6 | 0 | Long-form copy |
| `{typography.body-strong}` | 16px | 600 | 1.5 | 0 | Panel/dialog title, symbol name |
| `{typography.body-md}` | 16px | 500 | 1.5 | 0 | Emphasised copy |
| `{typography.eyebrow}` | 15px | 500 | 1.4 | 0 | Lead-in above a heading |
| `{typography.button-cap}` | 14px | 700 | 1.14 | 0.2px | Primary CTA |
| `{typography.button-cap-light}` | 14px | 500 | 1.29 | 0.2px | Secondary CTA |
| `{typography.caption}` | 14px | 400 | 1.43 | 0 | Helper text, footnote |
| `{typography.code}` | 16px | 400 | 1.5 | 0 | Code block (mono) |
| `{typography.code-strong}` | 16px | 700 | 1.5 | 0 | Emphasised code (mono) |
| `{typography.micro-cap}` | 10px | 600 | 1.8 | 0.25px caps | Eyebrows, badges, status caps |

Dense terminal tier — the chrome. Sentry jumps 14px → 10px with nothing
between, and toolbars, legends and scale labels live exactly in that gap. These
are derived with Sentry's grammar: weights from its four, tracking from its
0 / 0.2px / 0.25px set, leadings from its 1.14 / 1.29 / 1.43 ratios.

| Token | Size | Weight | Leading | Tracking | Use |
|---|---|---|---|---|---|
| `{typography.input}` | 14px | 500 | 1.29 | 0 | Text inputs, search fields |
| `{typography.body-dense}` | 13px | 400 | 1.43 | 0 | Dialog body, list rows, descriptions |
| `{typography.body-dense-strong}` | 13px | 600 | 1.43 | 0 | Row titles, emphasised cells |
| `{typography.control}` | 12px | 700 | 1.17 | 0.2px | Toolbar buttons, menu labels, tabs |
| `{typography.control-light}` | 12px | 500 | 1.33 | 0.2px | Quiet chrome, inline meta |
| `{typography.price-mono}` | 12px | 500 | 1.2 | 0 | Prices, OHLC, deltas (mono) |
| `{typography.label-dense}` | 11px | 500 | 1.36 | 0 | Legends, scale labels, table cells |
| `{typography.mono-dense}` | 11px | 500 | 1.2 | 0 | Dense numeric cells (mono) |

Workbench-only roles — the three sizes the reading tier needs that nothing above
provides. See § Two densities for when they apply.

| Token | Size | Weight | Leading | Tracking | Use |
|---|---|---|---|---|---|
| `{typography.cell-label}` | 14px | 600 | 1.29 | 0 | Metric tile label (the 14px slot had 400/500/700, no 600) |
| `{typography.title-sm}` | 18px | 600 | 1.33 | 0 | Financials read surface: fund stat value, settled-fact title, fund About (at 400) |
| `{typography.mono-cell}` | 13px | 500 | 1.23 | 0 | Workbench numeric cell (mono) |
| `{typography.eyebrow-cap}` | 12px | 600 | 1.33 | 0.25px caps | Section eyebrow at workbench density |

### Two densities

**The dense tier has two settings, and the surface picks one.** A chart is
*glanced at* — its chrome floats over the price action and must not compete with
it, so it runs 10/11/12. A workbench is *read* — it is a page, and a page at
chart-chrome density is a page nobody can read. It runs one to three rungs up.

| Role | Canvas (chart chrome) | Workbench (a page you read) |
|---|---|---|
| Table cell, mono numeric | 11 / 500 | **13 / 500** `{typography.mono-cell}` |
| Table header | 10 / 600 caps | **13 / 700 sentence** |
| Metric tile label | 10 / 600 caps | **14 / 600 sentence** `{typography.cell-label}` |
| Rail field, input, tab, meta | 11–12 | **13** (`body-dense-strong` size) |
| Section eyebrow | 10 / 600 caps | **12 / 600 caps** `{typography.eyebrow-cap}` |
| Metric value / page title | 16 / 20 | 16 / 20 — same |

**Floor: nothing on a workbench drops below 12px, and 12px is caps-eyebrows only.**

This is not a preference. Measured off TradingView's own full-page read-surfaces
on 2026-08-08: their stock screener runs table cells at **14/400** and headers at
**14/700 sentence case** in 41px rows; their symbol financials run metric tile
labels at **14/600**, values at 18/400, secondary rows at 13px. Across both pages
11px appears only on mini-chart axis labels. Their 11px tier is canvas chrome, and
so is ours — the difference is that they never let a *page* inherit it.

Our numeric cells land at 13px rather than TradingView's 14px because ours are
mono ("numbers are mono" is a hard rule here and not there): mono runs ~8% wider
per glyph, so 13px mono ≈ 14px proportional in measure and the columns hold.

Caps are dropped on table headers and metric tile labels. This is forced by the
size, not a second opinion — uppercase at 0.25px tracking runs ~35% wider than the
10px caps it replaces and overflows a four-column metric grid, and
`{typography.micro-cap}` is scoped to "eyebrows, badges, status caps" anyway. A
column header is not one of those.

**How it is applied:** the workbench root restates the three canvas `-size` tokens
as its own setting — nothing else in the page CSS changes, and no rule has to know
which density it is in. In the app that root is `.page` in
`app/backtester/backtester.module.css`; in the gallery it is `.pc-wb` /
`.pc-density-wb` in `preview.css`. Scoping it to the root rather than changing the
tokens globally is what keeps the chart at `/` on the canvas setting it was
pixel-matched to TradingView with — and it is also how the workbench re-types the
components it borrows from the inline lab on `/` without editing that shared
module.

`/scanner` is still on the canvas setting and will read small until it gets the
same pass.

### Principles

- **12px/700 is the voice of the chrome.** Toolbar triggers, menu items and tabs
  all speak `{typography.control}`; do not lighten it below 700 or it dissolves
  against the midnight canvas. Its 0.2px tracking is what keeps Rubik legible at
  that size on a dark ground.
- **Numbers are mono.** Any value that updates live (price, %, OHLC, PnL) renders
  in `{typography.price-mono}` so columns don't jitter.
- **Caps are rare.** Only `{typography.micro-cap}` runs uppercase (0.25px
  tracking): section eyebrows, tiny status badges. Buttons are sentence case —
  this is a terminal, not a console brand.
- **Leading is a token, not a guess.** Every role carries a `-leading`. A bare
  `line-height` in app CSS is a defect; it is how the old system accumulated 21
  different values.

### Deviations from the published Sentry spec

Deliberate. Do not "fix" these back:

1. **The 11/12/13px dense tier is ours.** Sentry has no equivalent; a trading
   terminal cannot render chrome at 16px.
2. **`body-lg` leading is 1.6, not Sentry's 2.0.** 2.0 is a marketing-page
   measure and strands list rows at terminal density.
3. **`display-hero` clamps** `clamp(44px, 7.5vw, 88px)` instead of a fixed 88px,
   so it reaches Sentry's size on desktop without overflowing a narrow pane.

## Layout

### Spacing

Base-2 micro grid: `{spacing.s1}` 2 · `{spacing.s2}` 4 · `{spacing.s3}` 6 ·
`{spacing.s4}` 8 · `{spacing.s5}` 10 · `{spacing.s6}` 12 · `{spacing.s7}` 16 ·
`{spacing.s8}` 20 · `{spacing.s9}` 24.

- **Bars**: 38px min-height, `5px 8px` padding, 0-gap clusters split by
  `{components.divider}` (1px × 24px, 3px side margins).
- **Menus**: 5px outer padding, 2px row gap, 38px rows padded `6px 8px`.
- **Dialogs**: 16–20px body padding; headers `12px 16px` with a
  `{colors.border-subtle}` bottom hairline.
- **Panels (widget bar)**: 8–12px padding, 1px seams, no outer margins.

### Grid & Chrome anatomy

Fixed chrome frames an elastic center: top command bar (`{frame.topbar-height}`,
38px) · left drawing rail (`{frame.rail-width}`, 52px) · right widget bar (TradingView's
column, 350px with a page open: a 4px resize gutter, the 302px pages box whose left border sits
on the gutter's last pixel, and the 45px icon rail; § Panels) · bottom scale/status strip. The chart pane absorbs all
remaining space. Floating layers anchor to their trigger with 6px offset
(`top: calc(100% + 6px)`).

The two frame constants are tokens (`--chart-topbar-height`, `--chart-rail-width`),
not repeated numbers: the bar height is also the offset every viewport-clamped menu
measures from, and the rail width is what the legends clamp against. Change the
frame in one place or it drifts.

### Whitespace Philosophy

Whitespace is data room. Chrome earns its pixels: if a control can be 8px
narrower, it should be. Air belongs inside dialogs and empty states, never inside
bars. When something feels cramped, remove an element before adding padding.

## Elevation & Depth

| Level | Treatment | Use |
|---|---|---|
| 0 | Flat, hairline seams | All docked chrome: bars, rails, panels |
| 1 | Surface ladder step (0→1→2→3) | Hover/active inside docked chrome |
| 2 | `{shadow-menu}` + `{colors.border-strong}` | Dropdowns, context menus, tooltips |
| 3 | `{shadow-modal}` + `{colors.border-strong}` | Dialogs, command palettes |

Both floating shadows carry a faint 1px lime ring (8–9% accent) — the brand's
"powered edge". No other glow effects exist; specifically, nothing in the chart
plane ever casts a shadow.

Exception: the Watchlist menu is level 2 but takes `{colors-widgetbar.wb-menu-shadow}`
(0 2px 4px) and no border, because it matches TradingView's widget-bar menu, whose
measured shadow is that tight.

**Controls inside a chart pane** (`price-scale-gear`, `session-switch`) sit at z-index 30:
over the pane's own chrome (the active-cell border at 20, the pane controls at 28) and under
everything that floats over a pane: the floating drawing toolbar (38), the widget bar (40), and
the phone widget drawer, the content-tool overlay and the modal backdrops (60). Their menus are
portalled into the terminal (73, flyouts 74), so a button never needs a higher layer to show its
menu. At 72, kept from when the gear's menu was nested in it, the gear painted over the drawer,
the overlay and the replay dialogs' backdrop and took clicks and taps through them.

## Shapes

| Token | Value | Use |
|---|---|---|
| `{rounded.xs}` | 4px | Check squares, color swatches, micro chips |
| `{rounded.sm}` | 6px | Inputs in dense rows, list rows, buy/sell buttons |
| `{rounded.md}` | 8px | Buttons, menus, modals, panels — the default |
| `{rounded.pill}` | 999px | Timeframe chips, tag pills, toggles |
| `{rounded.circle}` | 50% | Status dots, avatar, icon-only round buttons |

7px/5px radii found in legacy CSS are drift — normalize to this scale when
touching those components.

The Financials view keeps TradingView's radii where they fall off this scale (re-measured
2026-10-27 and 2026-10-31): the Metrics menu's 10, the "No dividends" quiet card's 12
(`{rounded-financials.fin-radius-card}`) and the segment thumb's 5 (`{rounded.md}` − 3,
concentric in its 3px track). Its 34px pills are `{rounded.pill}`, which a 34px box clamps to
TradingView's 17.

**The Financials view's frame rounds one corner.** This is the exception to "docked chrome is
square". The frame's top-right corner is `{rounded.xs}` (`0 4px 0 0`) where it meets the widget
bar's gutter, as TradingView's view container is (re-measured 2026-10-31 at windows 700, 1000 and
1916, and in dark at 1916). The header overlay carries the frame's top, so it carries the corner
too. At phone width the corner meets the window edge with no gutter beside it, so it is square.
TradingView's container is square at its top-left corner, which meets the window's left edge.

## Components

> States live as sibling entries in frontmatter (`-hover`, `-active`,
> `-focused`). Every component below is drawn in `design/gallery/` — that
> rendering is the acceptance reference.

### Buttons

**`button-toolbar`** — the workhorse of all chrome bars.
- Resting: 18% `{colors.surface-1}` fill (near-transparent), transparent 1px
  border, ink mixed 84% muted→strong, `{typography.control}`, `{rounded.md}`,
  38px min-height, `0 8px` padding, 7px icon-gap.
- `-hover`: fill `{colors.surface-2}`, ink `{colors.text-strong}`.
- `-active` (tool engaged / menu open): fill `{colors.accent-soft}`, 40% accent
  hairline, strong ink.
- Transitions: background/color/border/shadow/transform at `{--motion-ui}` 160ms.

**`chart-history-control`** — the TradingView-matched Undo/Redo pair in the chart
command bar.
- Two adjacent, borderless 38×38 controls with `{rounded.xs}` corners; each uses a
  mirrored 28×28 long-return arrow at 1.5px stroke. There is no enclosing pill,
  divider, selected state, or permanent fill: these are momentary commands.
- Resting ink is `{colors.text-strong}`. Hover is a quiet 7% strong-ink wash;
  keyboard focus keeps that wash and adds an inset 2px, 62%-accent outline.
- Disabled retains the same ink at **50% opacity** and leaves the tab order. This
  reference-specific half-strength state intentionally overrides the system's
  general 45% disabled rule because the product brief requires TradingView parity.
- Accessible names and browser tooltips are contextual (`Undo create trendline`,
  `Redo change chart settings`); the clean state falls back to `Undo` / `Redo`.

**`button-primary`** — one per surface: dialog confirm, order submit.
- Lime fill, `{colors.accent-contrast}` ink, `{rounded.md}`, 32px, `0 14px`.
- Hover: 92% lime mix (slightly deeper); pressed: translateY(0.5px), no shadow.

**`button-danger`** — the commit on a **destructive confirm**, and nowhere else.
`button-primary`'s geometry with the counter-accent fill: `{colors.negative}`,
`{colors.surface-0}` ink (white in the light theme), `{rounded.md}`, 32px,
`0 14px`; hover 92% negative mix. It exists so a yes that destroys something and a
yes that builds something are never the same colour in the same corner of the same
shell — a lime button in the footer's commit slot is answered by muscle memory. The
one-commit-per-surface rule still holds: it *replaces* `button-primary` there, and
`button-ghost` keeps the cancel.

**`button-ghost`** — secondary dialog action. Transparent fill,
`{colors.border-strong}` hairline, muted ink; hover lifts ink + border to accent.

**`button-buy` / `button-sell`** — paired order buttons; positive/negative fills,
dark ink on both (light theme: white ink), `{rounded.sm}`, equal widths.

**`button-disabled`** — any variant at 45% opacity, pointer-events none. No
grey remap; opacity keeps polarity intact.

### Menus (`menu`, `menu-item`)

Floating dropdowns and context menus.
- Shell: 97% black-mixed `{colors.surface-1}`, `{colors.border-strong}` hairline,
  `{rounded.md}`, `{shadow-menu}`, 5px padding, 2px row grid, min-width 198px,
  max-height `min(360px, 100vh−112px)` with thin scrollbar.
- Rows: 38px, `{rounded.md}`, ink strong; hover/focus `{colors.surface-2}`;
  active row `{colors.accent-soft}` with lime check square (`{rounded.xs}`,
  accent fill, contrast tick).
- Right-aligned shortcut hints in `{typography.price-mono}` muted.
- Section separators: 1px `{colors.border-subtle}` with 4px block margins.

**Layout setup** — drawn in `gallery/components/menus.html#layout-setup` and
reviewed with Playwright in dark and light themes against the September 8
recording. The panel inherits the shared `header-panel` 96% black-mixed
`{colors.surface-1}` background and `{colors.text-strong}` ink. It must not
override those with the invariant paper surface or fixed dark ink. Existing
geometry, placement, and shadow stay unchanged. The compact gallery isolates
the panel contents: transparent resting choices, surface-2 hover/focus,
accent-selected choices with accent-contrast ink, and sync switches using
surface-2 off / accent on with a surface-light thumb. This palette repair
preserves the existing selection and focus behavior; it introduces no tokens.

**SNR plot styles** — drawn in `gallery/components/menus.html#snr-plot-style-menu`,
reviewed against the supplied recording at 27 seconds in both themes. Each existing
35px style trigger displays its selected 22px glyph. Hover uses surface-2, expanded
uses accent-soft and a 40% accent border, focus uses a 2px focus-ring, and disabled
plots retain 45% opacity. The 256px menu inherits the shell and 38px row recipe;
its background uses surface-1 and height is capped at min(502px, viewport minus 16px) so the complete menu fits
on desktop and scrolls on compact screens. Anchor 6px below the trigger and clamp
to an 8px viewport inset, above the dialog's scrolling body.

Price line appears first, with an independent 32×18px pill switch on the right
(14px surface-0 thumb; border-strong track, accent when checked), then a separator.
Radio choices follow the video's order: Line, Line with breaks, Step line, Step
line with breaks, Step line with diamonds, Histogram, Cross, Area, Area with breaks,
Columns and Circles. Glyphs replace the selected check column; active rows use
accent-soft, hovered rows surface-2, and keyboard focus an inset 2px focus-ring.
Line and Price line off remain defaults. Each of the six SNR rows owns its choice.
Arrow keys/Home/End navigate; selecting a style or Escape closes the menu and
returns focus to its trigger; toggling Price line keeps it open. Existing
Ok/Cancel/Defaults save, restore or reset these settings with the color/visibility
settings. No new design tokens are introduced.

**Manage layouts: browser import and sync recovery** — drawn in
`gallery/components/menus.html#account-layout-sync`, reusing the menu shell,
existing `header-menu-row` / `.stacked` dimensions, and `header-panel-status`.
Plain header rows have a 32px minimum height and `0 8px` padding. Stacked rows
have a 52px minimum height, a 2px label/description gap, and left-aligned copy.
Descriptions and status use muted `{typography.label-dense}` text. Hover uses
`{colors.surface-2}`; keyboard focus adds the inset 2px `{colors.focus-ring}`.
Pending actions use the existing 45% disabled opacity. These are commands, so
they have no committed/selected state.

- When browser layouts are available, show **Import browser layouts** with the
  description **Copy layouts saved in this browser to this account**. It is an
  explicit copy action into the signed-in account, never an automatic import.
  Invalid browser snapshots show **Could not import browser layouts. Please try
  again.** and preserve the account library; the import action remains available.
- A failed deletion shows **Could not delete layout. Please try again.** in the
  existing status area. Keep the saved row and its existing Remove action until
  deletion succeeds; the user can retry that action after a failure.
- A failed account read shows **Could not load account layouts. Please try
  again.** A failed upload shows **Could not save account layouts. Please try
  again.** Show the plain **Retry sync** action for these load/save failures.
  Keep the menu usable; a loading retry clears the failure prompt until its result arrives.

The gallery was compared with the existing menu reference in both themes using
Playwright. This behavior adds no tokens or new app component styling.

**`menu-item -locked`** — an account-only row shown to a signed-out visitor
(every timeframe except 1D, for example).
- Keeps the full resting row skin; label and hint drop to **45% opacity**, the
  check square is `visibility: hidden` (space reserved so rows stay aligned),
  and a 12px lock glyph sits at the row end in `{colors.text-muted}`.
- Hover behaves normally — `{colors.surface-2}` fill — and the lock turns
  `{colors.accent}`, because the row **is** clickable: the click opens the
  sign-in dialog.
- Locked is not disabled. Never reach for `button-disabled` /
  `pointer-events: none` here; that would swallow the prompt.

**`menu-item -unavailable`** — drawn in
`gallery/components/menus.html#menu-item-unavailable`. The mirror of `-locked`, for a
row the user cannot pick **right now** because of other chart state rather than their
account (Session volume profile above 1D, for example, where a bar spans several
sessions).
- Copy and any leading glyph drop to the same **45% opacity** as locked, and the
  check square is `visibility: hidden` so rows stay aligned.
- The row is **inert**: no hover or focus fill, `cursor: default`, and
  `aria-disabled="true"`. Locked is a door the click opens; this one has nothing
  behind it, so there is no prompt to swallow.
- **No trailing glyph.** A lock would promise a sign-in that would not help.
- The **reason replaces the row's description** — it reads without a hover, and the
  same string is the `title`. Never leave the reason in a tooltip alone.
- Still focusable. Never `pointer-events: none`: a keyboard user has to be able to
  reach the row and meet the same explanation.

**`button-toolbar -locked`** — same idea on a trigger (the Indicators button).
Resting skin unchanged, label at 45%, trailing lock glyph muted → accent on
hover.

### Modal (`modal`)

Dialog shell for pickers, settings, auth.
- Same skin as menu but `{shadow-modal}`; header `{typography.body-strong}` with close
  icon-button; body 16–20px padding; footer right-aligned
  `button-ghost` + `button-primary` pair.
- Backdrop: `{colors.scrim}` (`rgba(0,0,0,0.5)`, identical in both polarities —
  tinting it with a surface token washes light dialogs out); dialog centers, `min(520px, calc(100vw−32px))`.
- **Filter row** — the band under a picker's search input when its list can be
  scoped (the Backtester universe selector). One labelled group per filter axis,
  stacked, `{spacing.s5}` apart, each `{typography.micro-cap}` label in a shared
  `max-content` column so every group's controls align on one left edge at any
  type density (the workbench runs micro-cap two rungs up). Seam below is
  `{colors.border-subtle}`, same as the search band above it. Below 680px the
  label column goes: each label stacks over its group, and the error and hint
  lines join that one column.
- **Axis whose answer is a choice** — plain `chip` / `chip-selected` toggles:
  single-select inside a group, composing across groups, and clicking the
  selected chip clears the axis, so there is no separate "All" chip; cleared
  *is* the rest state.
- **Axis whose answer is a number** — the screener's Manual setup anatomy, so
  the two surfaces read alike: one bordered `editor-field` per part
  (`{colors.border-subtle}` hairline, `{rounded.sm}`, 3px 8px 4px), each
  stacking a `{typography.micro-cap}` label over a chrome-less control that
  inherits the field's type. A **Condition** select carries the comparison
  wording verbatim — Greater than · Greater than or equal · Less than · Less
  than or equal · Equal to · Between — and **Value** takes the number; Between
  relabels it **From** and reveals a **To** sibling. Focus tints the field
  border to 55% `{colors.accent}` rather than drawing a ring, because the parts
  sit shoulder to shoulder. A muted `{typography.label-dense}` hint under the
  row states the K/M/B/T grammar, and a `chip` clears the axis once either
  visible bound holds text.
- **A typed number must parse** (`scanner-filter-value-invalid`,
  `gallery/components/dialogs.html#universe-cap-validation`). Value, From and To
  are read with the screener's grammar. Text it cannot read (`1C`, `5%`, `$100`)
  stays as typed, and the field border turns `{colors.negative}`. It stays red
  while focused, so the rule comes after the focus tint. One alert line in the
  hint's column, above the hint, names the bound: "Value must be a number.",
  "From must be a number." or "To must be a number.". The picker has no Apply,
  so the screen is held instead. No request is sent, the list is empty, Add all
  is hidden, the "No matches" empty state is not shown, and the scope line reads
  "Market cap not applied. Nothing is screened until it is a number." The cap is
  never dropped while the other axes are screened, and a valid From is never
  screened alone when To cannot be read. An empty bound is only incomplete: the
  axis is not applied and nothing turns red. A To left over from Between is
  ignored by every other condition.
- **Quantities write themselves compactly** (`scanner-filter-value-compact`). On
  blur, a plain number of a thousand or more becomes its exact K/M/B/T form:
  `1000000000` reads `1B`. The number is unchanged, so the rewrite does not
  re-screen, clear the list or drop an Add all notice.

### Brand logo (`brand-logo`)

Drawn in `gallery/components/brand-logo.html`; the owner chose it from three options on
2026-12-02. The mark is a rounded tile in `{colors.accent}` holding a V whose right arm stands
higher than the left, in `{colors.accent-contrast}`. The wordmark reads TradingVoo in Rubik 700:
"Trading" in `{colors.text-strong}`, "Voo" in `{colors.accent}`. The theme swaps the values, so
the tile is lime in dark and violet in light. The wordmark is outlined to paths from
`app/fonts/rubik-variable.woff2`, so it needs no font at render time.

- `BrandLogo` draws the lockup inline, so it reads the theme's tokens. Each surface gives it a
  box and the lockup is contained in it, centered, never stretched.
- `BrandMark` draws the tile alone where the wordmark does not fit (auth pages, 30px).
- One-color uses: `public/tradingvoo_logo_mask.svg` as a CSS mask (the account menu, the chart
  badge's gloss sweep). Its V is knocked out so the letter stays visible in one ink.
- `favicon.ico` is the tile in dark-theme values at 16, 32 and 48.
- The native app's `brand` icon is the same tile on the 24 grid with the V knocked out.
- The admin console is single-theme with its own palette, so there the tile is
  `{colors-admin.admin-green}`, its V `{colors-admin.admin-bg}` and "Trading"
  `{colors-admin.admin-ink}`.
- No glow or drop shadow around the logo. The mark must not be redrawn as a "TV" monogram.

### Account menu and mobile sign-in (`account-surface`)

Drawn in `gallery/components/account-menu.html`, reviewed against the supplied
TradingView mobile recording. The TradingVoo lockup (`brand-logo`) keeps its 712:130
aspect ratio inside a 178 x 44px box and renders as a `text-strong` monochrome mask.
The GitHub mark uses the same token and its existing asset as an 18px mask inside
a 22px box. Both marks remain legible in either theme without changing shared
branding or other authentication dialogs.

- **Menu is always available.** At <=767px, the bottom navigation contains
  Watchlist, Chart, Explore, Community, and Menu in five equal columns. It reserves
  56px plus the bottom safe area and uses 22px icons with `label-dense` labels.
  Chart is the initial selected destination. Existing destinations retain their
  current availability; a navigation label does not promise a new product feature.
- **Guests see the welcome chooser.** Back sits at the top left. A centered brand
  and `heading-sm` welcome precede Google and GitHub rows, then the muted
  "or sign in with" divider and Email row. Rows are 48px tall with 16px side
  padding, 12px icon gap, and 8px radius; the provider stack has a 16px gap.
- **Registration stays at the bottom.** The footer has a subtle top hairline,
  64px minimum height plus the safe area, and a 44px Sign up target. The body can
  scroll in short viewports without making Back or the footer unreachable.
- **Authentication is shared with the website.** Email, Sign up, and password
  recovery reuse the existing form, Supabase client, callbacks, and session.
  Provider choices remain limited to those already supported by this project.
- **Signed-in users see their account.** A 44px avatar sits beside the account
  name and muted subtitle, followed by 48px Chart settings, Help center, and
  Log out rows. Logout errors follow the shared client's actual session state.
  If the session remains, the account menu shows the error in `negative` caption
  text. If the auth client already removed the local session, the guest chooser
  explains: "You are logged out on this device. Other sessions could not be signed
  out." The interface must not imply that remote session revocation succeeded.
- **The account menu uses a modal dialog.** Mobile fills `100dvh`; desktop is
  capped at 402px. Native dialog semantics contain keyboard focus, support Escape,
  and return focus to the trigger. This full-screen account route is distinct
  from the chart's anchored command dropdowns.
- **States use the shared grammar.** Hover fills `surface-2`, active fills
  `accent-soft` with a 40% accent hairline, focus has a 2px `focus-ring` outline,
  and disabled or busy actions have 45% opacity. Gallery forces each state
  statically and supports both themes through its normal theme toggle.

### Auth gate (`auth-gate`)

Whole-page wall for account-only routes (Screener, Backtester). The free tier is
the 1D chart plus drawing; everything else lands here.
- **Behind**: the real page stays mounted and rendered, `blur(6px)
  saturate(0.7)`, `inert` + `aria-hidden`. Showing the product is the pitch.
- **Veil**: 62% `{colors.surface-0}` over the blur, fills the viewport.
- **Card**: menu/modal skin — 97% black-mixed `{colors.surface-1}`,
  `{colors.border-strong}` hairline, `{rounded.md}`, `{shadow-modal}` — centred,
  `min(380px, 100%)`, 24px padding, 14px stack gap, centred text.
- **Mark**: 44px `{rounded.circle}` in `{colors.accent-soft}` with a 40% accent
  hairline and an accent lock glyph.
- **Copy**: `{typography.heading-sm}` title naming the feature ("Sign in to use
  the Screener"), muted `{typography.body-dense}` sub-line listing what an
  account unlocks.
- **Actions**: `button-primary` **Log in** + `button-ghost` **Sign up** (a gate
  is hit far more often by returning users than by new ones), with a quiet
  `{typography.label-dense}` muted "← Back to chart" link beneath.
- Renders **nothing** until the auth session has resolved — a signed-in reload
  must never flash the wall.
- **The gate takes the gated page's theme.** On `/scanner` that is the chart's
  theme; on `/backtester` it is light, matching that page's chrome.

### Inputs (`text-input`, search rows)

- Well: `{colors.surface-0}` fill, `{colors.border-strong}` hairline,
  `{rounded.md}`, 32px min-height, `0 9px` padding, `{typography.input}`.
- `-focused`: border `{colors.accent}` + `{glow-accent}` 3px wash. Keyboard
  `:focus-visible` on non-text controls uses `{colors.focus-ring}` instead.
- Search rows (symbol search, indicator picker): input stretches full row inside
  a `{colors.border-subtle}`-bottomed header band.
- Selects share the input skin. Number fields carry no arrows: no native spinner, no
  chevron or ± stepper.
- **`number-input`** (`components/ui/number-input.tsx`) is the one field for every number
  setting: indicator inputs, drawing settings, chart alert values, backtester Max bars. It
  wears its context's well. While focused it keeps exactly what is typed, so deleting every
  digit leaves the field empty instead of snapping to 1, and a lone minus stays. Each number
  the field accepts applies as it is typed. Blur or Enter ends the edit: a rejected number
  applies clamped to min/max when the bound is accepted, and a field left empty shows the value
  still applied, unless empty means something there (a chart alert value applies "no value",
  the trend-line lengths apply 0 = Auto). Keyboard ArrowUp/ArrowDown still steps. Scanner
  value wells stay text fields because they read K/M/B/T, dates and words; they follow the same
  two rules (empty stays empty, no arrows).

### Chips & Status

**`chip`** — pill tags (timeframes, categories): `{colors.surface-2}` fill,
`{typography.label-dense}` muted; `-selected` flips to `{colors.accent-soft}` +
strong ink + 40% accent hairline.

**`status-dot`** — 8px circle + 3px 16% halo of its own color. Live =
`{colors.positive}`, connecting = `{colors.warn}`, offline = `{colors.negative}`.

### Legends (`legend-row`)

Floating readouts pinned top-left of panes (58px from left in-app).
- Row: 72%-opaque `{colors.surface-1}` blur-less pill-ish bar, `{rounded.sm}`,
  `3px 6px` padding, `{typography.label-dense}`.
- OHLC values in `{typography.price-mono}` colored by direction
  (`{colors.positive}`/`{colors.negative}`).
- Hover reveals icon micro-buttons (eye, settings, ⋯) as 20px `{rounded.xs}`
  ghosts.

**On a touch pointer the row carries one always-visible action.** `(hover: none)` is
every phone and every tablet, and there a hover-revealed cluster is not a smaller
affordance — it is no affordance at all: the eye, settings, remove and ⋯ buttons could
never be reached by a finger on any screen size. Under that query the row keeps a single
28px `⋯` at its trailing edge, `{colors.accent-soft}` while its panel is open, and
**Settings**, **Hide/Show** and **Remove** join Duplicate / Move up / Move down / favorites
inside that panel — so nothing the hover cluster held costs more than two taps. The row
grows to 32px — exactly the 28px target plus its insets — to carry it. **The panel floats
above the chart's own chrome**, at the same tier as the legend's right-click menu: a menu
that stops at the pane it was opened from is not a menu, and the pane divider sliced a hole
through the middle of the first one that tried.

**A row is clamped to the plot and ellipsizes; it never runs under the price scale.** Only
the content zone (title + values) is elastic — the action never shrinks and never scrolls
away. Values that do not fit end in an ellipsis and are read in full in the Data Window;
a row that pushes past the plot takes its actions off-screen with it, which is the defect
this replaces. At phone width (≤767px) the inputs also drop out of the title —
`Auto TL 5 750 3 3 0.35 ATR` becomes `Auto TL` — the same trade the command bar makes when
its labels drop to glyphs. Tablets keep them.

**The indicator stack fits its pane, or it minimizes.** Rows stack at a 29px pitch under
the status line and are bounded by the pane they sit in, never by a fixed height — a
constant cap ends up slicing a row in half on a screen with room for twice as many. When
even the pane cannot hold every row, the stack starts *minimized* behind the chevron beside
the brand badge rather than showing a clipped list; the chevron reopens it and it scrolls
from there, and any explicit click outranks the automatic choice from then on. Rows have no
fill of their own until hover, so a tall stack reads as text over the chart, which is what
lets it claim the height in the first place.

### Chart navigation bar (`chart-navigation-controls`)

Five 26px buttons centred near the bottom of each price pane, in three groups split by
16px dividers: Zoom out and Zoom in, Scroll to the left and Scroll to the right, Reset
chart view. The bar is floating chrome: 5px radius, a `{colors.surface-1}` /
`{colors.surface-0}` mix, a hairline and a soft shadow. Its bottom edge sits 32px above the
time scale's top edge, TradingView's spot: it clears the time scale and the earnings markers
along the plot's bottom (§ Chart earnings markers), so it never covers one. The workspace
publishes the time scale's height (38px, 31px compact) as `--chart-time-scale-height` on the
pane cell. All five buttons are disabled while the pane has no candles.

**It is hidden at rest on every device.** With a mouse it fades in (opacity and a 4px rise,
`{motion.fast}`) while the pointer is inside the 72px band at the bottom of the pane or
over the bar, and fades out when the pointer leaves. Focus inside the bar
(`:focus-within`) also holds it open; after a touch only keyboard focus
(`:focus-visible`) does, as described below.

**On touch, touching the chart reveals it.** TradingView keeps this bar hidden on phones
altogether. We reveal it on touch and fade it out again, the desktop's behaviour, as
requested: the buttons are still useful on a phone, and a bar that is always on covers
candles. Any touch that goes down on the pane stack reveals it, except one on another
control there (the price-scale menu button, a legend action), because iOS Safari drops the
click of a tap that makes content appear. It fades out 3000ms after the last finger lifts,
and a touch on the bar restarts that timer. Pens follow the touch
rules: the split is `pointerType === 'mouse'` against everything else.

**The touch that reveals the bar never presses a button.** iOS Safari hit-tests the click
that follows `touchend` at the tap point, so a tap where the bar is about to appear would
land on a button the reader has not seen yet. Only a touch that goes down on the visible
bar can press it, whatever showed the bar (the touch timer, the mouse band or keyboard
focus): a hidden bar is `pointer-events: none`, so nothing else can land on it. Only the
revealing tap's own click is dropped, within 600ms of the touch going down; later clicks
(assistive technology included) and keyboard clicks (`event.detail === 0`) pass.

**Sticky states do not hold it open after a touch.** iOS keeps `:hover` on the last tapped
element and Android Chrome keeps `:focus-within` on a tapped button; neither reveals the
bar, while `:focus-visible` from a keyboard still does. The rule keys on the last input
(`data-nav-input` on the pane stack), not on `(hover: none)`: a touch laptop reports a
hovering pointer and still needs it, and an iPad driven by a trackpad keeps the mouse band.
The desktop band listens to pointer events filtered on `pointerType === 'mouse'`, so the
compatibility `mousemove` / `mouseleave` that follow a tap cannot hide the bar the touch
just revealed. The same timer governs each row's pane controls (move, maximize, delete)
after a touch: they show on the tapped row with the bar and fade with it, where the row's
sticky `:hover` used to keep them on screen until the next tap elsewhere.

**A two-finger double tap resets the view** (`chart-touch-reset-gesture`). On any chart
canvas of the pane, price pane or indicator pane, it does exactly what Reset chart view
does, and nothing while the pane has no candles. A two-finger tap is exactly two fingers
down and then both lifted, each finger moving at most 24px, within 333ms from the first
finger down to the last lift. The second tap must start within 300ms of the first tap's
last lift. Three fingers, a single tap, a slow second tap, a moved finger or a
`touchcancel` do not reset, so a pinch or a two-finger pan never does. Drawn in
`gallery/components/mobile-shell.html`.

### Market session (`session-glyph`, `session-quote`)

The first thing in every legend row, and the first thing in a watchlist row, is a
12px glyph saying which session the instrument is trading in. It replaces the old
always-green live dot, which claimed "live" for a market that had been shut since
Friday.

- **`session-glyph`** — 12×12 box on the legend's cap height. `open` and `closed`
  reuse `status-dot`: an 8px circle in `{colors.positive}` (with the 3px 16% halo)
  and in `{colors.text-muted}` (without it). `pre` and `post` are 1.2px stroke
  glyphs in `{colors.warn}` — a sunrise and a moon. **Shape carries the pre/post
  distinction, not hue**: TradingView spends orange and blue here, this palette
  has two accents and spends neither. Continuously-traded venues (crypto) are
  always `open`. Tooltip is a native `title`: *Pre-market · Market open ·
  Post-market · Market closed*. It is a readout, so it has no hover/active/focus
  state.
- **`session-quote`** — appended to the legend line only while the instrument is
  in `pre` or `post`: `{typography.micro-cap}` label in `{colors.warn}`, price in
  `{typography.price-mono}`/`{colors.text-strong}`, then the change in price-mono
  tinted by direction, `4px` gaps, no fill of its own (the legend bar is the fill).
  The change is measured **against the last regular-session close** — TradingView's
  base, and the number a trader reads the extended session against. Absent during
  regular hours, when closed, and for instruments with no extended data (indices,
  crypto).
- **`session-stale`** — the word `STALE` in `{typography.micro-cap}`/`{colors.warn}`,
  appended to the legend line after the title and before the OHLC fields it
  qualifies. No fill, border or radius; the legend bar is the fill. Native `title`
  tooltip *Feed unconfirmed — newest bar's interval has closed*, and `role="status"`
  because it appears rather than being there all along. It reuses `session-quote`'s
  label recipe exactly, and `{colors.warn}` is already reserved for precisely this
  meaning (*"Connecting/stale feed states only"*, Colour roles above).

  It says two things at once, and both must hold: the feed that delivers this pane's
  bars has **stopped vouching for it**, and the newest bar it holds is from an
  interval that **already closed**. The second is what the legend had no way to tell
  before: a pane painting the previous session's bar showed a green *Market open*
  dot beside a stale price with no signal at all, which is what the opening-bell
  report came down to — legend `C 482.67` from the prior session against a
  watchlist reading 509.77. The first is what makes it a signal rather than a
  calendar. Judged on the clock and the market session alone, the chip lit for 234
  consecutive minutes on a thin ETF that simply had no print, for an hour every
  weekday on every commodity future inside the CME halt that Yahoo's 24-hour session
  window does not model, and all weekend on any pane the relay had not yet answered
  for — and stayed dark through a real outage, because the session report comes from
  the same Yahoo request whose failure it was meant to report.

  **The condition is positive evidence from the feed, then the clock.** The feed has
  *reported* that it is not vouching — the relay's status is `degraded`, the transport
  is `offline`, or the lake's tail refresh came back unverified (its upstream answered
  and held no bars) — and has done so for at least one **delivery grace**. Only then is
  the clock consulted: did the newest bar's interval still contain *now* one grace ago
  (`selectOpenBarClose`). Nothing on a healthy feed can reach the clock, because the
  lake's tail window is anchored to the stored newest bar and always returns it, so a
  quiet symbol, a halted future and a weekend all score fresh. Deliberately **not the
  market session** and **not `candlesConfirmed`**: the session is the failing
  upstream's own report, and the confirmation flag is *authority* — lost when a socket
  drops and regained on reconnect, and already spoken for as the alert gate — whereas
  this needs a lapse that persists and ages. The glyph keeps the session; the chip
  reads the feed, and the two can therefore disagree honestly. The chip can show beside
  a grey *Market closed* dot when the feed dies overnight, which is why it says *stale*
  and not *delayed*: it makes no claim about the market.

  The grace is three `/api/stocks/stream` polls (30s), spent twice. The feed's lapse
  must be at least that old, so the relay's 14-minute stream deadline — which drops
  every stock pane offline for a second or two, a hundred times a night — never
  registers. And the bar must have closed at least that long ago, because stock bars
  arrive on a poll, not a push, and at the top of every interval a pane is legitimately
  holding the previous bar until the next tick; without that a 1m chart would blink once
  a minute on every stock, and a reader learns to ignore that inside an hour. The grace
  is spent by shifting the clock the primitive is asked about rather than by loosening
  its comparison, so `selectOpenBarClose`'s boundary semantics are untouched. A tail
  that closed more than **seven days** ago (or two intervals, whichever is longer) is a
  series that ended, not one that is late: a delisted symbol answers "no bars" for ever
  and its chart is correct, so the chip self-extinguishes rather than decorating it for
  months.

  Three further conditions decide whether a pane can be judged at all. **A
  replay-truncated pane is never stale** — replay cuts the series at the user's cursor,
  so the tail is closed by construction. The condition is the cut, not the toolbar:
  while a start point is being picked, and before one has been placed, the pane is
  painting live candles, and a feed that has died there is still news. **Only a pane
  with a transport that can vouch is judged**: a Yahoo venue on the relay, a crypto
  venue on its own socket, and nothing else — a symbol expression such as `AAPL/MSFT`
  has no feed of its own, so "nothing vouched" is true of it by construction and says
  nothing about its legs. And **4h/8h/12h stock buckets get the source bar's width on
  top of the grace**, because the lake aggregates session-anchored hourly rows into
  epoch-aligned buckets, so those buckets really end up to an hour after their nominal
  close. An **empty pane is loading, not stale** (the skeleton owns that), and the value
  is **derived at render, never stored on the pane**, because a stored copy of a
  clock-dependent fact goes stale itself.

  **What it does not claim.** A lake whose upstream keeps answering with rows that are
  merely old vouches every tick, and no feed-side value can tell that from a quiet
  symbol; the chip stays dark there. That was the data-layer defect PR #454 fixed, and
  catching a recurrence needs an independent price, which is a different affordance. It
  does light when only one of two providers has failed while the other still delivers
  correct bars, because the lake scores that `degraded` — an infrastructure fault, not
  a healthy-feed false positive.

  **The glyph is not replaced.** It reports the market; the chip reports the feed.
  Folding them into one mark would also break the rule that shape, not hue, separates
  glyph states — `pre` and `post` already own the `{colors.warn}` shapes.

  **Watchlist rows never take it.** They read the quote plane, which stayed
  *correct* throughout that bug — the whole shape of the report was the two planes
  disagreeing — so marking them would invert the signal.

- **Details block** (right widget bar) stacks the extended quote under the regular
  one, the way TradingView's symbol header does, and carries **no session label** —
  the status line directly below already names the session, and two labels in three
  lines is noise. The change takes the direction tint (`{colors.positive}`/`{colors.negative}`)
  and the price stays neutral, as in the regular quote above, so its own ticks show
  (§ Price flash). The extended price steps down one size
  (`{typography.body-lg}` against the regular `{typography.heading-md}`) so today's
  close stays the headline and the extended print reads as the update.
- **Watchlist rows** always take the glyph. It sits in the row's leading 12px marker
  track — the row is a grid, so a glyph anywhere else costs the ticker its width — and
  appears only when the session is **not** regular: an open market is the assumption,
  not news.
- **`watchlist-extended-column`** — the extended-hours *move* reaches the list as one
  more opt-in column, **Ext%**, off by default and checked on in the ⋯ menu's
  **Customize columns** list beside Last, Change, Change % and Volume (labelled
  *Ext. hours change %*, abbreviated because the full wording overruns the menu's
  162px text column) — it is an
  ordinary column, not a mode, and behaves exactly like Volume. It sits between Chg% and
  Volume, next to the regular Chg% it mirrors, so a reader compares the two moves down
  adjacent columns, and it reuses that cell's recipe unchanged: the row's own
  `{typography.input}` with tabular figures, right aligned, 8px right padding,
  drag-resizable, 60px at rest — the same width, because it is the same value shape.
  Percentages carry no leading `+`; the sign lives in the colour, as it does in Chg%.
  **Ext% takes its own sign, not the row's**: an extended move can run against the
  regular session, and tinting it to match the row would be a lie. A regular or closed
  session has no extended move, and crypto and indices have no extended market; both say
  so with the `{colors.text-muted}` `—` sentinel, never a zero. That dash is **muted
  where the Last column's is not**, and deliberately: Last's dash is a loading state that
  resolves in a second, while this one is permanent for most of the list for most of the
  day, and full-strength ink on that many rows reads as an alarm.

  The extended **price** stays off the row. A dense list has no room for a second price,
  and the reader already has one: the glyph in the marker track says the market is in
  pre/post, this column says how far it has moved, and the legend and the right-bar
  details block carry the print itself. Scope is the watchlist only — the list, and the
  Advanced view, which shows the column unconditionally as it already does Volume. Ink
  reaches every cell through the widget bar's own `--wb-*` aliases, exactly as the Chg%
  cell beside it does, so a light-theme parity check compares against those and not the
  raw tokens — see `symbol-details-classification` for why the bar works that way.

### Session switch and extended-hours shading (`session-switch`, `chart-session-band`)

> Drawn in `gallery/components/session-switch.html` and
> `gallery/components/extended-hours-shading.html`. Reference: TradingView, measured live on
> NASDAQ:AAPL, `qa/2026-11-11-eth/`.

A US stock pane on an intraday timeframe shows either Regular trading hours (09:30-16:00 New
York) or Extended trading hours (04:00-20:00: pre-market, regular, post-market), TradingView's
RTH and ETH. Daily and longer bars are the same in both, so the choice means nothing there.

- **`session-switch`** — a text button reading `RTH` or `ETH`, in the pane's time-scale strip at
  the bottom right of the plot, beside the price-scale corner. TradingView keeps it in a bottom
  toolbar under the time axis; this chart has no such bar (its %, log and auto live behind the
  price-scale gear, its time zone in Settings), and a new strip would grow the stage, so the
  switch sits where TradingView readers look for it, in the strip that is already there. It is
  chrome: `{typography.control}`, the toolbar button's colours and states, `{rounded.sm}`, 28px
  tall on the gear's line and at least 44px wide, so RTH and ETH share one box. The strip's tick labels stop short of it. It is **not drawn** for a
  pane that cannot show extended hours (crypto, indices, a non-US listing, 1D and longer), as
  TradingView hides its own; one switch per pane, because the session belongs to the pane.
  Alt+Shift+E toggles the active pane.
- **`session-menu`** — opens upward from the switch: the `{menu-eyebrow}` *Session* and two
  check rows, *Regular* and *Extended*. TradingView's third row, *24 hours*, needs an overnight
  feed this product does not have.
- **Settings › Symbol › Session** — a `settings-select` row (Regular / Extended) for the active
  pane, above Precision, as TradingView's Session leads its data-modification group. It stays
  enabled on 1D and longer (the choice applies again on an intraday timeframe) and disables, with
  a native tooltip and an `aria-describedby` reason, when the pane's symbol has no extended hours.
- **`chart-session-band`** — on a pane showing extended hours, each pre-market bar sits on
  `{colors.chart-session-pre}` and each post-market bar on `{colors.chart-session-post}`:
  TradingView's orange `#FF9800` and blue `#2962FF` at 8%, in both themes, over the pane's own
  background. **This is the canvas exception, not a new interface hue**: like the candle pair and
  the earnings magenta, these are TradingView's marks on the chart canvas, measured
  (on white, pre 255,247,235 and post 238,243,255, identical in TradingView and the gallery). The
  interface keeps shape-not-hue: the session glyph above still spends neither colour. A bar takes
  the band of the session its **open** falls in, in New York time (so the 09:00 hourly bar, which
  runs to 10:00, is pre-market); post-market starts at the close, 16:00, or 13:00 on July 3 and
  December 24 when they fall Monday to Thursday and on the day after Thanksgiving (NYSE's
  published calendar through 2028), and runs four hours. A band fills its bars' whole cells and
  nothing beyond the last bar; consecutive bars of one session are a single fill, so the wash
  never doubles at a cell edge. It covers the plot's full height, volume included, in the price
  pane and in every indicator pane, under the grid and the series, and never the scales. It is a
  readout: no states.

### Symbol details widget (`symbol-details-*`)

The lower widget of the right bar's Watchlist page: the readout for whichever symbol is
selected in the list above it. Identity, live quote, market session, then one stat section
per asset class — `Market data`, then `Crypto key stats` / `Stock key stats` /
`Contract highlights` — and last the `Performance` / `Returns` tiles (§ Symbol performance).
It is a readout: no hover, active, focus or disabled state, except for the one control in it,
that block's `Price | Total` switch. Its states are **data** states, drawn in
`gallery/components/symbol-details.html`.

**The key-stats band appears only where a provider fills it.** That is the venues
`/api/asset-details` serves (`ASSET_DETAILS_VENUES`: stocks, crypto spot, crypto futures).
Indices, market breadth, ratio expressions, forex, commodities and bonds stop at `Market data`,
the layout of the gallery's market-index cell, because a heading over a column of `—` promises
data nothing can supply. TradingView's widget shows no stats section for a currency pair either
(FX:EURUSD, checked 2026-09-27). Its commodity-futures `Contract highlights` (open interest,
contract size, front month) and bond `Key terms` (coupon, maturity) need fields no provider here
carries.

`Market data` follows the same line one level down: **a missing figure is a dash, a missing row
is a venue fact.** Yahoo sends `0` for the day high, day low and volume of instruments it has
no figure for (the Treasury yields, spot FX, `^VIX`, `^RUT`), and `/api/stocks/snapshots` turns
those into `null` so `Day high` / `Day low` / `Volume` print `—`. The volume row stays for
indices and bonds because both venues are mixed — `^GSPC` publishes billions next to a `^VIX`
that publishes nothing, and the Treasury futures trade millions next to yields that trade none
— so only the figure can say. Forex is the one venue where no instrument publishes volume, so
its volume row is absent rather than a permanent dash. The row exists only on the Yahoo venues
and market breadth (crypto carries its volume in the key-stats band) and reads
`Volume (shares)` for stocks and plain `Volume` everywhere else; the old `Volume (<base>)`
printed the ticker itself there (`Volume (^TNX)`). Drawn as the gallery's market-index,
bond-yield and forex states.

The reading ladder is **quote → identity → section → row**, and each rung owns a distinct
(size, weight, ink) triple. Before this spec three different roles shared 16px/600 — the
header ticker, the change, and the section heading — so the panel had three first reads and
the headings competed with the price they exist to introduce.

**The section band is the watchlist's own.** `symbol-details-band` is character for
character the `.wb-section-label` the watchlist ships one widget above: `{typography.label-dense}`
size at `{typography.micro-cap}` weight and tracking, uppercase, in section ink, over a 1px
`{colors.border-subtle}` hairline. Both say the same thing — "a new list starts here" — so
they say it the same way. Every band carries the rule, including the first: the hairline
above `Market data` is what closes the quote block.

**A stat row is asymmetric by contract.** The value keeps `max-content` and never wraps;
the label is the row's only shrinkable item (`min-width: 0` plus the `.wb-row-name`
ellipsis treatment already shipped in this widget bar). Label and value separate on two channels — muted vs strong ink, 400 vs
600 weight — which is the `metric-tile` `dt`/`dd` split. The row sits on the `.wb-dw-row`
26px rhythm, expressed as a **`min-height`**, so a future change to the label or the leading
can only make the row taller and never make it overprint. That last point is not
hypothetical: the previous rule combined a fixed `height: 24px` with a label free to wrap,
and at the column's 204px minimum eight of ten crypto labels took two lines and painted over
the row beneath.

Truncation is therefore the **normal** case below roughly 270px, not the edge case. It is
still the right failure — abbreviated beats unreadable — and nothing is unrecoverable: the
labels are fixed strings and the column is a drag away from being wider.

**Figures are Rubik with `tabular-nums`, not `{typography.price-mono}`.** The price, the
change, the session pair and every stat value carry it, so nothing reflows as it ticks. The
family deliberately does not follow rule 5: the watchlist rows directly above are Rubik plus
tabular figures, and a readout that obeys the rule while its own neighbours do not reads as a
defect rather than as the system. It is declared **on each value, never on the block** —
Rubik's `tnum` set also swaps in tabular parentheses, which inherited by the labels pulls
`Trading volume (24h)` 27% wider at 14px and makes its brackets read as full-width CJK ones.

**The quote block wraps between roles, never inside a value.** `white-space: nowrap` on the
price and on the change makes each atomic, so at 301px the change takes the second line whole
at the 6px row-gap and at 520px all three spans sit on one line. Nothing forces the break, so
the block is as tall as the column requires and no taller.

Ink reaches every one of these through the widget bar's own `--wb-*` aliases, so a
light-theme comparison against the gallery page differs on ink and matches on size, weight,
tracking, spacing and family — the same alias layer described under
`symbol-details-classification` below.

### Symbol classification (`symbol-details-classification`)

The muted line under the company name in the right widget bar's details block carries the
instrument's **sector and industry** — `Electronic Technology · Semiconductors` — in
TradingView's own 21-sector vocabulary, stored and rendered **verbatim in the provider's
title case** so it reads character for character like the reference. It is a readout: no
hover, active, focus or disabled state. Its states are data states, drawn in
`gallery/components/symbol-details.html`.

`{typography.input}` in `{colors.text-muted}`, 4px above, joined by the block's existing
` · `. The ink reaches it through the widget bar's `--wb-muted` alias, so it is
`{colors.text-muted}` in dark (`#bdb8c0`, measured identical to the gallery) and TradingView's
own measured `#707070` in light — the alias the whole right bar uses, not an exception for this
line. The gallery draws the dark equivalence; a light-theme parity check compares against
`--wb-muted`, not `{colors.text-muted}`. TradingView uses `•` here; ours does not, because the name line directly above
already joins company and exchange with ` · ` — matching the reference on one of two
adjacent lines and not the other reads as a bug, not as parity. Either half may be absent
and the separator appears only *between* two present values, so a half-classified
instrument never shows a dangling middot.

**Unclassified is not empty.** Crypto, forex, futures, bonds and anything the symbol
directory does not carry keep the per-asset-class constant (`Crypto · Spot`). The line
never collapses, and it never renders the `—` sentinel: a dash means "this value is
unavailable", but an unclassified instrument has a real and correct thing to say about
itself. The dash stays reserved for the quote fields, where absence genuinely is the
message. While the lookup is in flight the line takes a content-shaped `skeleton`, per
§ States.

### Symbol performance (`symbol-details-performance*`)

> Drawn in `gallery/components/symbol-details.html` § performance / returns.

The last section of the details body: six tinted tiles, each a period return, matching
TradingView's details widget. Which block a symbol gets is TradingView's own call, its
`isEtf(type, typespecs)`: ETFs (and mutual funds, when TradingView lists them) get **`Returns`**
with `1M 3M YTD 1Y 3Y 5Y` and a `Price | Total` switch; stocks and every other fund, closed-end
funds and unit trusts included, get **`Performance`** with `1W 1M 3M 6M YTD 1Y`. The payload
carries the kind; the UI never re-derives it. The block is not rendered for a symbol
whose details carry no performance values. When they do, it always renders, even when five
tiles are dashes: TradingView draws a first-session listing that way, with only YTD filled.

**The heading is the existing band.** `symbol-details-band` is unchanged: its margins, padding,
hairline, type and ink stay as specified above. It becomes a baseline-aligned flex row with the
title on the left and the switch on the right. The title's DOM text is exactly `Performance` or
`Returns`, and the band uppercases it.

**Geometry is TradingView's**, measured at its 300px widget (268px of content) and reproduced to
within 0.03px:
- **Grid:** three `minmax(0, 1fr)` columns with 8px column and row gaps, 8px below the head.
  `minmax(0, …)` stops a long value from widening its column.
- **Tile:** 40px tall, `{rounded.xs}`, 4px top padding, content centred.
- **Value:** 13px/600 tabular on an 18px line.
- **Label:** 11px at 400, uppercase, micro-cap tracking, on a 16px line with 2px under it.

The two line heights are px, not the leading tokens (18.6 and 15px would move the label off
tile top + 22). The label is the `<dt>` and comes first in the DOM; `column-reverse` draws the
value on top. Tiles are a readout: no hover, no click, no tooltip, same as TradingView.

**Fill is a tint colour at a level, chosen from the raw value.**
- **Levels:** v ≥ 10 high, v ≥ 5 medium, v ≥ 0 low; v ≤ −10 high, v ≤ −5 medium, otherwise low;
  null is none.
- **Raw, not rounded:** 9.996 prints `10.00%` on the medium fill.
- **Fill:** `color-mix(in srgb, <tint colour> <level>, transparent)`.
- **Light ladder:** 10 / 20 / 30%, TradingView's.
- **Dark ladder:** 8 / 16 / 24%. On dark, `{colors.negative}` ink on a 30% negative tint
  measures 4.04:1 at 13px. At 24% it is 4.60:1.
- **Values:** 2 decimals, no plus sign, U+2212 for minus, comma thousands from 1,000.

**None and zero.**
- **None** prints `−` (U+2212) in `{colors.text-muted}` on muted at the low level. An empty
  tile is the same object, only quiet.
- **An exact zero also prints `−`, but keeps the up-low fill.** TradingView tests the text for
  truthiness and the colour for v ≥ 0; parity keeps the quirk.
- **Screen readers:** the glyph is `aria-hidden`. A visually hidden `no data` (null) or
  `0.00%` (zero) stands in, so nothing is ever read as "minus".

**`Price | Total`** is the block's only interactive part. It follows our state grammar, not
TradingView's `cursor: default` with no hover.
- **Semantics:** a `role="radiogroup"` (`aria-label="Return basis"`) of two `role="radio"`
  buttons with a roving tabindex. It switches a mode and has no panel of its own, so it is a
  radiogroup rather than the bar's tablist.
- **Keys:** Tab lands on the checked option. Arrow keys move the choice and the focus
  together, wrapping. Space and Enter select.
- **Type:** `{typography.label-dense}`, sentence case, 16px apart. The band's caps, tracking,
  weight and ink are reset by name.
- **States:**
  - Rest: `{colors.text-muted}` with a transparent 1px underline.
  - Hover on the unchecked option: the underline at 45% of its ink, the preview the sortable
    header gives with its caret.
  - Checked: the `tab-selected` pair, `{colors.text-strong}` over a 1px `{colors.accent}` line,
    no fill.
  - Keyboard focus: a 2px `{colors.focus-ring}` outline at 2px offset. An inset ring would
    paint over 11px text.
- **Head height:** the option inherits the band's line box and hangs its underline on a −1px
  margin, so the head is 28.72px with or without the switch. The tiles sit 36.72px below the
  head's top in every variant.
- **Default and reset:** Price is the default, and the choice resets to Price on every symbol
  change.
- **No total values:** the switch is not rendered. It is never drawn disabled.

**Loading is not empty.** The kind arrives with the data, so a pending block cannot know its
title, its labels or whether it has a switch. It draws:
- a text `skeleton` (11 × 84px) inline in the title, so the band keeps its line box;
- six 40px block skeletons on the same grid (`{rounded.xs}` is already the tile's radius), so
  nothing moves when the values land.

An all-null result differs from it on four channels: a real title, six labels, six dashes, and
no sweep. Only venues whose details route can return performance draw the skeleton.

**Narrow rule: drop a column, never a size.**
- **Why not TradingView's rule:** TradingView drops the value to 12px under a 240px widget. In
  Rubik 13/600 tabular, `1,746.78%` is 68.25px and `99,999.99%` is 76.72px. At the 204px
  minimum a third of the grid is about 51.7px, and even at 11px `1,746.78%` is 57.75px, so no
  whole-px size fits.
- **Our rule:** the block root is an `inline-size` container. The grid goes to 2 columns below
  248px (3 × 77.33 + 16): the narrowest grid whose tile still holds the widest value under
  100,000%. At 204px two columns give 81.5px tiles.
- **Why a container query:** a classic scrollbar in `.wb-details-body` takes width that
  `widgetbarWidth` does not see.
- **Verified:** a 1px sweep of 204–520px in Playwright and Selenium has no clipped value, no
  value outside its tile and no overlapping tiles, with the column change at 248px.
- **What still clips:** only a value of 10,000% or more on a grid under 162px (its 76.72px of
  text in a 2-column tile narrower than that), which means a 204–210px widget with a classic
  scrollbar, and anything of 100,000% or more. Those take the ellipsis guard rather than
  overprinting.

**App aliases.** The widget bar reaches ink through `--wb-*` aliases on `.chart-terminal`.
- **Dark:** they resolve to the tokens this page draws, keeping rule 4: lime and pink are the
  only accents.
- **Light:** they carry TradingView's measured values, like the rest of the bar.
- **Declared once:** an alias whose light value is inherited is declared only in the base block.
  It resolves through the bar's own alias on the same element.

| Alias | Dark | Light | Role |
|---|---|---|---|
| `--wb-perf-up` | `var(--wb-up)` (`--positive`) | `#089981` | up value ink. TradingView paints values in green-500; `--wb-up` light is green-400 |
| `--wb-perf-down` | `var(--wb-down)` | inherits `#f23645` | down value ink |
| `--wb-perf-up-tint` | `var(--wb-up)` | inherits `#22ab94` | up fill colour (green-400) |
| `--wb-perf-down-tint` | `var(--wb-down)` | `#f7525f` | down fill colour (red-400); nothing in the bar carries it yet |
| `--wb-perf-none` | `var(--wb-muted)` | inherits `#707070` | none ink, and the none fill at the low level (`#f1f1f1` on white vs TradingView's `#f2f2f2`) |
| `--wb-perf-tint-low` / `-medium` / `-high` | `8%` / `16%` / `24%` | `10%` / `20%` / `30%` | fill levels |
| `--wb-perf-toggle` | `var(--wb-muted)` | `var(--wb-text)` | switch rest ink. Quiet in dark; TradingView's `#0f0f0f` in light |
| `--wb-perf-toggle-active` | `var(--wb-text)` | `#2962ff` | checked ink |
| `--wb-perf-toggle-line` | `var(--accent)` | `#2962ff` | checked underline |

Label ink is `--wb-text` directly.

**Known and accepted differences:**
- TradingView's light tints give its own inks 2.6–3.5:1. That is inherited parity, as with
  `--wb-up`.
- `#2962ff` is a blue in the light bar only. Light `{colors.focus-ring}` is violet (`#6a5fc1`),
  so a focused checked option still reads as two signals.
- The Tailwind build emits a solid-colour fallback outside `@supports (color-mix)` for each
  tint. Every supported browser takes the `color-mix` branch.

**Differences from TradingView, by design:**
- Title in band type (11px/600 caps, section ink), not 13px/600 sentence case.
- Rubik instead of the system font, so value widths differ.
- Label tracking 0.25px, not 0.4px.
- Switch at 11px/500, not 12px/400.
- Two columns under a 248px grid instead of a 12px value.
- A pointer cursor and hover preview on the switch.
- The dark tint ladder, and our inks throughout dark.
- ETF 5Y shows its value. TradingView hides it only for signed-out or non-Pro viewers.

### Price flash (`price-flash`)

A price shows its last move in its own digits, as TradingView's watchlist does (measured
2027-01-02 on its chart page):

1. **Tick.** When the price changes, the whole number takes `{colors.positive}` or
   `{colors.negative}` for 500ms. A new change restarts the 500ms.
2. **Settle.** Then the unchanged leading digits go back to the cell's ink, and the digits from
   the first one that differs to the end keep the tick's colour: `46,931.40` → `46,931.39`
   leaves `39` in `{colors.negative}`.
3. **Rest.** The coloured digits stay until the next change, also after the market closes.

Ink only: no background, box or padding, so nothing moves. In the widget bar the tones are
`--wb-up` / `--wb-down`, the same as the Chg cells beside them.

It applies to **quote surfaces only**: the watchlist's Last (table, compact and Advanced view)
and the right-bar details prices, the extended-hours one included. Not the chart legend or the
price-scale label.

- **First paint is plain.** A value that just mounted has not changed, and neither has the
  details price when another symbol is selected.
- **Same text, no flash.** A move smaller than the printed precision changes nothing.
- `prefers-reduced-motion: reduce` drops step 1; the changed digits still take their colour.

### Panels (`panel`) — right widget bar

- Frame: `{colors.surface-1}`, 1px `{colors.border-subtle}` seams (no radius —
  docked chrome is square; only floating chrome rounds).
- Column: TradingView's, so the chart pane is the window − 350 with a page open (re-measured
  2026-10-31 in light at windows 801 to 2204, and in dark at 1916). TradingView draws a 3px gap, the pages box (300
  of content between two 1px borders, the left one on the gap's last pixel) and the 45px tab rail.
  Here the 4px resize gutter is the gap and that pixel: the pages box (302 by default, 204–520 by
  drag) sits 1px over it with its own left border, transparent, and the gutter paints the shared
  pixel, as TradingView's gap and border share one colour. The box's background stops at its
  left border (`background-clip: padding-box`), so the gutter's 4px lie over the same stage and
  read as one colour in dark too, where `--wb-divider` is translucent. Its right border is
  `--wb-edge` drawn as an inset shadow on a 1px padding, so it lies over the page in both themes,
  as a border over the page's own background would. Closed, the column is the gutter
  and the rail, 49. At phone width the pages box is the drawer's full width, with no left border.
  Drawn in `gallery/components/panels.html` § column.
- Resize handle: the 4px gutter, `col-resize`, its drag putting the box's left edge at the
  pointer (204–520). Not copied yet (the Decisions name only the column's width app-wide; the
  web checklist line "Widget bar handle and rail as TradingView's" waits for the user):
  TradingView's handle is a 5px `ew-resize` strip from the gap's second pixel, stays on a closed
  bar, follows the pointer's travel, stops at 202 and closes the bar under 52; its rail buttons
  keep the default cursor; its right border is the gap's colour (`#ebebeb` in light, where ours
  is `#e0e0e0`); its widest box is the window − 400 (its chart keeps 296), ours stops at 520.
- Not copied: TradingView rounds the pages box's top-left corner 4 (the closed tab rail's too), over
  the 4px gap under its toolbar, so its corner shows the gap colour (`#ededed` at the box's top-left
  in light). Ours sits right under the top bar with no gap: the same corner would show the stage
  (`#fefdfe` light, `#1d152f` dark, read 2026-11-01), so it stays square. The column also starts at
  y 49 under our 49px top bar, where TradingView's starts at 42 (a 38px toolbar and that gap). In
  dark the column keeps the brand ladder (`--wb-*`), where TradingView's is neutral (a `#1a1a1a`
  gap and borders, a `#000000` pages box and rail).
- Header: `{typography.body-strong}` + icon-button cluster, `10px 12px`, bottom
  hairline.
- Rows: 32–36px, `{typography.body-dense}`, hover `{colors.surface-2}`, selected
  `{colors.accent-soft}` left-edge 2px accent bar.
- Row action (`row-action`): a destructive per-row control — today the watchlist's
  "remove from list" — is a 20px `{radii.xs}` ghost **absolutely positioned over the
  row's right edge**, never a grid track: these rows run a fixed column template and a
  new child would shift every column. `display: none` until the row is hovered or the
  button itself takes keyboard focus, so it costs the row no width and stays reachable.
  Ink `{colors.text-muted}` at rest, `{colors.surface-3}` fill with
  `{colors.negative}` ink on hover — the counter-accent is the system's only
  "this destroys something" signal. Focus is `{colors.focus-ring}`, as everywhere.

#### The destructive confirm

> Drawn in `gallery/components/dialogs.html`.

**A confirm earns a dialog only when the action is irreversible *and* reaches other
people.** Removing a symbol from a watchlist gets none — it is yours and you can put
it back, and a product that asks "are you sure" about everything teaches people to
click through the one question that mattered. Taking a published study out of a
shared library is neither reversible nor private, so it stops the reader.

The dialog **names the thing in its title** and **states the consequences in full**
in the body — who loses it, what survives, and that it cannot be undone — rather
than compressing that into "are you sure?". The footer is `button-ghost` +
`button-danger`.

### Watchlist menu (`watchlist-menu`)

> Drawn in `gallery/components/watchlist-menu.html`. Geometry measured on TradingView's
> Watchlist menu, light theme, 1440×900, 2026-10-14.

**Order, top to bottom**
1. Share list: a switch on the right, no icon.
2. Add alert on the list…, Make a copy…, Rename, Add section, Clear list: 28px icon rows. No divider after Share list.
3. Divider.
4. Create new list…, Upload list….
5. Divider.
6. RECENTLY USED label and one to five list rows.
7. Divider.
8. Open list… with the `⇧ W` hotkey on the right.

That is three dividers with recents and two without. Full height is 523px with five recents
(6 + 6×32 + 13 + 2×32 + 13 + 184 + 13 + 32 + 6) and 326px without.

**Recently used block**
- Lists the lists opened last, newest first, at most 5. Anything older is reached through
  Open list…, which opens the list dialog.
- The first list opened on an account also keeps the list the user came from, so one switch
  shows two rows. A list deleted elsewhere drops out; the block is not padded to 5.
- No recents: the label, the rows and the divider above them are omitted; the divider above
  Open list… stays. A signed-out visitor with one list sees this menu.
- The open list's row is `watchlist-menu-row-current`: `{colors-widgetbar.wb-menu-current-bg}` fill,
  `{colors-widgetbar.wb-menu-current-text}` ink, unchanged on hover. The pill follows the open
  list, not the position; normally that is row 1.
- Rows carry no icon: the label sits 8px from the row's left edge, flush with Share list.
  A long name ends in an ellipsis and its full text is the row's `title`.
- The label (`watchlist-menu-recent-label`) is 11px/16px, weight 400, 0.4px tracking, uppercase,
  `{colors-widgetbar.wb-muted}`, in a 24px block (4px above and below). No type token has
  11px/400/0.4px, so the values are literal. The widget bar's own `.wb-wlmenu-section-label`
  (600, 0.25px, Settings menu) is a different recipe and stays.
- Block height is 24 + n×32: 184px at 5 rows.

**Shell**
- `{colors-widgetbar.wb-bg}`, `{rounded.sm}` (6px, not `{rounded.md}`), no border, 6px padding,
  `{colors-widgetbar.wb-menu-shadow}` instead of `{shadow-menu}`.
- Rows are 32px with a 6px radius and sit 6px in from each shell edge. Dividers span the row width.
- Width fits the widest row, minimum 210px, maximum 320px. Labels past the maximum take the ellipsis.
- Icons are the app's `WB_ICON_PATHS` 28×28 glyphs (`wl-menu-alert`, `ot-clone`, `wl-menu-rename`,
  `wl-menu-section`, `wl-menu-clear`, `wl-menu-create`, `wl-menu-upload`, `wl-menu-open`), 4px in
  from the row edge with the label 4px after the glyph box.
- The Share list switch and the hotkey end 8px from the row's right edge. The switch is the app's
  `.layout-sync-switch`: 38×20, 14px thumb, `{colors-widgetbar.wb-switch-off}` off in this menu, `{colors.accent}` on.

**States**: rest is transparent; hover `{colors-widgetbar.wb-hover}`; keyboard focus a 2px inset
`{colors.focus-ring}`. On the current row the ring takes a 2px `{colors-widgetbar.wb-bg}` inner line:
the focus ring on the dark pill is 1.8:1, and the line makes it read against the menu.

**Placement**: the menu opens 2px below the trigger, left edge on the trigger's left edge. If its bottom
would cross the viewport bottom it moves up until its bottom edge sits on the viewport's, with no
margin. If it is still taller than the viewport it pins to top 0, takes the viewport height and
scrolls inside (`overflow-y: scroll`). Measured for a 224×523 menu: viewport 900 → top 85;
600 → 77; 560 → 37; 520 → top 0 and a 520px scrolling box; 480 → top 0, 480px, scrolls.

**Tokens** (`design/tokens.css`; `--wb-*` is the widget-bar alias layer, the same construction as `--fin-*`)

| Alias | Dark | Light | Role |
|---|---|---|---|
| `--wb-bg` | `color-mix(surface-1 94%, surface-0)` | `#ffffff` | shell fill |
| `--wb-text` | `--text-strong` | `#0f0f0f` | row ink |
| `--wb-muted` | `--text-muted` | `#707070` | section label, hotkey |
| `--wb-divider` | `--border-subtle` | `#ebebeb` | divider line |
| `--wb-hover` | `rgba(255, 255, 255, 0.06)` | `#f2f2f2` | row hover |
| `--wb-primary-bg` / `--wb-primary-text` | `--accent` / `--accent-contrast` | `#2e2e2e` / `#ffffff` | existing; light feeds the current pill |
| `--wb-menu-current-bg` | `--text-strong` | `var(--wb-primary-bg)` | open list's fill. New |
| `--wb-menu-current-text` | `--surface-0` | `var(--wb-primary-text)` | open list's ink. New |
| `--wb-menu-shadow` | `0 2px 4px rgba(0, 0, 0, 0.4)` | `0 2px 4px rgba(0, 0, 0, 0.2)` | shell shadow. New |
| `--wb-switch-off` | `color-mix(in srgb, var(--text-muted) 50%, var(--surface-1))` | `#9c9c9c` | Share list switch, off track. New |

- The first seven were already declared by `app/procharts/app/globals.css` on `.chart-terminal`;
  `tokens.css` had none, so the gallery mirrors the ones the menu reads with the app's values.
- `--wb-menu-current-*`: the inverted pill, as `--fin-pill-active-bg` / `--fin-pill-active-ink`.
  Dark is `--text-strong` on `--surface-0` rather than TradingView's `#f2f2f2` on `#0f0f0f`.
- `--wb-menu-shadow`: `--shadow-menu` (18px/52px plus an accent ring) is a different elevation.
  The values are TradingView's measured light `0 2px 4px rgba(0,0,0,.2)` and dark `.4`. The app
  shipped `.2` in both themes; dark becomes `.4`.
- `--wb-switch-off`: the shared switch's off track is `--surface-2`, nearly invisible on the light menu.
  TradingView's measured track is `#9c9c9c` light and `#636363` dark; dark here mixes `--text-muted` into
  `--surface-1` so it keeps the brand hue. The on track stays `{colors.accent}` and the thumb is unchanged.

**Not built**
- Favourites star on a recents row: TradingView shows one on hover. ProCharting has no favourites.
  Without it the rows have no right-hand slot, so the shell does not widen for it.
- A phone-specific variant. Below 768px the widget bar is a drawer (Menu → Watchlist) and this same menu
  opens inside it under the same fit rule: at 390×844 it opens under the trigger at top 126; at 667×375 it
  pins to top 0, 375px high, and scrolls. The drawer container is z-index 60; it is lifted to 100 while the
  menu is open so a pinned menu clears the top bar. TradingView's phone web has no reachable watchlist
  menu, so there is no reference for this; the desktop panel was open at 700px there and collapsed at 600px.

**Differences from TradingView, by design**
- Rubik instead of the system font, so label widths differ. TradingView measured 224px with its sample
  labels, most likely because its recents rows reserve room for the hover star. Ours have no star, and
  the same labels fit the 210px minimum.
- Dark palette is the brand ladder, not TradingView's `#1f1f1f` / `#dbdbdb` / `#8c8c8c`.
- Create new list… keeps the app's glyph, which has three text lines; TradingView's has two.

### Chart alerts (`chart-alert-*`)

Chart alerts translate TradingView's fast, chart-local workflow into ProCharting's token
grammar. Configuration lives in a floating editor; saved state and history live in the
docked right widget; delivery appears above the chart as a compact toast. The three surfaces
share data and state, but they do not share elevation: the editor uses `{shadow-modal}`, the
toast uses `{shadow-menu}`, and the docked widget stays square and flat.

**Editor anatomy.** The main editor is 480px wide and follows the `modal` shell: symbol-aware
header, condition builder, behavior rows, Message and Notifications navigation rows, then a
right-aligned ghost/primary footer. Labels occupy a fixed 92px track so values line up while
the condition controls consume the remaining width. A second condition sits below the first
and joins it with the small `chart-alert-and` capsule; conditions always compose with **AND**,
up to ten. The capsule is the only accent fill in the lane. Price values, thresholds, and
timestamps use `{typography.price-mono}` or `{typography.mono-dense}` with tabular numerals.
The full-screen interaction layer captures outside clicks but stays transparent so the chart
context remains undimmed, matching the source workflow; the opaque editor and modal shadow carry
the hierarchy. At mobile width, the direct header entry and the editor's icon, add, field, and
footer controls keep a minimum 44px touch target while the body scrolls inside the viewport.

Message and Notifications open as sub-screens inside the same dialog position rather than as
nested floating layers. Back returns to the editor and restores focus to the row that opened
the sub-screen; Close dismisses the entire editor. `Escape` follows the same hierarchy. Each
screen has exactly one filled action—Create on the editor, Apply on a sub-screen—with the
secondary action rendered as a ghost.

**Saved and monitored are different truths.** The widget may retain an alert while its symbol,
interval, or indicator source is not loaded. `chart-alert-status-active` is reserved for a
source that is currently being evaluated. A missing source must read **Unmonitored** in
`{colors.warn-dense}`, never Active, followed by a direct recovery instruction such as
"Open NVDA · 1h with this RSI source to resume monitoring." Pause is disabled in this state;
Edit remains available so the trader can repair the condition. Resting row actions stay quiet,
surface on hover or keyboard focus, and never shift the row's contents.

**Delivery.** In-app alerts queue as individually dismissible 340px `chart-alert-toast` cards
with a 3px accent edge. They float over the chart without moving it and never take modal focus.
The log records the alert name, symbol, condition, triggered value, and mono timestamp whether
or not a toast is still visible.

**Email.** *Send email* is an ordinary delivery row: it sends to the account's confirmed email,
also while no chart is open. The server can read a bar's price and volume and a drawn line's
stored points, so for an alert whose conditions read an indicator line, or whose symbol is a
ratio expression or a market breadth index, the row takes the disabled state, reads
*Send email — unavailable*, and its
adjacent copy names the reason. Saving such an alert stores email off. *Alternative email*
stays disabled. The specimen draws both states one above the other; the editor shows exactly
one of them.

**Alerts on drawn lines.** A drawn line (horizontal line and ray, trend line, ray, extended
line, info line, trend angle, arrow, regression trend, and each line of a parallel channel,
flat top/bottom or disjoint channel) is a comparator, listed in the comparator select after
the sources and drawn as a plain `chart-alert-field` with no number field. Its name is the
drawing's label, numbered when the pane has several of a kind (*Trendline 2*); a channel's lines
lead with their place, so a field too narrow for the whole name still says which line
(*Upper · Parallel channel*, *Lower ·*, *Middle ·*; *Top ·*, *Bottom ·* for flat top/bottom).
A channel's midline is offered only while the channel draws it. The selected drawing's alarm
button opens the editor as *Price Crossing* that line; it is offered only on those drawings on
the price pane, and takes the toolbar's active state
(`{colors.surface-2}`, strong ink) while the line has an alert. There is no separate drawing
alert menu. Moving the line moves the alert; deleting the line deletes it.

**Unsubscribe page.** Every alert email links to `/alerts/unsubscribe`. That page is an
instance of the account recovery page (brief panel, then the card with its title block, status
line and footer), with no element of its own: one primary *Stop emails* action and a
*Return to market desk* link. Opening the page changes nothing; the button does. Its result is
the card's status line, success or error tone.

Every actionable control exposes rest, hover, visible keyboard focus, and disabled states.
Disabled delivery channels explain why they are unavailable in adjacent copy. The editor is a
modal focus trap with an accessible name; the docked widget and toast retain normal document
focus order, and toast announcements use a non-interrupting status live region.

### Bar replay (`replay-*`)

Replay rewinds the chart to a chosen bar and steps forward through history. Its chrome
is one floating transport bar, three menus, two dialogs, and three marks painted on the
canvas.

**The bar floats, so it rounds and shadows.** This is the exception to "docked chrome is
square and flat" — it hovers over the chart at bottom-centre, `{spacing.s6}` above the
time axis, and needs the same `{shadow-menu}` separation a menu gets. 36px tall, so it
sits one step below the 38px header row.

Anatomy, left to right: mode button (glyph + label) · caret · separator · play/pause ·
forward · speed · update interval · separator · jump-to-real-time · close.

- **The caret is a separate hit target** from the mode button. Clicking the label
  re-arms the current mode; only the caret opens the picker. One control that both
  acts and opens would make re-arming impossible.
- **Speed and update interval are mono.** They are values that change, so rule 5
  applies — `{typography.mono-dense}` with tabular numerals so the bar never reflows
  as `5x` becomes `10x`.
- **Disabled is load-bearing here.** Until a start point is chosen there is nothing to
  play, so transport, speed and interval all carry `replay-btn-disabled` — 45% ink
  *and* `pointer-events: none`. Only the mode button, its caret and close stay live.

The three menus reuse the `menu` shell verbatim, each headed by a `menu-eyebrow`. Their
rows are exclusive selections, so the chosen row takes `{colors.accent-soft}` and no
tick — the same treatment the interval menu uses. Rows that name a mode rather than
toggle one carry a `menu-glyph` in place of the check column.

**The canvas marks** read their colours from the same tokens, so the chart and the DOM
chrome cannot drift:

- `replay-badge` — the chosen bar's date on the time axis, `Re: Sat 27 Sep '25`, in the
  accent pair. It must stay visually distinct from the crosshair time label, which keeps
  its own `axisBg` skin; two filled badges in the same colour on one axis would be
  unreadable.
- `replay-veil` — the future fades toward `{colors.surface-0}` at 62% while a bar is being
  picked. A veil, never a hard clip: the axis has to stay readable through it. It washes
  out rather than shading down, so the same rule reads correctly in both themes — on the
  light canvas a dark scrim would look like a selection, not like absent data.
- `replay-watermark` — `Replay` centred in the price pane at 18% `{colors.text-muted}`,
  quiet enough to read the chart through.

Drawings stay visible past the replay cutoff. A trendline projected into the future is
the whole point of replaying up to it.

### What-if candles (`candle-scenario-*`)

> Drawn in `gallery/components/what-if-candles.html`. Reference: written intent, no
> TradingView counterpart.

What-if candles freeze the newest bar of a pane, let the trader redraw it and add bars after
it, and recalculate Bollinger Bands, SMA and EMA over the result. It is entered from the
study's `⋯` menu (**What-if candles**, which reads **Exit what-if candles** while it is on, and
is disabled while bar replay is open), so the row exists only on a study that follows a
scenario. Its chrome is one floating panel and one mark painted on the canvas.

**The panel floats, so it rounds and shadows**, like the replay bar, which it never shares the
stage with. It docks bottom-left of the chart's grid cell, `{spacing.s6}` from the plot edge
and `{spacing.s6}` above the time axis: the bars it edits are at the right edge, and the left
of the plot is the oldest history on screen. 388px wide, never wider than the plot.

Anatomy, top to bottom: head (grip · title · Reset · Exit) · column heads · rows · foot (Add
candle).

- **The grip moves the panel.** Docked bottom-left it covers the left of whatever indicator
  pane sits there, legend included, so the head leads with a grip, as the drawing toolbar does:
  drag it and the panel goes anywhere inside the chart's grid cell and never out of it. It
  returns inside when the window shrinks, and keeps its place until the page reloads.

- **One row per bar**: a label, then Open, High, Low and Close wells, then a remove button.
  The first row is the frozen bar, labelled `Last`, and has no remove button: without it there
  is no scenario. The bars after it are labelled `+1`, `+2`, by their distance from it, with
  the slot's time-axis label as the row's tooltip.
- **Labels and prices are mono.** They are values that change, so rule 5 applies:
  `{typography.mono-dense}` with tabular numerals. The wells are `number-input`: no spinner
  arrows, and a field keeps what is typed while it is focused.
- **A row shows the bar as it is drawn.** A bar's high and low always contain its open and
  close, so a Close typed above the High carries the High with it, and a High typed below the
  body reads as the body's top when the edit ends. A half-typed Open or Close (`1` on the way
  to `105`) leaves no wick behind.
- **A new bar is flat at the previous close**, the price the next bar would open at.
- **The list holds six rows and then scrolls**, so the panel never covers the plot's height.
  At the 100-bar cap Add candle is disabled (45%).
- The buttons are `replay-btn`: Reset drops every added bar and returns the frozen bar to the
  prices it was frozen at; Exit returns the live series.

**The canvas mark** reads its colours from the same tokens as the chrome:

- `candle-scenario-band` — the frozen bar's cell through the last added bar's cell sits on
  `{colors.text-muted}` at 7%, the plot's full height, in the price pane and in every indicator
  pane, under the grid and the series. Nothing is shaded past the last added bar. Its left
  edge, where the real bars end, is a 1px dashed `{colors.accent}` line. A study that does not
  follow the scenario draws no value inside the band, so the band is also what explains why
  its line stops. Renko, Kagi and the other price-driven styles have no time axis to shade.

While a scenario is on, the pane's `Stale` chip is not shown and chart alerts do not fire: the
bars on screen are not prices the market printed.

### Price-axis badges (`axis-badge`, `axis-tick`)

> Drawn in `gallery/components/price-axis.html`.

Every boxed value on the price scale — the live price, the crosshair readout, drawing
labels, the symbol tag, previous close, visible high/low — is the same band in a
different skin. **22px tall, square, spanning the full scale width, flush to the outer
edge, with its value inset 8px from that edge.** The value is 14px/400 (13px below 520px
of canvas); the band never changes size with the type, which is what keeps the live-price
badge aligned with the crosshair badge sitting next to it.

**Full width is structural, not decorative.** The badge *replaces* the scale reading at
its height — that is why it may not shrink to hug its text. A text-hugging tag would leave
the grey tick digits exposed beside it, and ticks and badges are right-aligned to the same
8px inset, so they would collide digit-on-digit.

**The value is optically centred on the price line, not merely boxed around it.** The band
is centred on the line already; the *text* must be too. On canvas that means
`textBaseline: 'middle'` drawn at the band's centre — never a hand-tuned baseline offset.
A value 2px above its own centre makes the dashed line appear to pass under the digits it
labels, which reads as a misprint rather than as a label.

**A tick a badge covers is omitted, never painted through it.** Badges paint before tick
text, so every tick whose y falls inside a painted band is dropped before the tick pass
runs. Without this the grey `{colors.chart-axis-ink}` digits land on top of the white ones
on a saturated fill, intermittently, as price drifts against the tick grid.

**Countdown anchors its value row, not its block.** With the bar-close timer on, the band
grows to 36px — a 22px value row plus a 14px timer row at 11px/84%. The *value row* stays
centred on the price line and the timer hangs below it. Centring the whole block instead
would push the price off the line, which is the one thing this element must not do.

Skins, and the priority they are laid out by (highest first, 2px gap, lowest dropped when
the stack cannot fit):

| Badge | Fill | Ink | Priority |
|---|---|---|---|
| crosshair price / time | `{colors.chart-axis-bg}` | `{colors.text-strong}` | 100 (reserves its slot) |
| live price | `{colors.chart-bull}` / `{colors.chart-bear}` | `{colors.chart-badge-ink}` | 100 |
| drawing label, selected | the drawing's colour | `{colors.chart-badge-ink}` | 95 |
| symbol name | `{colors.chart-axis-bg}` | `{colors.text-strong}` | 70 |
| drawing label, at rest | the drawing's colour @ 86% | `{colors.chart-badge-ink}` | 65 |
| previous close (`P …`) | `{colors.chart-axis-bg}` | `{colors.text-strong}` | 55 |
| visible high / low (`H …` / `L …`) | `{colors.chart-bull}` / `{colors.chart-bear}` | `{colors.chart-badge-ink}` | 45 |

The live-price fill follows the **candle's own direction** (close vs open of the last bar),
not the direction of the last tick. `{colors.chart-bull}` and `{colors.chart-bear}` are the
canvas pair and are identical in both themes — they are never `{colors.positive}` /
`{colors.negative}`, which own every *non-canvas* up/down. And per § Price flash, the
price-scale label is excluded from the flash: it reticks many times a second and would
strobe.

Corners stay square. The band butts against the axis boundary, so a radius on the outer
pair notches against it, and rounding only the inner pair would single one badge out from
the six it must stay flush with.

**On the time axis the badge is labelled by the bar, not by the pointer.** The crosshair
readout and a drawing's time anchor drop the clock on `1d` / `1w` / `1M` and read
`Fri 5 Sep '25` — the `replay-badge`'s date grammar, three-letter month included, so the two
badges on one axis cannot describe the same bar differently. A daily bar has no time
of day to show: it is stamped at the session open, so a clock there reported `16:30` for a
bar covering the whole of Friday, and disagreed with the date-only tick it was covering.
Intraday keeps `Sep 5, 16:30` — there the clock *is* the bar.

### The last-price line (`price-line`)

> Drawn in `gallery/components/price-axis.html#price-line`.

The dotted rule that runs the width of the plot at the last traded price. It is the
badge's other half — the badge says the number, the line says where the number is —
and it is adjustable in three ways: **on/off, colour, thickness**.

**Thickness is 1, 2, 3 or 4px, default 1**, the ladder TradingView offers. The dot
rhythm is `[w × 1.5, w × 3]` rather than a fixed pair: at a fixed `[1.5, 3]` a 4px
stroke stops reading as dots and becomes a dashed line, which is the crosshair's
grammar and already means something else on this canvas.

**The stroke lands on the pixel grid** — odd widths at `round(y) + 0.5`, even widths
at `round(y)`, the convention the grid already follows. This is not polish: stroked at
a raw fractional `y` a 1px line renders as a two-row half-intensity smear, so 1px and
2px look the same and a thickness control that changes nothing looks broken.

**Colour follows the candle unless the user says otherwise.** On the default,
`Follow candle`, the line takes `{colors.chart-bull}` when the last bar closed at or
above its open and `{colors.chart-bear}` below — so the line answers "up or down?"
for free, the way the badge does. A custom colour claims **the line only**: the
price-scale badge keeps `{colors.chart-bull}` / `{colors.chart-bear}` per
§ Price-axis badges. A badge is a label, and a label that stopped reporting direction
would cost more than the override buys; the line can be recoloured precisely because
the badge cannot.

The setting is **per pane**, like every other `priceScaleAppearance` value, and rides
the layout with them.

### Settings rows (`settings-row`, `settings-select`, `settings-swatch`)

> Drawn in `gallery/components/price-axis.html#price-line-settings`.

The row grammar inside the Settings dialog: a 34px line with its label left and its
control flush right, `{typography.body-dense}` on `{colors.text-strong}`. A control
is a native `<select>` or a colour well — native on purpose, so the platform's own
keyboard, type-ahead and colour picker come along.

- `settings-select` is the `text-input` skin at 32px: `{colors.surface-0}` on a
  `{colors.border-strong}` hairline at `{rounded.md}`, focus at `{colors.accent}`
  with the `{colors.accent-soft}` ring.
- `settings-swatch` is a 24px `{rounded.xs}` well whose 1px border is the surface it
  sits on and whose outer 1px ring is `{colors.border-strong}` — so it reads as a
  colour sample, not as a button.
- **Dependent rows disable, they do not disappear.** A row gated by a master toggle
  drops to 45% opacity and keeps its value visible, with an `aria-describedby` note
  naming the toggle that would re-enable it. Hiding it would make the master toggle
  look like it deleted a feature.
- **A colour well is never disabled by its own mode select.** Picking a colour *is*
  choosing the custom mode, so the well stays live and the pick flips the select;
  the select's default option is then the way back. Making the user say "custom"
  before they are allowed to choose a colour is a toll on the common path.

### Indicator settings: Inputs sections, info tip, style rows (`indicator-settings-section`, `indicator-settings-inputs-row`, `settings-info`, `settings-tooltip`, `indicator-style-row`)

> Drawn in `gallery/components/dialogs.html#vwap-settings`, reviewed against
> `design/qa/2026-09-26-vwap/` (`gallery-vwap-*.png`) with Playwright and Selenium, dark and light.

The indicator settings dialog keeps its shell: 380px, title row, Inputs / Style / Visibility
tabs, footer Defaults · Cancel · Ok. VWAP is the first indicator whose Inputs tab has
sections, and it follows TradingView's sections, order and wording:

- **VWAP Settings**: Hide VWAP on 1D or Above (checkbox), Anchor Period (Session, Week, Month,
  Quarter, Year, Decade, Century, Earnings, Dividends, Splits), Source (Open, High, Low, Close,
  (H + L)/2, (H + L + C)/3, (O + H + L + C)/4, (H + L + C + C)/4), Offset (whole number; negative shifts left, as in TradingView).
- **Bands Settings**: Bands Calculation Mode (Standard Deviation, Percentage) with an info
  button, then Bands Multiplier #1, #2 and #3, each a checkbox and a number (step 0.5, min 0) on
  one row. Defaults: #1 on at 1, #2 off at 2, #3 off at 3.
- **Calculation**: Timeframe (Chart, then the chart's own timeframes from 1 minute to 1 month)
  with an info button, then Wait for timeframe closes (checkbox, on).

**Sections.** `indicator-settings-section` is the Style tab's Output values / Input values
section: 12px above, an 11px muted uppercase title. TradingView draws no hairline between
sections, so VWAP's dialog draws none on either tab. Other indicators' Style sections keep the
`{colors.border-subtle}` hairline and their spacing until they get the same review.

**Vertical rhythm (VWAP).** Measured on `tv-02-inputs.png`, `tv-03-style.png` and
`tv-10-style-all-bands.png` from title ink to control and checkbox centres, and matched within 1px.
VWAP's section titles take the label-dense leading.

- Inputs: the first section title sits 41.5px under the tab strip (18px inside the first section).
  A title sits 41px above a checkbox row and 48.5px above a control row (12px under the title).
  Control rows are 45px and repeat every 50px; checkbox rows are 29px. A section's last row sits
  67px above the next title (12px above, 19px inside). The dialog is 850px tall, as TradingView's
  is, and fits a 1008px window without scrolling.
- Style: plot rows repeat every 50px. The last plot row sits 58px above OUTPUT VALUES (12px above,
  12px inside), the title 40px above Precision (3px under the title), Precision 42px above Labels
  on price scale, checkbox rows every 34px, and Values in status line 34px above INPUT VALUES (4px
  above, 2px inside).

**Rows.** `indicator-settings-inputs-row` is the existing Inputs row (42px, 45px in VWAP's
dialog, label left, 100×35 well on `{colors.surface-0}` with a `{colors.border-subtle}` hairline,
focus as an accent edge plus a 1px accent ring). VWAP's rows sit where TradingView's do (measured on `tv-02-inputs.png`): a
label column up to 170px, a 6px gap, the 100px control and a 24px info cell, so every control starts
176px from the content edge and an info glyph sits 10px after its control. A row without an info
button leaves the cell empty. A long selected option ellipsizes inside the 100px well, as
TradingView's does. A paired row is TradingView's inline run: checkbox, 16px, label, then the
number the checkbox gates 167px from the content edge, 9px left of the select column (a label
cell up to 161px). On a narrow phone the label columns give way first, so no row overflows the
dialog. The number is disabled at 45% while the checkbox is off, keeps its value, and is
described (`aria-describedby`) by a visually hidden note naming the checkbox; the rule in Settings
rows applies unchanged. Options that do not apply stay in the list, disabled: Timeframe values
below the chart's sit in a disabled `optgroup` whose label states the reason ("Below the chart's
1D timeframe"), and values the chart's bars cannot build whole (8 hours from 12-hour bars, 1 month
from weekly bars) sit in a second one ("Not built from whole 8H bars"), so the reason is visible
where the options are. Other indicators' outputs are not
offered as a Source.

**Info button and tooltip.** `settings-info` is a 24px circular button holding TradingView's mark:
a 16px filled circle in `{colors.text-muted}` with the glyph knocked out in `{colors.surface-1}`,
"i" for Bands Calculation Mode and "?" for Timeframe. Hover and open fill the button with
`{colors.surface-2}` and raise the circle to `{colors.text-strong}`; the glyph keeps the dialog's
surface, so it reads in both themes. Keyboard focus draws the 2px `{colors.focus-ring}`. Its accessible name is
"About <control label>". `settings-tooltip` is the elevation table's tooltip: `{colors.surface-1}`,
`{colors.border-strong}` hairline, `{rounded.md}`, `{shadow-menu}`, 8px 10px, 240px wide at most,
body-dense ink. It is a fixed layer placed 6px below the button with right edges aligned, flipping
above when there is no room, so the dialog's scrolling body never clips it. It opens on hover and on
keyboard focus, stays open while the pointer is over it, toggles on click or tap, and closes on
Escape and blur. The text is explanation, never a disabled reason, and it is always in the DOM
with `role="tooltip"`; both the button and the control it explains reference it with
`aria-describedby`, so a screen reader hears it from the select itself. The Bands Calculation Mode
text is TradingView's: "Determines the units used to calculate the distance of the bands. When
'Percentage' is selected, a multiplier of 1 means 1%." The Timeframe text: "Calculates on this
timeframe's bars and places each value on the chart bar where that bar closes."

**Style rows.** `indicator-style-row` is the existing plot row, laid out as TradingView's
(measured on `tv-03-style.png` and `tv-10-style-all-bands.png`; VWAP only, through the `--aligned`
modifier; other indicators' Style tabs keep their current layout until they get the same review):
18px checkbox and label, then every control in one column 144px from the content edge, right
after the labels. The Precision select under Output values uses the same column. A line row's
colour control is one 75×35 button: a 24px colour square, 8px, and a 30px line sample, both in the
plot's colour. The sample is solid and 1px because that is the only line style and width the chart
stores for VWAP. The 35px plot-style trigger follows 8px later. A fill row's control is a 35px
square whose 24px checkerboard (6px cells) shows the fill colour at its stored opacity, so the 5%
default reads as nearly clear, as TradingView's does. Both are the native colour input, laid over
the control at opacity 0: a click opens the platform picker, keyboard focus draws the 2px
`{colors.focus-ring}` on the control, hover fills it with `{colors.surface-2}`, a row switched off
drops it to 45%, and the input keeps its accessible name ("VWAP color"). The Style tab lists the plots
the Inputs produce: VWAP, Upper Band #1, Lower Band #1, the #2 and #3 pairs, then Bands Fill #1 to
#3, and only for bands that are on. This is not a dependent row disappearing: the band's plot does
not exist while its checkbox is off, and the checkbox lives on the Inputs tab. Default plot
colours are series data, like every indicator's defaults, not chrome tokens: VWAP #2962FF, band #1
#4CAF50, band #2 #808000, band #3 #089981, each fill its band colour at 5% opacity. The gallery
carries them only as colour-input values, and the square, the line sample and the fill swatch take
their colour inline from the stored value, never from a stylesheet. A fill keeps its 5% opacity
when a new hue is picked. No new tokens.

### Hovered-line value probe (`probe-dot`, `probe-chip`)

> Drawn in `gallery/components/line-probe.html`.

Every line on the plot answers the pointer with the value it carries at the bar being
hovered: user drawings (trend line, ray, extended line, horizontal line and ray, channels,
fib levels, pattern legs, and the straight edges of shapes) and indicator plots, connectors
and guide lines alike, on the price pane and on indicator sub-panes.

**The dot is in the candle's column, never under the pointer.** A 4.5px core of the line's
own colour inside a 1px ring of the plot ground (`{colors.surface-0}`), placed where the
line crosses the hovered bar's column. Reading it off the pointer's own x would answer a
price between two bars, which is not a price the chart has. One dot at a time: the probe
follows the bar the crosshair is on.

**The dot is the quieter mark beside the drawing's anchor handle.** A selected or hovered
drawing shows TradingView's handle at each anchor: a ring 12px across with a 2px stroke
(radius 5 at the stroke centre), and the two marks can sit on the same line at the same time.
The handle is a grab target and the probe is a read-out, so the read-out stays the quieter of
the pair: its core keeps a 2.25px radius, fixed rather than derived from the handle.

**It arrives, it does not blink on.** Over 120ms the whole mark fades from transparent while
the dot grows from 40% to full size, on an ease-out curve so most of the movement is over in
the first 40ms and the pointer never feels like it is waiting. The clock starts when a
surface goes from showing no dot to showing one and restarts on a differently coloured line;
sliding along one line keeps the dot settled instead of re-fading it every frame.

**The value is read back through the surface's scale, not interpolated between anchors.**
A trend line is stroked straight in screen space, so on a logarithmic or percent scale its
value at a bar is whatever the axis would read at that y. Interpolating the two anchor
prices would label a different line than the one being pointed at.

**The chip is floating chrome, so it rounds and lifts.** 18px tall, `{radii.xs}`, plot
ground at 92% with a 1px hairline of the line's colour at 72%, ink `{colors.text-strong}`,
value at 11px/400 with 6px of side padding, on a 6px shadow. It clears the dot and its ring
by 3.5px so it never covers the value it labels, and flips to the dot's left rather than being
clamped once it would cross the price scale.

**The type matches the price scale, not the 12px/700 chrome rule.** The chip is a number
and it reads beside axis ticks; matching the ticks is what keeps a value from appearing to
change as the eye moves between them.

**Absent while something else owns the pointer** — a drawing tool armed, a drawing or the
chart being dragged, the pointer off the plot. Vertical lines never answer it: a bar column
of a vertical line has no single value to name.

### Drawing stats card (`drawing-stats-card`) and regression label (`regression-pearson-label`)

> Drawn in `gallery/components/drawing-stats-card.html`.

The label the info line always shows and a trend line shows when its stats are on. It is
TradingView's card, reproduced rather than re-skinned: a trader who moves between the two
charts reads the same rows in the same places.

**Three rows, each led by an 18px icon.** Price range, percent change and change in ticks
(`−195.60 (−48.20%), −19,560`); bars, the calendar span and the on-screen length
(`232 bars (337d), distance: 540 px`); the on-screen angle (`-25.7º`, TradingView's U+00BA).
Row 1 writes its minus as U+2212, rows 2 and 3 as a hyphen, as TradingView does. A row whose stats are all off is left
out, and at zero length the span and the angle go too. Distance and angle are screen
quantities, so they change with zoom.

**Its own grey, not a surface token.** `{colors.chart-drawing-stats-bg}` is TradingView's
grey at 90% and `{colors.chart-drawing-stats-ink}` its ink, in both themes; the candles show
through it. No border and no shadow: it is part of the drawing, not floating chrome.

**Placed by the segment, not the pointer.** 12px right of the midpoint, above it when the line
falls to the right or rises to the left and below it otherwise, so it sits on the side the
segment does not cross. It is not clamped to the plot. Pointing at the card grabs the line.

**The regression trend's Pearson's R** is printed unrounded (`0.7389899566819221`) in the
drawing's colour at 12px/400, centred on the start bar with its baseline 21px below the lower
band's start. No background: it sits on the plot like an axis number.

### Drawing toolbar colour button (`drawing-toolbar-color-button`)

> Drawn in `gallery/components/drawing-toolbar-color-button.html`.

The floating drawing toolbar's line-colour button, as TradingView draws it: a pencil with a bar
under it in the drawing's colour. The pencil names the action and the bar shows its value, so
the button reads as "line colour: this" rather than as a colour sample.

**Inside the toolbar's own button.** The 30px button, its radius and its states are the
toolbar's: rest in `{colors.text-muted}`, hover, keyboard focus and the open menu on
`{colors.surface-2}` with `{colors.text-strong}` ink. In it, the lucide Pencil in a 20px box
(17px of ink, TradingView's size), 3px of air, then a 22px by 3px bar with a 2px radius, the two
centred in a column.

**The bar is user data.** It takes the drawing's own colour, as the old swatch did, and changes
the moment a colour is picked. The plain Text tool keeps the 16px round swatch: its button sets
the text colour and sits beside the Text button, where a pencil would read as a second T.

### Chart earnings markers (`earnings-marker`, `earnings-card`)

> Drawn in `gallery/components/chart-earnings-markers.html`.

TradingView's earnings markers, reproduced: a stock's last eight reported quarters and its next
report sit as small "E" shapes along the bottom of the price pane, and a click opens TradingView's
"Earnings & Revenue" card. Measured on TradingView logged out in both themes; the data is
TradingView's own (the signed-in Financials answer), so a reader who moves between the two charts
sees the same marks on the same bars.

**The marker** is a 28-unit icon drawn in a 24px box centred on its bar, the box's bottom 2px above
the plot's bottom edge, painted over the volume bars. Its shape and colour say how the quarter
went, by EPS alone:

| Report | Shape | Colour |
|---|---|---|
| Reported EPS met or beat the estimate | house pointing up | `{colors.chart-bull}` |
| Reported EPS missed | house pointing down | `{colors.chart-bear}` |
| Reported without an estimate | rounded square | `{colors-financials.fin-ink-muted}` |
| The next report | rounded square | `{colors.chart-earnings-upcoming}` |

It is filled with the plot colour (`{colors.chart-canvas-bottom}`), keeps a 1px halo of it over
the volume bars, and draws a 1.5-unit ring and a 1.7-unit "E" in its colour. A next report whose
date TradingView has not confirmed cuts two waves into the square's left side, its "≈". The
geometry is one module, `features/chart/lib/earnings-marker-shape.ts`, which the canvas and the
card's title icon both read.

**States.** Hover changes nothing but the cursor, the arrow (the crosshair stays). Selected, while
its card is open, the shape fills with its colour and the "E" and waves take the plot colour.

**Where it sits.** Daily and weekly bars: the first bar that closes on or after the report day,
the rule VWAP's Earnings anchor restarts on. Intraday: the first bar at or after the release time
(an after-close report is on the next session's open bar). The next report sits in the empty area
past the last bar, under its date on the time axis. Monthly charts show none, as TradingView
shows none. Replay shows only quarters whose bar has been replayed.

**The card** is TradingView's, in the Financials palette: 300px of `{colors-financials.fin-menu-bg}`,
`{rounded-financials.fin-radius-popup}`, `{colors-financials.fin-popup-shadow}`, padding
16/16/16/20 with a 4px stripe of the marker's colour down the left edge, `fin-font` with tabular
figures. The title row is the 28px marker icon, 6px, then "Earnings & Revenue" 600 18/24. Twelve
pixels under it, Date and Period Ending (14/21); then the Earnings and Revenue groups, each 12px
lower, its title 11/16 uppercase with 0.4px tracking in `fin-ink-muted` and 2px over its 14/22
rows: Reported, Estimate, Surprise. Labels and values sit in two 132px columns. A Surprise row is
700 in `fin-up` or `fin-down`, each group by its own figure; the amount is signed, its percent of
the estimate is not ("−0.109 (15.68%)"). EPS prints 2 to 3 decimals ("2.10", "1.946"), revenue a
compact figure with up to 2 and no trailing zeros ("108.8 B"). A row without a value is left out.

- **Date.** "Thu 30 Apr '26", then the session chip: an 18px circle 7px after it, a crescent after
  the close or a rising sun before the open, its ink on a 15 to 20% tint
  (`fin-session-chip-*`). A next report whose date is projected reads "Estimated date",
  "≈ Thu 04 Feb '27", without a chip.
- **Period Ending.** The fiscal quarter's last month, "Mar '26".
- **See all AAPL earnings** opens the Financials view on its Earnings tab: 28px, 1px
  `fin-rule-strong`, `{rounded.md}`, padding 0 11px, 14/18; hover `fin-fill`, focus `--focus-ring`.
- Left out, with no source of ours: TradingView's "Earnings call" button, its "Standardized" EPS
  row and its help icon.

**Placement.** Centred over its marker, its bottom 11px above the marker, kept inside the plot. It
closes on Escape, a click anywhere else, a pan or zoom, or a new symbol or timeframe. Signed out,
or for a symbol with no TradingView earnings, there are no markers.

## Financials view

> Drawn in `gallery/components/financials-view.html` (shell, entry menu, states),
> `financials-overview.html`, `financials-statements.html`, `financials-statistics.html`,
> `financials-earnings-dividends.html`, `financials-segments.html`, `financials-profile.html`
> (ETF and fund Profile) and `financials-charts.html` (the chart primitives). The TradingView
> reference frames are in `design/qa/2026-10-09-financials/`, and the fund Profile's (SPY and VXX,
> both themes) in `design/qa/2026-10-17-fund-profile/`.

TradingView's in-chart Financials view. It is a page that is read, opened over the chart and
not on a route of its own.

**Entry and mount**

- The symbol-details header's grid button is **Metrics**, as on TradingView. It opens a `menu`
  with three eyebrows:
  - FUNDAMENTALS: Financials and Filings, or Profile for a fund.
  - ANALYSIS: Technicals, Seasonals, News, Forecast and Community. Funds have no Forecast.
  - ASSETS: Options, Bonds and ETFs. Funds have Options only.
- Only Financials and Profile are live. Every other row uses the `menu-item-unavailable`
  grammar. While the view is open, its row is committed.
- The menu is TradingView's (re-measured 2026-10-27 at 1916, both themes;
  `financials-metrics-menu`): `fin-menu-bg` (white, `#131313` in dark), radius 10, a `0 2px 4px`
  shadow at 20% black (40% in dark), padding 6, as wide as its longest label + 56. An eyebrow is a
  24px row, 11/16 tracked 0.4px in caps, `fin-ink-muted`. A row is 32px with radius 6: a 28px glyph
  and a 14/18 label, both in `fin-ink`, hovering `fin-fill`. Sections are split by a 1px
  `fin-rule-strong` line 6 above and 6 below. The open view's row is committed as TradingView's
  is: the inverted pill's fill and ink. TradingView's rows all open pages; ours that open nothing
  keep the unavailable grammar (45%, no hover), their glyphs in the row ink as TradingView's are. On a desktop window the menu opens flush under the
  button, its left edge 2px in from the button's, as TradingView's does (re-measured 2026-10-27 at
  1301 and 1916). At phone width the button sits in the widget drawer near the window's right
  edge, so the menu stays 6px under it with right edges aligned.
- Crypto, forex and indices get no live entry. Their Metrics button is disabled with
  TradingView's tooltip, "There are currently no metrics for this symbol". A menu of
  unavailable rows only is never drawn.
- Advanced view stays on the watchlist's own header.
- The view covers the chart canvas and the left drawing rail, and hides the command bar's
  controls. The right widget bar stays. The URL is unchanged apart from the deep-link
  parameters the chart already writes.

**Palette: an alias layer plus a data palette.**

- `colors-financials` is the `--wb-*` construction applied to a page, with TradingView's
  measured neutrals in both themes:
  - dark is TradingView's black theme (re-measured 2026-10-27 at windows 1301 and 1916, AAOI,
    AAPL, KO and SPY): page `#000000`; ink `#b8b8b8`, muted `#8c8c8c`, faint `#555555`; rules
    `#303030` (TradingView's `--color-cold-gray-750`, `#2b2b2b` until early November;
    re-measured 2026-11-07 on JPM, AAOI and KO at 1916 and 801), and `#464646` for the search
    ring, the tab bar divider, the pagers, the menus'
    separators and the holdings head; fills `#222222` (TradingView's `--color-cold-gray-800`,
    `#1a1a1a` until early November; re-measured 2026-11-07 on AAOI and SPY at 1916: pills, the
    segment track, the forecast hatch, the donut track, logos, tags, the ticker chip, the Top 10
    bar, the region map's empty regions, the holdings hover, the Metrics menu's hovered row and
    Back to chart's hover) and `#2b2b2b`; charted rows `#132042`,
    each with a `#131313` rule (`fin-row-highlight-rule`), as is the row just above one; the
    quiet card `#131313`; the column band `#1a1a1a` at 50%; YoY `#089981` / `#f23645`; links
    `#2962ff` (a fund's About Show more and See all holdings `#5b9cf6`, `fin-fund-link`; See all
    hovers `#3179f5` over `#142e61`); the scroll thumb and help
    glyph `#555555`; the seam a black `0 0 6px` shade; the fund chart crosshair `#464646`. The
    widget bar beside the view keeps the brand ladder;
  - light carries TradingView's measured neutrals, so the page and the widget bar beside it
    read as one surface. Re-measured 2026-10-27 at windows 801, 1101 and 1916: ink `#000000`,
    the segment's resting label `#464646`, the committed pill `#1a1a1a` with white ink;
  - `fin-ink-strong` (black in light, white in dark) is the segment's pressed label, a donut's
    centre figure, the fund Dividends Show more button's label, and the label of a hovered or
    committed card toggle and range button. A centre figure in its series colour (the Dividend
    summary's payout ratio) is 700, as TradingView's. `fin-edge` (`#ebebeb`,
    `#2b2b2b` in dark) is the legend's total rule and the FORECAST chip's and definition sheet's
    shadows;
  - a plain row of the period tables and the payout history has no hover band in dark:
    `fin-table-row-hover` is the page tone there, `#f2f2f2` in light. The holdings rows hover
    `fin-row-hover` (`#222222` in dark, re-measured 2026-11-07 on SPY's Holdings);
  - the chart tooltip and the fund AUM and Fund Flows tooltip are TradingView's `#2b2b2b` with
    white ink in both themes; the fund one alone has a `0 2px 4px` shadow, 20% black in light and
    40% in dark. The Earnings list's lines are `#dbdbdb` (`fin-tooltip-list-ink`) in both themes;
  - the committed pill is TradingView's in both themes: `#1a1a1a` with white ink in light,
    `#f2f2f2` with black ink in dark. A hovered pill's ink is `fin-ink-strong` (black in light,
    white in dark);
  - the keys from `fin-ink-strong` on carry TradingView's values in both themes, some of them
    before anything reads them: hover inks, pager and define glyph inks, the common tooltip, the
    menu, the report time glyphs and the region map buckets.
- `colors-viz` is TradingView's series palette and is identical in both themes. This is the
  chart-canvas exception (§ Overview) extended to this page's marks. A series is the same colour
  in its table accent, its bar and its legend dot, or the table and the chart stop explaining
  each other.
- Only `viz-estimate` and `viz-dividend-retained` re-declare in light. An estimate bar is
  `#464646` in dark under a `#a8a8a8` swatch and accent (KO's Earnings tab, 2026-10-27).
- `viz-minority-interest` and `viz-preferred-stock` are Capital structure's other two steps, and
  the `viz-summary-*` and `viz-dividend-retained*` keys are the Valuation and Dividend summary
  donuts' TradingView colours. They are declared before the cards read them.
- There are two Financial-health cyans (`viz-free-cash-flow`, `viz-liabilities`) and the waterfall
  roles (`viz-start`, `viz-add`, `viz-subtract`, `viz-total`). Free cash flow and Liabilities
  always take their own cyan, never `viz-series-2`: tv-08 shows two distinct cyans.
- `viz-series-1` … `viz-series-19` is TradingView's 19-colour series cycle: 15 and 19 repeat 2 and
  3, as TradingView's do, and series 20 takes colour 1 again. Series n takes
  `viz-series-((n − 1) mod 19 + 1)`.
- Overview cards use fixed per-metric colours (tv-08: Debt is `viz-series-10`, not series 1). Large
  tab charts give the n-th charted row `viz-series-n`, wrapping after 19 (above). The Overview
  Segment revenue donuts colour each card's segments by their rank in that card (largest first), so
  a label can take a different colour there than on the Segments tab, as on TradingView. The
  Overview Dividend history card (`viz-series-9` bars, `viz-reported-revenue` line) and the
  Dividends tab chart (`viz-series-1`, `viz-series-2`, matching its table accents) are different
  surfaces, so both stand. No reference frame shows a payer, so the card's colours stay unverified
  until one is captured.

**The inverted pill is the second sanctioned tab deviation.** The tab row and the
Income/Balance/Cash flow switch are filled pills at rest. `accent-soft` on one of them would be
the weakest mark in the row, so the committed pill inverts:
- light: a dark fill with light ink (TradingView's `#1a1a1a` and white);
- dark: a light fill with dark ink (TradingView's `#f2f2f2` and black).

Hover never changes it, and the `•••` pill takes it while its menu is open. The Metrics menu's row
for the open view takes it too, as TradingView's committed menu row does, in place of WORKFLOW
rule 3's `accent-soft` committed row. Segmented controls keep their own grammar: a raised thumb on a track for
tables, and a filled quiet button for cards. In dark the thumb sits one rung above the hover
fill: track < hover < thumb (TradingView's `#222222` < `#2b2b2b` < `#464646`; its resting pill
hovers `#303030` since early November, which the grey-ramp follow-up in todo.md owns).

**Type.**

- This is a workbench read surface at TradingView's sizes:
  - section 20/600;
  - card title and key-fact label 16/600;
  - key-fact value 20/400;
  - table 14/400 with YoY 13;
  - legends 12–13;
  - axes 11 on cards and 12 on the large charts;
  - `{typography.title-sm}` (18/600) for fund stat values and settled-fact titles.
- The font is TradingView's body font, `typography-financials.fin-font` (`--fin-font`): the
  system UI font, SF Pro on macOS. Every text in the view takes `"tnum", "lnum"`, labels included,
  `text-rendering: auto` and antialiased smoothing, as TradingView's in-chart view sets them
  (measured 2026-10-26: the pills Overview 99.67, Statements 114.98, Income statement 162.58;
  "Key facts" 84.69 at 20/600). On Linux the stack resolves to Roboto, Ubuntu or the default sans
  (DejaVu), as TradingView's does there, so text widths differ by platform. Rule 5 binds numbers
  that tick; reported financials never tick, so they are not mono.
- A y label column is its widest label as rendered (`getComputedTextLength`), tabular figures and
  tracking included, never a canvas measure: a canvas has no tabular figures. TradingView's large
  charts measure the same way: "−200.00 M" is 61.09 at 12px on its Statements chart and here.
  The column is that width rounded up to a layout unit, a 64th of a device pixel, as Chromium
  sizes TradingView's max-content column (`ceilToLayoutUnit`): "−76%" is 32.828125, not 32.9, and
  "−200.00 M" 60.1875, or 60.1796875 at a device pixel ratio of 2 (re-measured 2026-11-01). A
  column a hundredth wider moved the plot enough to paint a bar edge a pixel off.
- A card's y labels track 0.4px (`typography-financials.fin-axis-tracking`), as TradingView's
  `verticalScaleValue` labels do. Every other chart label keeps the font's own spacing
  (`letter-spacing: normal`): the card x labels, the category labels and the large charts' axes.
  Measured 2026-10-27 at areas 451 and 1566, TradingView and here alike: "−200.00 M" 60.19,
  "680.00 M" 52.8, "−76%" 32.83, "6.40" 27.84; "2021" 27.98, "Gross profit" 61.95. So a card plot
  is TradingView's: Debt level and coverage 5 × 126.96 (bars 22.32) at 1566.
- Compact figures keep two decimals (`166.00 K`, `2.13 B`), except head counts and the fund AUM
  and Fund Flows charts. Number of employees and Number of shareholders drop trailing zeros, as
  TradingView prints them: `166 K`, `108.9 K`, `4.69 K`, `58`. So do the AUM and Fund Flows axis
  labels, last-value badge and tooltip, as TradingView's lightweight chart prints them: `166.5 B`,
  `802 B`, `−8.2 B` (re-measured 2026-11-08).
- The recipes state TradingView's leadings in px (17, 18, 22, 24, 28). These are pixel-matched
  rows and tooltips. This is the one sanctioned exception to "leading is a token", scoped to the
  `financials` module.
- No text selects but the company About text, the content shows the arrow, buttons keep it when
  hovered and only links take the pointer, as TradingView's in-chart view (re-measured 2026-11-01).
  At a window of 767 or less the view follows its phone pages: text selects with the I-beam, but
  charts, chart legends and tables show the arrow (a fund's sunburst keeps the I-beam); the pills
  take the pointer; and the text of the pills, card toggles, Show more, the Forecast label, the
  range buttons, See all holdings and the holdings list does not select.
- Selected text paints on `fin-selection` (`#bbd9fb`, `#143a87` in dark) and keeps its ink, as
  TradingView's `::selection` (re-measured 2026-11-01). The rule is scoped to the view and its
  header; the rest of the app keeps the browser's highlight.

**Layout** (the 1566px analysis area of a 1916px window).

- Header: 56px, padding `15 40 7`. It ends in Back to chart, TradingView's icon-only × at every
  width (re-measured 2026-11-01 at windows 801, 1101, 1301 and 1916, AAOI and VXX, both themes):
  34 × 34, padding 0 2, radius 8, a 28px glyph, its right edge on Share's at the area less the side
  gap (431, 731 and 931 at areas 451, 751 and 951; 1526 at 1566). It hovers `fin-fill`, its 1px
  border in `fin-fill` too, with `fin-back-hover-ink`, black in light and white in dark, at once. The header's letter is the
  ticker's first letter (KO's is K), as TradingView's.
- Glyphs: Back to chart, the tab bar's search, the Statements table head's search (its own
  magnifier), Share, the ••• pill, the card help (its question mark cut out of the disc), the
  Statistics define button (its own question mark) and a section title's arrow are TradingView's
  filled paths, copied from its in-chart view.
- Tab bar: 34px with 9px above and below.
- Content: starts at x40, with sections 80 apart (TradingView's spacing-4 at this area, below).
  The first content on every tab (Key facts, a tab head, the Statements chart's top padding, a
  tab's one line) sits 24 under the tab bar's 9px margin.
- Cards: two fluid columns with a 64 gap.
- Key facts: four columns, gap 16 × 48.
- Breakpoints by analysis-area width:
  - The side gap is TradingView's (re-measured 2026-10-31 at areas 451 to 1854; the area is the
    window − 350): 20 under a 1214 area, 40 from 1214, 100 from 1854. The header and the tab bar
    pad it on both sides and the content pads it less the sections' 20, so the search button, Key
    facts and every heading start at it, Overview sits 55 past it, and Share ends at the area less
    it.
  - The vertical rhythm is TradingView's, three variables on `.fin-scroll` (re-measured
    2026-11-01, AAOI, SPY and KO, every tab, at areas 451, 957, 1213, 1214, 1374 and 1854; its
    variables also name a 702 step, where none of these values changes):
    - `--fin-rhythm-header-3` (its `--v-rhythm-header-3-space`), 16 under 1214 and 24 from it:
      the first content's top under the tab bar's margin; the paged charts' top padding
      (TradingView's chart container), the Statistics skeleton's chart and a tab's one line;
      Earnings' table under its legend; the statement row sits 8 more under the chart's legend.
    - `--fin-rhythm-spacing-4`, 48 under 1214, 64 to 1373 and 80 from 1374: the gap between
      Overview sections, the fund Profile's included.
    - `--fin-rhythm-spacing-5`, 32 / 40 / 48 at the same steps: the Segments blocks' gap and the
      table under a breakdown's legend.
    - A phone window takes the narrow values, except the first-content top, which stays 24
      (Phone).
  - Under 958: one card column, gap 32 (TradingView's tabletLandscape class, re-measured
    2026-10-31 at areas 957 and 958).
  - Under 958, TradingView's Key facts breakpoint class (re-measured 2026-10-31 at areas 547, 548,
    957 and 958, the Earnings and Dividends facts included): two facts per row, the label 14/600/18
    and the value 18/400/28, so an item is 46 tall and the Website link 28. Under 548: one fact per
    row. About keeps its 16/24 label. A section's description is 14/18 under 958 and 16/24 from it
    (re-measured 2026-11-01 at areas 701, 702, 957 and 958). A label is one line at every area and ends in an ellipsis
    where its column is too narrow, the chevron right after the text (TradingView's, re-measured
    2026-11-01: at 958 "Dividend yield (indic…" in 175.5 of the 193.5 column).
  - Under 958 the donut cards stack (TradingView's, re-measured 2026-11-01, AAOI and KO, at areas
    451, 547, 548, 957 and 958): the donut centred at the row's top, its chips centred under it
    in one row (8 under a 160 donut, 16 under the Dividend summary's 120), the list across the
    card 12 under them (20 in the Dividend summary). Ownership is 252 tall, Summary 276. From 958
    the list sits beside the donut's 200px column: right after it under a 1214 area, 20 after it
    from 1214.
  - Under 898: Segments goes into a `•••` overflow pill, TradingView's 52 × 34 with a 28px
    three-dot glyph. TradingView's row also carries an Estimates pill, which this view does not
    draw, so its Segments no longer fits under an 898 area (re-measured 2026-10-31: 897 in the
    menu, 898 in the row); ours follows that step. Below it, any pill that no longer fits joins
    the menu whole; a pill is never clipped. The
    `•••` pill opens a menu of the hidden tabs flush under it, its left edge on the pill's; the
    pill is committed while its menu is open (as on TradingView, pointer over it or not) and while
    it holds the open tab. The menu is TradingView's (`financials-overflow-menu`,
    re-measured 2026-10-27 at 801 and 1101): `fin-menu-bg`, radius 6, a `0 2px 4px` shadow at 20%
    black (40% in dark), padding 6 0, an aria-hidden "More" title in `fin-menu-title` caps, and 32px rows of
    14px `fin-ink` hovering `fin-fill` with `fin-overflow-hover-ink` (`#c9c9c9` in dark), as wide
    as the longest label + 26. No row is committed. Share
    holds the Financials bar's trailing end (a fund's two pills never overflow), so the menu stays
    inside the analysis area at every desktop width (swept at areas 418 to 897).
    A desktop window only: a phone window has no `•••` pill (Phone, tab pills).
  - Under 548 (TradingView's breakpoint class on its Capital structure card, re-measured
    2026-10-31 at areas 547 and 548): Capital structure stacks, the waterfall at the card's full
    width and the legend 12 under it.
  - Under 548 (TradingView's `@container content-container (min-width: 548px)` on its tables,
    re-measured 2026-11-07 at areas 547 and 548): every period table's label column is 200 (Statement
    table) and the payout history's row minimum is 604 (Dividend payout history, below).
  - A window of 767px or less: the phone rules below.
- Revenue to profit conversion follows TradingView's in-chart rule, a container query on its
  analysis area read from its stylesheet on 2026-10-24: five columns under 548px and at
  958–1213, eight at 548–957 and from 1214. The five are Revenue, COGS, Gross profit, Expenses &
  adjustments and Net income (Phone, below). So the two-card layout of an area from 958 to 1213
  (cards 427 to 534.5 wide) folds, as do one-column cards under 548. A phone window keeps the phone
  page's window rule (Phone). TradingView's symbol page applies the same rule to its window at
  568, 1024 and 1280.
- Bar spacing follows TradingView's in-chart view, which keys it to the analysis area. The values
  come from its `Breakpoint` list and its stylesheet, read 2026-10-24, with bars measured at areas
  of 451, 551, 751, 951 and 1566.
  - The column gap is 48 from a 958px area, 32 at 702–957, 24 at 300–701 and 16 under 300.
  - The least gap between two bars is 4 at a gap of 48 or 32, 2 at 24 and none at 16.
  - Grouped bars take half the column gap as their padding and half the least gap as their
    inset floor (Charts). The same applies to every grouped bar chart: the Overview cards,
    Statements, Statistics, Earnings and the Dividends tab.
  - Segments' stacked bar takes the whole gap.
  - The fund Profile's Dividends chart follows TradingView's fund page instead: a container query
    on the same area at its symbol-page steps, 48 above 979, 32 at ≤979, 24 at ≤767 and 16 at
    ≤479.
  - Examples (AAOI, re-measured 2026-11-01): at a 451 area Performance draws 14.609 bars in
    57.203 columns and Debt level and coverage 12.328 in 66.969, as TradingView's. The desktop
    rule's padding of 24 left 1px bars. An 801 window gives that 451 area, as TradingView's does
    (the widget bar column is 350). At a 751 area Performance draws 38.609 in 117.203. At a 951
    area, where the floor no longer holds, Performance draws 56.922 and 56.906, Debt level 40.891,
    on TradingView's slot / 22. Every width is a whole layout unit (Charts, Grouped bars).
  - A phone window keeps the phone rule (Phone).
- Dividend payout history (the Dividends tab's and the fund Profile's; TradingView's in-chart list
  re-measured 2026-11-07, AAPL at windows 801 to 1916 and SPY at 801 to 1916): the row is at least
  774 wide, 604 under a 548 area, and a wider area stretches it; under its minimum the list
  scrolls sideways inside the area with no scrollbar (AAPL: 751 wide over 774 at 1101, 551 over
  774 at 901, 451 over 604 at 801). Text tops: the head's Ex-dividend date at +14, centred on a normal line above a 5px margin,
  in a box one track wide from +20 that runs 20 into the next track, so it stays on one line; the
  other heads at +10; a row's date at +9 and its other cells at +11, on 18px lines (at a ratio of 2
  the text sits half a pixel lower, +14.25, +10.5, +9.5 and +11.5, as TradingView's).
- Statement row (Statements tab; TradingView's in-chart row measured 2026-10-24 and 2026-10-26,
  each width loaded fresh):
  - The statement pills (Income statement, Balance sheet, Cash flow) and the Annual | Quarterly
    segment share one row, the segment at its right end, at least 40px past the last pill
    (TradingView's two 20px column paddings).
  - When they do not fit together, the segment takes its own row 16 under the pills, at the left,
    and the table follows 12 under it. This is a content fit, not a breakpoint: TradingView wraps
    it under a 680.68 area (20 + 415.68 of pills + 20, beside 20 + 185 of segment + 20; area 680
    wrapped, 681 did not), and so does ours with the same pills.
  - A pill that does not fit the row joins a `•••` pill whole, in the tab bar's grammar: 8px after
    the last visible pill, the same menu flush under it at its left edge, and the `•••` pill
    committed while its menu is open or while it holds the open statement. A pill is never
    clipped. TradingView moves Cash flow into its `•••` under a 455.68 area (455 in the menu, 456
    in the row), and so does ours.
  - A desktop window only: a phone window scrolls the pills sideways (Phone, statement pills).

**Phone** (a window of 767px or less; drawn on the 390px frames of `financials-view.html`,
`financials-statements.html`, `financials-overview.html` and `financials-profile.html`;
TradingView's phone pages measured 2026-10-19 at 390 with an iPhone 13 user agent, and at 480, 600
and 767 where a rule steps).

- The rules follow the window, as TradingView's phone pages do, not the analysis area: a 750px area
  on a desktop window keeps the desktop ones, whose bar spacing and Revenue to profit conversion
  follow the area (Layout). At phone width the area rules for the side gap (20, under 1214), the
  card column (under 958), Capital structure and the donut cards (under 548), the Key facts steps
  (under 958 and 548) and the fund stat steps (under 702: one per row at 16px) also apply. The
  `•••` pill's rule (Segments under 898) does not: the tab pills scroll sideways instead. Nor does
  the first-content top's 16 (under 1214): TradingView's phone pages put the first content 32
  under the pill row (re-measured 2026-11-01 at 402 on AAOI's Overview, Earnings and Statistics),
  so ours keeps 24 under the tab bar's 9px margin (33). The section gaps and a section's
  description take the narrow area's values, as TradingView's phone pages do (re-measured
  2026-11-01 at 402 on AAOI: 48 between Overview sections, 32 in Segments, the description
  14/18), and the donut cards stack as under a 958 area (Ownership, Summary and KO's Dividend
  summary at the same places in the 362 card).
- The entry is ☰ Menu → Watchlist (the widget drawer), then the details header's Metrics. Choosing
  a row closes the drawer and the view fills the window under the 56px header.
- Touch targets: Back to chart is 44 × 44 around its 28px glyph (7px a side), overhanging the 34px
  header row 5px above and below so the header stays 56px; its right margin (−5) keeps the glyph
  3px inside the content edge, where the 34 × 34 button has it. The drawer's Metrics button is
  44 × 44, the size of the drawer's close button; its disabled neighbours stay 38. The chart pagers
  are 44 × 44 around their 18px glyph.
- Period tables (Statements, Statistics, Earnings, Dividends, Segments): the frozen label column is
  200px, so the newest period and TTM show beside it, their values ending at 274 and 370 as on
  TradingView; a label past 168px ends in an ellipsis.
- Tab pills (decision 6 of Phase 7, 2026-10-20; TradingView's phone row measured 2026-10-20 with
  an iPhone 13 user agent at 390, 480, 600, 767 and 768):
  - Every pill sits in one row that scrolls sideways to the window's right edge. There is no `•••`
    pill and no Share. The tab bar neither measures nor hides a pill: the under-898 overflow rule and
    the clipped-pill rule are for a desktop window. TradingView's own row switches at the same 767/768
    step: at 768 it shows Share and an overflow pill.
  - The row's padding is 4px 20px against a −4px −20px margin, and it has no scrollbar.
  - After the search button the row clips at x 63, 9px past the button. TradingView lays a 9px strip
    of page colour (54–63) over its scroller; clipping there draws the same pixels and leaves the
    button's focus ring whole.
  - At rest Overview starts at 75, after the 34px search button and the divider at 64. The divider
    shows until a pill scrolls over it. Scrolled to the end, Segments ends at 370.
  - Choosing a pill that is not wholly in view scrolls the row to centre it between x 20 and the
    window's edge: its centre is at 205 at 390 and at 250 at 480. This holds for a tap, an arrow
    key, or a link in the content. A pill already wholly in view does not move the row. This is
    where TradingView's row rests after the same choice, which there loads a page. Measured
    there: Statements 0, Statistics 150, Dividends 259, Earnings and Segments at the end.
  - The arrow keys, Home and End move between all the pills, and selection follows focus, as on
    the desktop bar.
  - The fund's two pills (Overview, Holdings) take the same row from x 20, with no search button,
    divider or Share, and fit at every phone width. TradingView's fund pages have no pill row:
    Profile and Holdings are page tabs there.
- Statement pills (Income statement, Balance sheet, Cash flow): one row that scrolls sideways under
  the window's edges, as TradingView's phone row does: padding 4px 20px against a −4px −20px
  margin, so it spans the window, with no scrollbar. At rest Income statement starts at 20 and
  Cash flow runs past the right edge; scrolled to the end, Cash flow ends at 370. A pill the arrow
  keys reach scrolls in whole, 20 inside the edge (`scroll-padding-inline: 20px`). The Annual |
  Quarterly segment takes its own row 16 under the pills, at the left, and the table follows 12
  under it.
- Paged charts (more than seven columns): the pagers leave the plot's sides for a row 8px under
  the x labels, ‹ at the left edge and › at the right, so the plot takes the content width and a page's seven columns keep a
  pitch of about 40 (TradingView 40.4; AAOI's 38.99). The year labels no longer touch. The row is
  44 tall, the pagers' height.
- Grouped bars, the large charts' (Statements, Statistics, Earnings, the Dividends tab) and the
  Overview cards' alike, follow TradingView's phone bars, read from its CSS: each bar stands
  between two flex spacers that shrink with it, floored at 1px at ≤767 and at none at ≤479 (a
  desktop window: Layout). So the column gap, 24 (16 at ≤479), is the padding, and the inset is max(floor,
  slot / 22) a side. AAOI at 390: Statements 4.18 bars in 4.6 slots at a 38.99 pitch
  (TradingView 4.2 in 4.6), Performance 13.17 in 44.98 (13.19 in 45), Debt level and coverage
  11.75 in 54.76 (11.72 in 54.77), where the desktop rule left 1px. Financial position analysis'
  two bars abut at every width, as TradingView's do: 62.3 each at 390 (62.31), capped at 80
  wider.
- Revenue to profit conversion at a window of 567 or less is TradingView's five columns: Revenue,
  COGS, Gross profit, Expenses & adjustments, Net income. Expenses & adjustments is one decrease
  from the Gross profit level to the Net income level (AAOI 2025: −175.14 M); its tooltip and the
  card's accessible name read it so. At 568 and wider it is all eight. AAOI at 390: a 54.76 pitch,
  the axis −160 M to 480 M by 160 M as TradingView's, the labels wrapped to "Expenses" / "&" /
  "adjustme" / "nts" as TradingView breaks them. A desktop window follows TradingView's in-chart
  rule on the analysis area instead (Layout).
- Holdings follows the analysis area, as on a desktop window (§ Fund Profile, Holdings tab): under
  702 the table scrolls sideways, with no scrollbar, under a frozen 160px Symbol column, then three
  figure columns of at least 140 (580 in all at 390), with the `fin-seam` seam once it has
  scrolled 5px. Symbol shows
  the logo and the ticker; the name is visually hidden after a ticker and stays for screen readers,
  and a row without a ticker shows its name. A hovered row fills the frozen cell too. Each unit ends
  inside its column.
- Returns: the table scrolls sideways under a frozen 200px label column with the `fin-seam` shade,
  then six 144px periods (1,064 in all at every phone width), cells inset 20 as on the desktop
  table: TradingView's phone Returns. TradingView draws no seam on it; ours takes the shade every
  frozen column takes here. The frozen label keeps its text centred in the 41px row.
- Dividend payout history (the fund's and the stock Dividends tab's): the row keeps its grid and
  scrolls sideways at TradingView's phone minimum, 604px at a window of 567 or less (five 116.8
  tracks: Record date at 132.8, Payment date at 249.6, Amount ending at 426.3, Frequency at 499.2)
  and 774 at 568–767. No column is frozen. "Ex-dividend date" (109.33 at 14px) stays on one line:
  its box is one track wide (116.8) from +20, running 20 into Record date's track, as
  TradingView's (re-measured 2026-11-07 at 402 and 767; the in-chart rule, Layout).
- What's in the fund: the sunburst comes first and the exposure list follows, as TradingView's
  phone page draws them; the DOM keeps the list first, so a screen reader reads the figures before
  the image. The list starts 32 under the 200px circle (TradingView 32): the box's last 15px, the
  hanging labels, reach into the gap. Loading, a 200 circle stands first with the list rows 32
  under it, so nothing moves when the data arrives.
- Sunburst: the 320 × 344 box draws at 200 × 215, the drawing scaled × 0.625 as TradingView's phone
  page scales its own. Text sizes are box units, so they render at TradingView's phone sizes: the
  labels 10px on a 16px line (25.6 units), the centre title 12px; the arc label and the gaps scale
  with the box. Centred in the content, the box sits at x 95 and the labels end by x 338.

**Charts are hand-built SVG.**

- The grid tone is `fin-chart-grid` on every chart: `#f2f2f2`, and `#222222` in dark (TradingView's
  `--color-cold-gray-800`, re-measured 2026-11-06 at 801, 1101, 1301 and 1916; it read `#1a1a1a`
  on 2026-10-31), under the `#303030` row rules (re-measured 2026-11-07 at 1916 and 801).
- Row rules come in two tones in dark, as TradingView's: the statement tables and the payout
  history keep `fin-rule` (`#303030`), and the fund's Returns, Top 10, What's in the fund,
  Breakdown by region and Holdings rows take `fin-rule-soft` (`#222222`, TradingView's
  `--color-cold-gray-800`; re-measured 2026-11-07 on SPY at 1916, `#1a1a1a` on 2026-10-31). Both are `#f2f2f2` in light. The Holdings head keeps `fin-rule-strong`.
- Card charts: five grid rules, TradingView's 1px rule boxes centred on 7.5/40/72.5/105/137.5 as
  a large chart's, each edge snapped half up to a device pixel (pixel rows 7/40/72/105/137 at a
  device pixel ratio of 1, 39.5–40.5 and 104.5–105.5 at 2), and the zero rule as an ink baseline
  with a bold `0.00` when TradingView's arithmetic lands it on exactly 0 (`boldRuleIndex`). Every
  TradingView card passes `HIGHLIGHT_ZERO_LINE` (`value === 0`) to its right value axis, and its
  DetailsChart adds the rule values up in floating point: the bottom rule is 0 when zero is at the
  bottom, else −step × the bands under zero rounded to 10 decimals (`fixComputationError`), and a
  rule is the bottom rule plus its index times the raw step (read from its bundle 2026-11-06).
  Zero on the bottom rule is always bold; zero higher up is bold only when the raw step has no
  float noise. AAOI's Quarterly EPS (−0.16 … 0.16, a step of 8 × 0.01 = 0.08) bolds its middle
  rule; its Annual EPS (−1.20 … 1.20, 6 × 0.1 = 0.6000000000000001) keeps five grid rules and a
  regular `0.00`; RIVN's all-negative Annual EPS (0 … −6.80) keeps its top rule plain while its
  Quarterly (0 … −0.80) bolds it. The rule reproduces all 74 right-axis cards of AAOI, KO, RIVN,
  INTC and LCID in both modes at 1916 (EPS, Revenue, Performance, Revenue to profit conversion,
  Capital structure, Debt level and coverage, Financial position analysis, and KO's and INTC's
  dividend card). The dot plot, the bar/line cards and both waterfalls read it. Card line points are r 2.5 with a 1.5
  stroke (tv-04).
- Value rows (TradingView's DetailsChart, measured live 2026-10-26 and 2026-11-01, AAOI and KO at
  801 to 1916): its pane is 129px from under the top rule's pixel row to the bottom rule's, so
  values map onto rows 8 / 40.25 / 72.5 / 104.75 / 137, 32.25 apart, on cards and large charts
  alike (AAOI's 2025 stack tops out at 14.53; Statements' bars of both signs start on 104.75).
  The rules stay where they are drawn. The labels sit where TradingView's HTML labels do (live
  2026-11-07, AAOI at 1916, ratios 1 and 2): each is a line box, 16px on a card and 17px on a
  large chart, a y label's starting 8 above its value row and the x labels' at 145. Its
  alphabetic baseline is the box top plus the offset an HTML line box with the label's font
  measures at the window's pixel ratio (`useLabelBaseline`, preview.js on the gallery): 12 on a
  card and 13 on a large chart at both ratios on macOS, Chromium rounding the font's ascent and
  half-leading to device pixels (11 + 1 at a ratio of 1, 10.5 + 1.5 at 2 on a card). A card's y
  labels ink rows 4–11 / 36–43 / 69–76 / 101–108 / 133–140 and its x labels 149–156 at a ratio
  of 1 (8–24 … 266–282 and 298–314 device rows at 2); a large chart's 12px labels end a row
  lower (4–12 … 133–141 and 149–157), every chart alike. Another font sets its own offset. Capital structure's pane runs 1 to 130; the fund
  Profile's Dividends takes a large chart's frame, its rules, pane and label boxes too (TradingView's
  SPY at 801, 2026-11-07: rules 7 / 40 / 72 / 105 / 137, bars to 137, ink 4–12 … 133–141 and 149–157).
- Large charts (Statements, Statistics, Earnings, Segments, Dividends): every rule in the grid
  tone and a regular `0.00`. A history of more than seven periods pages by seven between ‹ ›
  pagers ("Earlier periods", "Later periods") centred on the plot; the newest page is the default
  and its › is `aria-disabled`. Seven periods or fewer draw no pager: the plot takes their
  2 × (28 + 8) and the periods divide it, the first at its left edge, as TradingView's filmstrip
  (`hasOverflow`: more columns than its seven visible items; re-measured 2026-11-01: CRWV's four
  Statements years 4 × 356.66 and six Earnings years 6 × 239.36 from x 40 at 1916, KO's seven
  Dividends years 7 × 198.63, AAOI's seven Segments slots 7 × 202.34 and 7 × 48.78 at 801, none
  with a pager; AAOI's ten Earnings years and every Quarterly chart keep 28 × 145 pagers at x 40
  and x 1498). The forecast hatch starts on its first column's edge in either layout.
- Grouped bars: slot = (pitch − gap) / n, inset max(floor, slot / 22) a side (TradingView's two
  spacers, 4 beside an 80px bar), cap 80; one rule for every paged chart and card. Every bar
  starts on the zero value row, both signs, with no gap, and is at least 1px tall, TradingView's
  `height: max(h, 1px)`: a 0 or a value under a pixel stands 1px on the zero row (an exact 0 on a
  top zero row hangs under it), and a drop under a pixel keeps its lower edge on the value and
  rises 1px across the row, rounded below (AAOI's 2019 operating cash flow, −1.75 M on a 220 M
  step). The gap and the floor follow the analysis area (Layout): 48 and 2
  on a 1566 area. Phone, above, covers a ≤767 window. A bar is at least 3px, as TradingView's
  (`min-width: 3px`). A group then wider than its column centres on it, as TradingView's flex row
  does: AAOI's Statements at a 450 area draw five 3px bars 5 apart from +7.32 in a 37.64 pitch.
  Financial position analysis' bars abut with no inset, as TradingView's do, and keep the cap.
  The columns and bars are laid out as Chromium lays out TradingView's flex boxes, in layout
  units (a 64th of a device pixel; `layoutBarColumns`), so each edge lands on TradingView's unit
  and snaps to the same pixel: an edge on 208.5 paints from 209 on both. A large chart's columns
  (Statements, Statistics, the Dividends tab) are an equal share each, 1/7 on a page of seven or
  1/n on a history of n ≤ 7, the units left over spread one a column from the last. A paged
  grouped chart (Statements, Statistics, Earnings) is TradingView's filmstrip: every column on one strip, each a seventh of the plot floored
  to a layout unit, the strip scrolled by whole device pixels, to its end on the newest page (its
  snapped width less the plot's) and back a page at a time by the plot's `offsetWidth` (its width
  rounded to a whole pixel, as TradingView's FilmstripWrapper pager adds ±`offsetWidth` to
  `scrollLeft`), stopping at 0 (`layoutPageColumns`). AAOI's ten Earnings years at 1916: 194.875 a column, the strip scrolled
  1949 − 1364 = 585, so 2022 starts 0.375 left of the plot; at 1301 it starts 0.203 right of it.
  The Dividends tab and Segments keep the divided page when paged: TradingView's are not paged
  logged out (KO's seven Dividends years, AAOI's seven Segments slots), so they are not measured.
  Bars, x labels, the hover band and the forecast hatch follow the strip's columns (re-measured
  2026-11-01 at 801–1916 and a real ratio of 2, and 2026-11-06: 133 scroll offsets, among them 1
  on the earlier page of fourteen quarters at 801–1916 and 0.5 at a ratio of 2, and 952 painted
  bar edges equal). A card's, a waterfall's and the fund chart's are sized from
  their bars and shrink or grow alike, the remainder spread the same way (Performance at a 951
  area: 157.203125 and 157.1875 columns). Inside a column the spacers and bars shrink in
  proportion to their widths, a spacer to its floor and a bar to 3px, and the units left over go
  to the first bar (56.921875 then 56.90625). Measured on 58 of TradingView's charts at 801–1916
  and a device pixel ratio of 2 (128 units a px): every column and bar box equal. Segments' stack
  keeps its centred float layout (not measured).
- Bar edges (re-measured 2026-11-01, AAOI and SPY at 1916): TradingView's bars are CSS boxes,
  which Chromium paints with every edge on a whole device pixel, round half up; an SVG path at
  the same place would blend its fractional end rows. So every bar, waterfall step and stack
  segment snaps its edges to the screen's device pixel ratio (`buildBarPath`'s `pixelRatio`, the
  `useDevicePixelRatio` hook) and takes its corner radius from the snapped box: Performance's
  2021 revenue bar, 70.641 to 104.75, fills rows 71–104 at a ratio of 1 and 70.5–105 at 2, as
  TradingView's; a stack segment that snaps to no height draws nothing (AAOI's 0.32px 2025 top).
  A rounded bar (grouped, bar-line and fund dividend charts) is a `<rect>` with `rx` on both ends,
  run past its square end by the radius and clipped to its box (`BarMark`): Chromium draws a rect
  with `rx` as a rounded rect, which GPU raster covers analytically, as it does TradingView's
  `border-radius` box (0 pixels differ on 84 bars at ratios 1 and 2, software and GPU raster),
  where a path's curves take quantized coverage (a corner 97 / 152 / 101 against 54 / 177 / 55,
  re-measured 2026-11-06). Waterfall steps have no radius and stay square paths. The specimens
  draw the rows of a ratio of 1 (their rules: `preview.js` snaps them to the window's ratio). The
  app lays a chart out again at each ratio (its plot and columns move by a 128th, then snap), so
  the waterfall, Capital structure and paged Statements and Statistics specimens copied from the
  app at 1916 also carry its markup at a ratio of 2 (`data-r2`: bars and their clip boxes,
  connectors, rule widths, label x, hatch boxes), which `preview.js` applies at 2. Rules are TradingView's 1px rule boxes drawn as rects on device pixels, not
  `crispEdges` lines: with GPU raster (system Chrome, what Selenium and users run) a line on a
  whole row at a ratio of 1 paints two half-tone rows, which the software-raster headless shell
  hides (re-measured 2026-11-01). DPR-2 parity is judged only on a real device scale
  factor (`--force-device-scale-factor=2`, a context with `viewport: null`): there TradingView's
  bars match device-pixel rounding 80 of 81 times and its rules paint 39.5–40.5, while
  Playwright's `deviceScaleFactor: 2` emulation paints CSS boxes on whole CSS pixels (65 of 66)
  and SVG on device pixels, so it reports half-pixel differences no screen shows.
- Stacked bars (Segments, TradingView's stack measured 2026-10-12): one bar per column,
  clamp(3, pitch − gap, 116) wide and centred, with no slot inset. The gap follows the analysis
  area on a desktop window, as TradingView's in-chart Revenue tab does (Layout): 48 from 958, 32
  at 702–957, 24 at 300–701, 16 under 300. A phone window steps by the window: 24 at ≤767, 16 at
  ≤479.
  Segments are square and stack bottom-up in series order (series 1 at the bottom) from the zero
  value row, like every bar; only values above zero draw, with no 1px minimum (TradingView's
  stacks have none). The stack is clipped to
  one outline whose rect runs from its top to 4px under the base with a 2px radius, so only the
  top corners round, however thin the top segment. With 7 columns or fewer there are no pagers,
  the plot takes their space and the columns divide it (pitch = plot / count): ACHR's one year
  draws one 116 bar centred on the whole plot.
- Value axes. Every chart takes TradingView's axis rule, measured 2026-10-11 from its page bundle:
  Statements, Statistics, the Earnings and Dividends tabs, and every Overview chart (Valuation
  ratios, Performance, Revenue to profit conversion, the Earnings dot plots, Dividend history,
  Debt level and coverage, Financial position, and Capital structure's bar heights).
  - Five rules, four bands, zero always on a rule except on an axis without zero (below). The
    axis covers every value of every series in every column the chart holds, not the visible
    page, so paging never changes it.
  - A stacked chart's column value is its positive total: the axis spans the largest sum of a
    column's values above zero, over every column held (AAOI 2025, 455.72 M, gives 0–480 M by
    120 M; JPM's 185.58 B of positive segments gives 0–200 B by 50 B). Zero and negative
    segments are not drawn and add nothing.
  - One sign: zero is the bottom rule (all values positive) or the top rule (all negative), and
    the step is the largest magnitude over four bands.
  - Both signs: the larger side takes two or three of the four bands, ⌈3 × its share of the
    span⌉, and the smaller side the rest. Each side computes its own step. The axis takes the
    smaller step when it reaches both extremes, or when the two are equal; otherwise the larger.
  - A step is the range over its bands, rounded up. The candidates, in order: one significant
    digit, half steps of the first digit, two significant digits, half steps of the second digit.
    The first that wastes less than 15% of the axis wins (bands × step − range < 0.15 × bands ×
    step); if none does, the last stands. Digits count from the units place, so every raw step
    from 0.01 up to 1 starts at tenths: 0.071 → 0.1, 0.1, then 0.08.
  - Rule values are multiples of the step from zero, rounded to 12 significant digits.
  - An axis without zero (TradingView's `considerZero: false`, read from its chart props): every
    percent line, the Dividends tab's yield and the cards' net margin and dividend yield. The
    value nearest zero, floored to half of its second digit, is the bottom rule (the top when all
    are negative), and the step spans the rest over four bands by the rule above. Values of both
    signs keep zero on a rule. AAPL's FY2020–FY2025 yields (0.71 … 0.40%) give
    0.35 / 0.45 / 0.55 / 0.65 / 0.75%; TradingView's 2006–2025 window, which has zero years, gives
    0.0 … 2.4% by 0.6, and its Overview Dividend history card over 2021–2025 0.35 … 0.63% by 0.07.
    AAPL's FY2021–2025 net margin (23.97 … 26.92%) floors to 20 and reads 20 / 22 / 24 / 26 / 28%;
    AAOI's (−74.88 … −8.39%) reads −8 / −25 / −42 / −59 / −76%.
  - It reproduces TradingView's axes for AAOI (Annual EPS 12/8/4/0/−4, revenue 0–6 B by 1.5 B;
    Quarterly EPS 1.05/0.70/0.35/0/−0.35, revenue 0–640 M by 160 M), AAPL, NVDA, MSFT and KO
    Annual, and the AAPL Dividends tab (DPS 0–1.04 by 0.26, yield 0.0–2.4% by 0.6). It also gives
    the gallery's Overview Annual revenue axis (1.20 B by 300 M).
  - It reproduces every axis TradingView drew on the Statements, Statistics and Overview pages of
    AAOI, AAPL, KO and NVDA, Annual and Quarterly (112 drawn axes, 102 distinct, 2026-10-11); the
    Phase 2/3 rule matched 60 of the 112. AAPL quarterly income 0–160 B by 40 B (not 144 B by
    36 B), KO's balance sheet 0–120 B by 30 B (not 108 B by 27 B), AAPL's Debt level 0–160 B by
    40 B (not 140 B by 35 B), Valuation ratios' P/S 0–10 by 2.5 (not 9.6 by 2.4). Capital
    structure's bars stand at TradingView's heights (NVDA's 5.56 T at 92.74% of a 6 T axis).
  - Every column, not the page: MRNA's quarterly cash flow on TradingView reads −1.60 B … 1.60 B
    by 800 M, set by its oldest quarter; the newest seven alone would give 1.20 B by 600 M. A
    history longer than TradingView's logged-out window (5 years, 8 quarters) can therefore read
    coarser than its logged-out page: KO's 29 quarters of cash flow give ±16 B where TradingView's
    eight show ±7 B. A page with no values keeps the axis of the periods around it (AAOI
    Statistics, 2019–2025). A chart with no value in any column draws no value labels and its
    rules cross the whole plot, as TradingView's (its logged-out AAOI Statistics chart, every
    value locked or null, re-measured 2026-11-06: seven 212.28 columns across 1486).
  - Percent rules print at the decimals the rules need: "0.0%, 0.6% … 2.4%", "0.35% … 0.63%",
    "0.35% … 0.75%". Each rule counts its decimals after rounding to two, so an axis never
    prints more than two and a rule is never shown with fewer decimals than it has.
- Waterfalls join bars with a dashed connector on the 1px row above the level: TradingView's
  `border-top: 1px dashed` on a box from its column's content centre, the plot / column count
  long (104.34375 on AAOI's 834.8125 plot of 8). Chromium paints it as a line between the box's
  ends rounded to device pixels, dashes 3 border widths long and the gap fitted so the line
  starts and ends on a dash (`layoutDashedBorder`: 2.1 on a 105px line), anti-aliased; drawn the
  same way it equals TradingView's pixels at a ratio of 1 and 2, both themes. A negative
  subtotal is hatched as TradingView's: its `repeating-linear-gradient(-45deg, transparent 0 11px,
  fin-bar-hatch 11px 12px)` on an HTML box over the painted bar, which Chromium snaps to device
  pixels before it samples the stripe, so each row has one crisp light pixel a stripe
  (`#bbd9fb` on `#3179f5`, `#0c3299` in dark); an SVG pattern spread it over three. A waterfall
  bar is 1px taller over its upper end, TradingView's
  `padding-top: 1px` (Revenue 11.906 to 104.75 for a value row of 12.906), except a hatched
  subtotal and Market cap under Debt. A category label wraps at its column's width less TradingView's 2px label padding a side, between
  words and after a slash; a word wider than that breaks inside it, as TradingView's labels do
  (`word-break: break-word`). At a 451 area (pitch 66.96) "Expenses & adjustments" reads
  "Expenses &" / "adjustment" / "s", as on TradingView.
- A large chart's period label (Statements, Statistics, Earnings) sits in its column less
  TradingView's 5px label padding a side: it wraps at its space once its rendered width + 10
  passes the pitch, into two 17px lines, and the chart grows 17 (179). "Q4 '24" (38.88) wraps on
  TradingView and here at areas 451 and 490 (pitches 37.41 and 42.98) and not at 551 (51.69).
  Years have no space and never wrap; Segments and the Dividends tab draw years only.
- Earnings has two grammars, one per surface:
  - The Earnings tab is the paged two-series bar chart (tv-22). Each period pairs a reported bar
    (`viz-reported-eps` / `viz-reported-revenue`) and an estimate bar (`viz-estimate`; its legend
    swatch and row accent are `viz-estimate-mark`). Forecast periods sit under the hatch with the
    `FORECAST` chip, and hover shows the two-column series tooltip. Annual shows every reported
    year and at most four forecast years (AAPL, NVDA and KO show four of the five the quote
    document holds; AAOI its three). Quarterly shows every reported quarter in the scanner's
    earnings history and the next four (AAOI: Q1 '21 to Q2 '27, 22 + 4). The chart pages seven
    columns and opens on the newest page; the table holds every column and opens scrolled to the
    newest. Each metric block has its own segment and pager, and the tab opens on Annual.
  - The Overview Earnings cards are dot plots in both Annual (the default, as TradingView's logged
    out on 2026-11-06; tv-08 showed a stored Quarterly) and Quarterly (the four newest reported
    periods and the next). Actuals are 16px dots filled `viz-beat` or
    `viz-miss`; estimates are 1px hollow rings in `fin-ink-muted`. Hover shows the one-list
    tooltip.
- Forecast columns sit under a −45° hatch from the first unreported period to the page's right
  edge, with a `FORECAST` chip (11/600, tracked 0.55) centred on the zone 8px above its bottom
  rule.
- The Dividends tab chart:
  - DPS bars in `viz-series-1` on the right axis, one-series cap 80;
  - the FY yield line in `viz-series-2`, 3px with r 4.5 hollow points, on the left axis
    (right-aligned at its width);
  - each axis over every year the chart holds, the DPS axis zero-based and the yield axis
    floored at its lowest value (Value axes above);
  - no period control: annual only.
- Hover paints a column band over the whole plot. The tooltip (TradingView's `#2b2b2b` with white
  ink in both themes) is centred on the column, 4px above the top rule, with a 12 × 4 notch. It
  fades in over 150ms, linear, as TradingView's does: on first show and again on each new column.
  It jumps to the new column without sliding and leaves at once. A donut's or the sunburst's
  tooltip shows at once, because TradingView's pie tooltip does not fade (re-measured 2026-10-27). Under `prefers-reduced-motion` it shows at once. Rows are 18 tall; the unit is
  11/16, tracked 0.4px:
  - The series tooltip (Statements, Statistics, Dividends, the Earnings tab) is two columns with
    dots. On Dividends the yield row reads "Dividend yield (FY)", without the legend's " %".
  - On the Earnings tab its rows are:
    - Date: no dot, shown only when a report date is known;
    - Reported;
    - Estimate;
    - Surprise: no dot, `viz-beat`/`viz-miss`. A positive amount and percent are unsigned, and
      the percent sits in brackets.
  - The Overview Earnings dot plot's tooltip is one list: Date / Actual / Estimate / Surprise, in
    17px lines of TradingView's `#dbdbdb` in both themes.
  - An upcoming period shows its Date (when known) and its Estimate. A period with no value prints
    — with no unit.
  - A Date comes from the quote websocket's report dates (eight per cadence), so a period older
    than the newest eight has no Date row. The first forecast period takes the next report date.
    Without the websocket, Quarterly dates only the newest reported quarter and the next one.
  - On Segments the rows are the hovered column's series that have a value, in series order, each
    with the currency unit. There is no Period row, no total and no — row; the period is in the
    chart's accessible name and the table. A zero prints its row and draws nothing. A column with
    no value draws the band and no tooltip.

**Segments tab** (`financials-segments.html`; TradingView's tab measured 2026-10-12, its data from
the quote websocket).

- Two blocks, "By source" and "By country", 48 apart, the first at the first-content top. A block is
  its title (16/24/600 at x40), the paged stacked chart 5 under it (chart padding 5 20 48), the
  chip legend 8 under the band, and the table 48 under the legend. Each block pages on its own.
  The 48s are TradingView's spacing-5 at a 1374 area or more: 40 under it, 32 under 1214 and at
  phone width (Layout).
- Data: `revenue_seg_by_business_h` and `revenue_seg_by_region_h`, values as published, every
  fiscal year the document holds (AAOI 16 years, 2010–2025; AAPL, KO, JPM, NVDA and TSM 20).
- Series order is TradingView's: scan the years newest first, entries in the order sent within a
  year; a label takes its slot at its first value ≥ 0 (AAOI 2024 lists Fiber-to-the-Home and
  Other, 3.00 K, before Other). The order is never sorted by value. Series n takes
  `viz-series-((n − 1) mod 19 + 1)` in its bar, legend dot and table accent (KO By country's 14th
  chip is `viz-series-14`).
- Negative values are not values: a negative is treated as no value, so it draws nothing, adds
  nothing to the axis, has no tooltip row and prints — in the table. A label with no value ≥ 0 in
  any year has no row, chip or colour. JPM's Reconciling Items, negative in 19 of 20 years, keeps
  series 8 through its one positive year (2012).
- Chart: the stacked bars and the stacked axis rule (Charts, above), seven columns a page from
  the newest, 12/17 y labels right-aligned at the SVG edge in their line boxes (Charts), x labels
  centred in theirs from 145. Pagers: "Earlier periods" / "Later periods", `aria-disabled` at either end so
  the pager keeps focus; AAOI pages 2019–2025, 2012–2018, 2010–2016.
- Legend: every series in series order, historic ones included (AAPL's 13, KO's 14, JPM's 12),
  wrapping and centred. No hover state; a click changes nothing (TradingView un-charts a row).
- Table: the period-metrics table with one static year cell per fiscal year (no glyph, no date
  line), every row charted, cells in the compact figure format ("490.00 K", "3.00 K", "—"). It
  opens scrolled to the newest columns with the drawn 4px thumb; a history shorter than the wrap
  pins its columns to the right edge and draws no thumb. The table is named "Revenue by source"
  or "Revenue by country"; the chart, "By source revenue, stacked by segment, 2019 to 2025", or
  "…, 2025" when it holds one year.
- Narrow areas: the blocks sit `--fin-rhythm-spacing-5` apart and each table that far under its
  legend, 32 at a 750px area (a 1100px window); the 370 frozen label column stays. At that area
  Segments sits in the `•••` pill and a stacked bar is the pitch − 32 (the stacked bars' gap, 32
  at 702–957; the pitch follows the platform's font). The gallery's 750 frame
  (`financials-segments.html`) draws it.

**Overview Segment revenue** (`financials-overview.html`, `financials-charts.html` § donuts).

- Two cards, "By source/business" and "By country", each with the meta "Period: <year>", the
  newest period of its breakdown, and the card help glyph (decorative, as on every card).
- The donut shows the newest period only: its segments with a value above zero, largest first,
  coloured by that rank (`viz-series-1`, 2, …), from 12 o'clock clockwise, each its exact share of
  the positive sum with no minimum arc (AAOI 2025 By source 53.79 / 42.93 / 3.01 / 0.27, the last
  about 1px; By country 57.52 / 38.22 / 4.25). No track, no centre text, 160 with a 24px ring, 26
  under the head.
- The legend lists exactly the drawn segments in donut order, 8 under the donut.
- Tooltip: the app's donut tooltip, 4px above the pointer: label, value, currency unit and the
  bracketed percent. The percent is TradingView's: the value over the sum of every value of the
  period, negatives included, with up to two decimals and trailing zeros dropped ("43%", "39.9%").
  JPM's Commercial & Investment Bank reads 43% on a 42.27% arc, so one card's percents can add up
  past 100.
- A breakdown that is none or absent, or whose newest period has no value above zero, shows the
  card line 8 under the head. With both cards in that state the section shows one line and drops
  the chevron; the chevron opens Segments while either card has data.

**Next report date (Earnings key facts)**, as TradingView prints it (measured 2026-10-11 on its
public earnings pages):

- The publication type marks the value:
  - 10, not confirmed: "≈ " before it;
  - 11, confirmed before the open: a sun after it;
  - 12, confirmed after the close: a crescent moon after it;
  - 13, confirmed with no time: no mark.
- The glyph is the 18px session icon in `fin-ink-muted`, 4px after the value. Screen readers hear
  "approximately …", "…, before market open" or "…, after market close".
- Distance: fewer than 7 calendar days away, the value is relative ("Tomorrow", "In 4 days") in
  `fin-down`. Otherwise it is the date ("Nov 5, 2026") in ink. "Today" and a date exactly 7 days
  out were not observed.
- The type comes from the quote document. It applies only when that document's next date is the
  same instant as the scanner's. Otherwise, and while the document is pending, absent or
  unavailable, the value carries no mark; the distance rule still applies.
- The Overview "Next:" card meta and every tooltip print the date bare (tv-08). Their near-date
  form was not captured.

**Statement table**

- Template (`financials-statements.html`, the bank section): TradingView's banking rows for a
  bank, chosen by its `report_type`, else the industrial rows. Banking charts Net revenue, Net
  revenue after provisions, Net operating profit, Pretax income and Net income (series 1–5), with
  YoY on Net revenue and Net income; the balance sheet charts Total assets and Total liabilities,
  with YoY on those and Total liabilities & equity; the cash flow charts its three totals, with
  YoY on them and Free cash flow (NYSE:JPM, measured 2026-11-01). The rows TradingView's template
  has no quarterly field for (19, among them Interbank placements & reverse repos and the two
  loan-loss rows) are left out of the Quarterly tables, as on TradingView (JPM Quarterly: 49, 64 and
  42 rows, 2026-11-06). Change in deposits and Change in loans print their years and quarters and
  — under TTM, as TradingView's do (JPM and BAC, 2026-11-07). The industrial template keeps its rows
  above. Geometry, rules and states are the same for both.
- Header: sticky, 48px plus two rules. A row control that takes keyboard focus under it, as when
  Shift+Tab goes back up a scrolled table, scrolls clear of the header with its focus ring
  (WCAG 2.4.11). The header's own period links never scroll the table vertically. A period link
  that takes keyboard focus under the frozen label column scrolls the table sideways until the
  link and its focus ring clear the column.
- Period cell: an 18px document glyph, the year, then the period-end date under it. An SEC
  period's date is the month TradingView files it under: an end in a month's first seven days
  takes the month before (NVDA's quarter to 2021-05-02 "Apr 2021", KO's to 2026-04-03 "Mar 2026";
  Statistics the same). The period name links to that period's SEC filing when the table's source
  is SEC. When the source is
  TradingView it is static, with no glyph, and the date line is the month-anchored period end, as
  on Statistics (`financials-statements.html`, TSM). TTM has no date line. Segments' cells are the
  fiscal year alone, static with no date line: the quote document carries only the year.
- Label column: 370px, frozen; 200px under a 548 analysis area (TradingView's
  `@container content-container (min-width: 548px)` step, re-measured 2026-11-07 on AAOI's
  Statistics at areas 547 and 548, AAPL's Dividends and Earnings and JPM's Statements at 451) and
  at phone width (Phone above). A desktop window from 768 to 897 therefore takes 200, so at 801
  the newest columns show beside it. A label wider than the column less its 20 and 12 insets ends
  in an ellipsis. Once the table scrolls off its oldest end, a `fin-seam` shade separates it, as
  TradingView draws it (re-measured 2026-11-07, AAOI and JPM at 801 and 1916, both themes): a 5px
  strip at the column's edge, twice its row's height, casts a 0 0 6px shade clipped to the 20px past
  the edge and to its row (a body row's whole height, its rule included; the head's 48 between its
  rules), so the shade is even down the row. It reads as a light rule in light and darkens only the
  rules in dark. A Statistics group caption has none.
- Rows are 40px; a row with a YoY line is 56px. Negative values are signed with U+2212 and never
  coloured. YoY is coloured.
- A charted row takes the highlight fill and a 4px inset accent in its series colour, and hover
  does not change it.
- In Quarterly every row with a YoY line adds an italic "YoY growth" caption, charted or not
  (JPM's Total liabilities & equity, AAOI's Total equity). The label and its caption share
  TradingView's title column: one column as wide as the wider line, so the caption's box is the
  label's (Total assets 76.78 over the caption's 68.39), after the chevron when there is one (x 56
  at a 1566 area, 36 at 451), up to the label column less its insets and the chevron's 16 (152 in
  a 200 column). Under an expanded (700) label the caption stays 400 (TradingView, JPM,
  re-measured 2026-11-08).
- A row's cells sit 0.5 above the row's box, as TradingView's: they take the row's height in the
  39 (55) above its hidden rule, so at a ratio of 2 every fill and rule is one device row higher
  than the row's whole pixels, and at 1 they snap to them. Text hangs 9 under the cell (8.5 under
  the row). Group captions and notes stay on whole pixels (re-measured 2026-11-08 on JPM, AAOI and
  AAPL: Statements, Statistics, Earnings, Dividends and Revenue at 801 and 1916).
- No rule under a table's last row: TradingView's last row has a transparent border in every
  statement, both themes (JPM, re-measured 2026-11-07 at 1916 and 801), and in the Dividends
  Metrics. Earnings and Segments keep it under a 958 analysis area: TradingView marks their rows
  `lastRowBorder`, cleared only by `@container content-container (min-width: 958px)`. AAOI's
  Surprise draws `rgb(242, 242, 242)` (`rgb(48, 48, 48)` in dark) at 801, its last segment the
  highlight rule, white in light and `#131313` in dark; at 1916 neither (the charted row's fill
  shows through), as AAPL's (re-measured 2026-11-08, both themes).
- Chevrons expand children, indented 22px per level. An expanded parent is 700. A chevron hangs
  +7.5 from a YoY row's top and +8 on a 40px row, where TradingView centres it in the 39 above
  the rule (JPM, re-measured 2026-11-08). Its glyph is TradingView's arrow, `M8 5l3.5 3.5L8 12`
  in an 18px box, a 1px stroke with butt caps and miter joins (re-measured 2026-11-08), turned
  90° when the row is open.
- The default horizontal position is the newest columns. Switching period resets it.
- The scrollbar is drawn as a 4px thumb, so it takes no layout width.
- The app splits header and body into horizontally synced containers. One scroller would trap
  the sticky header inside its horizontal scroll.

**Show definition (Statistics)** — drawn in `financials-statistics.html`.

- Every label has a 22px help button. At rest it takes no space (TradingView's `display: none`),
  so the label has the whole column; it stays focusable, 0 wide. It shows 2 after the label, the
  label giving it the room: on row hover in a window of 768 or more, always from 768 on a touch
  screen, never under 768 for a pointer (TradingView's rules test the window, in-chart too;
  re-measured 2026-11-07 at windows 1916 to 767), and on keyboard focus or while its sheet is open
  at every width. In the 200 column a long label is 168 with an ellipsis at rest and 144 with the
  button at 166 on hover (AAOI's Total common shares outstanding at 801 and 897). Its glyph rests in
  `fin-define-ink` (TradingView's `#dbdbdb` in light, `#555555` in dark; re-measured 2026-10-27).
  Hovering the button darkens the glyph to `fin-define-ink-hover` (`#707070`, `#8c8c8c`) with no
  fill and shows a "Show definition" tooltip.
- The button opens the definition sheet. It is TradingView's Help Center drawer, reduced to what
  we can fill:
  - right half of the view, from the bottom edge of the 56px header to the bottom of the view,
    no scrim, so the table stays usable beside it and Back to chart stays reachable;
  - the page tone with a `fin-edge` shadow; the header stays above the sheet, so the
    shadow stops at its bottom edge;
  - the metric name as the title (24/28 700) and one or two sentences (16/24), inset 40 and 66
    from the sheet's top; the 34px close button 15px from its top right;
  - full width at ≤950.
- The close button or Esc dismisses it. Esc counts only when pressed in the view and not already
  taken by another surface, such as a search field. Focus returns to the row's button when it was
  inside the sheet. Keyboard focus that lands on a control under the sheet closes it, and focus
  stays on that control. Another row's button swaps the content. While the sheet is open, its
  row's button stays visible with `aria-expanded="true"`.
- Dropped from TradingView, because they need a knowledge base: search, breadcrumbs, the "What is
  …?" subheads, Previous / Next and the resize handle.
- tv-24, tv-25 and tv-26 come from the public symbol page. The in-chart view is assumed to match.
  The definition texts in the gallery are placeholders.

**Guard notes and the price date (Statistics, Overview)** — drawn in `financials-statistics.html`
(guard notes) and `financials-overview.html` (Key facts, card copies).

- A guard that changes what Statistics shows says so in a note row: 13/18 muted, in the frozen
  column, first under the header and ahead of the Key stats caption, in both period modes. A note
  longer than the column's text width (338 in the 370 column, 168 in the 200 one) wraps in 18px lines (the row grows
  from 32 to 50); it is never ellipsed. With both guards the split note comes first. A TradingView
  table has neither guard.
  - SEC lag (TradingView's latest quarter ends more than 45 days after SEC's): Current is computed
    as always, from the latest SEC quarter at the settled close, and the note names that quarter:
    "Current uses Q1 '26, the latest quarter in SEC filings." A filer with no quarters: "Current
    uses 2025, the latest fiscal year in SEC filings."
  - Split window (a split after the latest SEC filing): every cell that uses a share count stays —
    in every column, and the note reads "SEC filings through Q2 '26 predate a 2-for-1 split.
    Share-based figures show — until the next filing." The factor prints as "3-for-2", "2-for-1"
    or "1-for-10"; the guard knows no split date.
- Under the split, Overview's Valuation ratios and Dividend history take the card-unavailable
  line with the same facts (States, the copies).
- Every Statistics table, the TradingView one included, puts the settled close's New York trading
  date under Current ("Oct 9, 2026", the period dates' 12/18), spoken "Price as of Oct 9, 2026".
  Without a price there is no date line. The Statistics skeleton has a date block there.
- Key facts carries "Price as of Oct 9, 2026" in its head, as a card meta: muted key, ink value, at
  the right edge, 5px down, inside the 24px title row. A TradingView capture close has no date, so
  the meta is absent then, and with no price at all. The Overview skeleton draws no block for it,
  as for card metas.

**Key facts profile and About** (`financials-overview.html`; TradingView's quote document, content
revision 2: websocket fields plus the symbol-description About).

- Founded is slot 5, CEO slot 7, Website slot 8. Founded prints the year ("1997"); CEO prints the
  name as sent ("Chih Hsiang Lin", "Jen Hsun Huang"). CEO and Website wrap in their column
  (`.fin-fact-value.is-text`): the longest sent CEO name is wider than the column.
- Website (`financials-external-link`): one link to the stored URL (`new URL().href`, http or https
  only), opened in a new tab with `rel="noopener noreferrer"`. It shows the host without the
  scheme, "www." or any path ("ao-inc.com"), then the 18px external glyph 4px after the text,
  inside the link. Rest: the host in the value ink and the glyph `fin-ink-muted`; hover: both
  `fin-link`, no underline; keyboard focus: the 2px ring. The link spans its cell, as
  TradingView's: pointing anywhere in the cell turns the host and glyph `fin-link`.
- About (`financials-about`): 16/24 in TradingView's width for the analysis area (re-measured
  2026-11-08 on AAOI, each step 1px either side): the content's width under 958, 632 from 958, 592
  from 1214, 664 from 1374, 828 from 1854 and 1148 from 2494. Collapsed to three lines by height (max-height 72,
  overflow hidden, no ellipsis), as TradingView does. "Show more" is a button with `aria-expanded`
  and `aria-controls`, 16/24 600 in `fin-link`, absolute at the end of line 3 over a 50px fade in
  the page tone. Clicked, the text shows whole and the control becomes a static "Show less" block
  8px under it (`financials-about-expanded`); clicking that collapses it. The control is not
  rendered when the text fits in three lines. The gallery and the app fixtures use a placeholder
  of the same length, never TradingView's text.
- States, the profile being its own Overview field (a pending quote document never turns Key
  facts into the page skeleton; the other facts render):
  - Ready: the value; a field the document does not send prints —.
  - Loading (the quote document pending while polling, or a stored document older than revision 2
    being refreshed): a 120 × 20 value skeleton per slot, and About three 16px lines on its 24px
    pitch, 100% / 96.39% / 63.25% of its width (664 / 640 / 420 at a 1374–1853 area).
  - Not stored yet (a stored document older than revision 2 after polling stops): the muted "Not
    available yet" in each slot and under About.
  - TradingView unavailable (the document unavailable, failed or malformed): the muted "Not
    available right now" in each slot and under About.

**Row sources.** Each table or chart has one source. A row from any other source is drawn plain,
as TradingView draws every row (no badge on its per-share or forward rows, GOOGL and AAOI
re-measured 2026-11-07); the view model keeps the row's source, so `get_financials` leaves such
rows out. Phase 1's document schema is built from this list.

| Surface | Source | Rows that differ, and their treatment |
| --- | --- | --- |
| Statements (10-K/10-Q filers) | SEC companyfacts | Per-share rows of multi-class issuers (BRK.A/B, GOOG/L): TradingView per class. The template is TradingView's: when its quote document's `report_type` is `banking` and the SEC document has the banking rows (JPM), the tables draw TradingView's banking rows (50 income, 81 balance sheet, 43 cash flow, its labels, order and parents) with its charted and YoY rows (`financials-statements.html`, the bank section); every other type, and a bank while its quote is pending or unavailable, the industrial rows. The template is a classification, never a figure: every value stays SEC's |
| Statements (20-F, ADR, OTC, no CIK) | TradingView headline history | No note row for ADRs: TradingView's head reads only "Currency: USD", its figures already per ADR (NYSE:TSM, re-measured 2026-11-07) |
| Statistics (10-K/10-Q filers), the Current column included | Computed: SEC statements, SEC share counts, lake closes | Free float, Number of employees, Number of shareholders: no SEC history. Current only, from TradingView; history shows —. The six forward rows are TradingView's forward ratios from its quote websocket; history is TradingView's own basis, so the EV rows do not recompose from this table's EV. Current re-prices them at the settled close on TradingView's share count over the websocket's next-twelve-month estimates; Price to earnings forward Current differs from TradingView's, which uses the previous session's close. The rows are present only once the quote document is ready, and absent while it is pending or unavailable |
| Statistics (20-F, ADR, OTC, no CIK) | TradingView headline history and lake closes | Computed rows only; the others, the six forward rows included, are hidden. Current-only rows show — in history. No note row for ADRs |
| Overview: Key facts, Ownership, Capital structure, Valuation summary, Earnings, Dividend summary | TradingView | Earnings: Quarterly from the scanner history; Annual from the quote websocket, disabled without it. The cards open on Annual, as TradingView's logged out (2026-11-06), and on Quarterly while Annual is disabled. The tooltip Date covers every period with one of the websocket's report dates, and the upcoming period from the next report date. Key facts Founded, CEO and Website: the quote websocket (`founded`, `ceo`, `web_site_url`), content revision 2. About: TradingView's symbol description (`GET /api/v1/symbol-ast-description/`), stored in the same document's `profile.about`; the websocket's `business_description` on a 404, a 200 with no text, or with no client; a call with no answer (an unreadable 200 included) keeps a stored symbol description. The four have their own loading and unavailable states |
| Overview: Valuation ratios, Performance, Revenue to profit conversion, Dividend history, Financial health | SEC, plus lake closes for ratios | Without SEC statements: Valuation ratios, Performance, Dividend history and Debt level read TradingView history, with no badge. Debt level drops the Cash series. Revenue to profit conversion and Financial position analysis show the card line |
| Overview and tab: Segment revenue | TradingView quote websocket (`revenue_seg_by_business_h`, `revenue_seg_by_region_h`), content revision 2: every fiscal year it holds (16–20) | Negative values are treated as no value: not drawn, not in the axis or tooltip, — in the table; a label with no value ≥ 0 has no row. The Overview cards show the newest period only |
| Earnings tab | TradingView. Quarterly: scanner `earnings_fq_h`/`revenues_fq_h` (every reported quarter + the next 4 forecast quarters) | Annual and its forward years (at most 4), and the per-period report dates (8 deep): quote websocket; without it Annual is disabled. Labels are TradingView's fiscal labels, as Statements' (NVDA's year to January 2026 is "2025"). EPS is **adjusted, on a consensus basis**, titled "EPS (adjusted)". It differs from Statements' GAAP EPS by design (AAOI 2025: −0.26 against −0.64) |
| Dividends tab: top stats | TradingView scalars | — |
| Dividends tab: FY chart and Metrics table | SEC dividends declared per share, Statistics' diluted EPS, lake closes at each fiscal-year end; every SEC fiscal year, no cap | Without SEC statements: TradingView's annual DPS and EPS, with no note row for ADRs. One share class, a revision-1 document, quarters only, untagged DPS, the split window: the card line in place of the chart and table. Non-USD statements: yield —. No period control: annual only |
| Dividends tab: payout history | Quote websocket: every distribution it holds, declared ones included, newest first, with no "Show more" (AAPL: 28) | Else Yahoo events (not for depositary receipts), every row of their 8-year window: ex-date and amount only; Record date, Payment date and Frequency print —, with a source note under the title. Else omitted. The scanner splices Yahoo in only while the websocket is not covering the payer (no payouts, or not serving and behind the scanner's last ex-date), so Yahoo rows never stand beside fresh websocket rows. Order: quote loading → loading rows; Yahoo present → Yahoo rows; quote rows → quote rows; Yahoo loading → loading rows; otherwise omitted. One source per table, never merged |
| Fund Profile: Key stats, Returns | TradingView's scan (the fund scan document) | — |
| Fund Profile: Fund info and About, Classification, What's in the fund, Breakdown by region, Top 10 holdings, the Holdings tab, Dividends | TradingView's quote websocket, its fund session (the fund document): up to 1,000 holdings | About is TradingView's symbol description, the websocket's text when it has none. Classification codes print our own labels; a code we have no label for hides its row. Not drawn for an ETN |
| Fund Profile: AUM, Fund Flows | TradingView's chart websocket (`FUND:{EX};{SYM};AUM_D`, `FUND_FLOWS_D`; the series document): AUM every session held, flows the last year | — |

**States**

- Loading: the page skeleton, content-shaped, re-pointing `skeleton-base`/`-sheen` to the
  `fin-fill` pair. Overview's is the page skeleton in `financials-view.html`. Statistics has its
  own, in the Statements skeleton's grammar, with every block on a rect of the populated table
  (`financials-statistics.html`).
  - Earnings and Dividends load inside their own frame (`financials-earnings-dividends.html`,
    tv-21):
    - real: labels, card heads, segments, legends and row labels;
    - skeleton: the figure slots (fact value 120 × 20, Currency line 96 × 12, period head
      40 × 12, payout-history cell 72 × 12);
    - each chart is five full-width grid rules, with no pagers, axes or marks.
  - Segments loads in the same grammar (`financials-segments.html`): both block titles are real
    (one quote document feeds both blocks, so they load together); each chart is five full-width
    rules; the skeleton is five legend chips (96 / 72 / 64 / 150 / 48 × 12, centred 16 apart in
    the legend's 16px row), the Currency line, 12 period heads and three row labels (120 / 96 /
    72 × 12) with no accents, since the series are not known yet. The region is `aria-busy` with
    a "Loading segments" status.
  - Key facts' profile slots and About load on their own (Key facts profile and About, above);
    Segment revenue is the partial-section skeleton with a donut card shape: the 140 × 20 title, a
    160 circle 26 under the head, three 12px chips 8 under it.
  - A block whose source has not arrived keeps that shape while the rest renders (Partial):
    - the Earnings Annual mode while the quote document is pending;
    - the Dividends chart and Metrics while statements or prices are pending;
    - the payout history while the quote document is pending.
- Preparing: the worker has queued the symbol. The header and tabs are real; the body is
  skeleton plus one status line. After 60 s the line becomes "Still preparing" with Retry.
- Partial: one section stays skeleton while the others render.
- Unavailable for one section: a plain muted line under its head. It is not dashed, because
  nothing will fill it.
  - Statistics without SEC statements (20-F, ADR, OTC, no CIK) is the TradingView table, not
    this line (`financials-statistics.html`, TSM). Only a company with no statements at all gets
    the line. It sits under the tab title, and the segment goes.
  - One Overview card with no source keeps its head without the toggle and shows the line 8
    under it. If no card in a section has a source, the section shows one line instead. The h2
    chevron stays while the tab it opens has data (`financials-overview.html`, a bank), except
    Segment revenue's, which stays while either card has data (Overview Segment revenue, above).
  - The copies (`financials-overview.html`). A section that shows one line uses the card copy,
    except Financial health with both cards not reported and Segment revenue with neither card
    reported.
    - No statements at all (Statistics, every SEC card): "No financial statements are available
      for this company."
    - Revenue to profit conversion, SEC: "Cost of goods sold and operating income aren't
      reported for this company." TradingView source: "Operating expenses and operating income
      aren't in this company's TradingView figures."
    - Financial position analysis, SEC: "This company's balance sheet has no current/non-current
      split." TradingView source: "This company's TradingView figures have no current/non-current
      split."
    - Debt level and coverage: "Debt and free cash flow can't be derived from this company's SEC
      statements."
    - Financial health, both cards: "This company's balance sheet has no current/non-current
      split, and its debt and free cash flow can't be derived from its SEC statements."
    - Dividend history, dividends per share untagged: "Dividends per share aren't tagged in this
      company's SEC statements." Before its document is rebuilt, or for a filer with quarters and no
      fiscal year yet: "Dividend history isn't available for this company yet."
    - One share class: Valuation ratios, "SEC statements report one share count for the company,
      so ratios aren't computed for this share class."; Dividend history, "SEC statements report
      dividends per share for the company, not for this share class."
    - A split after the latest SEC filing: Valuation ratios, "SEC filings through Q2 '26 predate a
      2-for-1 split. Ratios return with the next filing."; Dividend history, "SEC filings through
      Q2 '26 predate a 2-for-1 split. Dividend history returns with the next filing."
    - Any TradingView card or section: "TradingView data isn't available for this company right
      now." On the Earnings and Dividends tabs, with no TradingView document, it is the tab's one
      line, at the first-content top (`.pc-fin-tab-line`).
    - Earnings, one metric with no figures: "Revenue isn't in this company's TradingView figures."
      or "Adjusted earnings per share aren't in this company's TradingView figures." The block's
      head keeps its title without the segment, and the line sits 8 under it.
    - Dividends tab: the Dividend history copies above, as one line in place of the chart and
      Metrics table, where the chart block would start (24 into it). The stats and the payout
      history stay.
    - Segments tab and Overview Segment revenue (`financials-segments.html`,
      `financials-overview.html`):
      - no segment data in the quote document (both breakdowns none or absent): "Segment revenue
        isn't in this company's TradingView figures.", the tab's one line at the first-content top
        (`.pc-fin-tab-line`) and the Overview section's line;
      - one breakdown missing: "Revenue by source isn't in this company's TradingView figures." or
        "Revenue by country isn't in this company's TradingView figures.", 5 under the block
        title on the tab and 8 under the card head on Overview; the other block or card renders;
      - the quote document unavailable or failed: "TradingView data isn't available for this
        company right now.";
      - a stored document older than revision 2 after polling stops: "Segment revenue isn't
        available for this company yet."
    - Key facts profile slots and About: "Not available yet" (a document older than revision 2
      after polling stops) and "Not available right now" (TradingView unavailable), in each slot
      and under About; a field the document does not send prints —.
- Not available yet: a tab that is not built yet (Phase 2's grammar, "<Tab> is not available
  yet."; since Phase 6 no tab uses it) uses the same muted line with "not available
  yet" copy.
  - The copy, not a frame, separates a limit of this release from a fact about the company.
  - There is no dashed frame and no skeleton, because nothing fills in during the visit. It is
    never `—`, which means fetched with no value.
- Failed: `route-error` grammar inside the view, with Retry and Back to chart.
- "No dividends" is a **settled fact**, not an empty state:
  - the tab shows the frameless centred illustration 67px below the scroller (tv-20);
  - Overview shows a quiet card: `fin-card-quiet`, radius 12, padding 12 16, a 44px
    illustration 12 before the text (TradingView, re-measured 2026-10-31: 1486 × 68 at a 1566
    area).
  - Both say "{SYMBOL} paid no dividends in fiscal years {first} to {last} and has not announced
    one." {first} is the first TradingView annual period with a dividends-per-share value (AAOI
    2013), {last} the newest. With no value in any year it reads "{SYMBOL} has not announced a
    dividend." The window is TradingView's annual history, so the sentence claims nothing outside
    it. TradingView's "has never paid dividends and has no current plans to do so" claims a past
    and a plan we cannot source.

**Fund Profile** (Phase 6, `financials-profile.html`)

- Header "• Profile". There is no search and no share. The Metrics row is Profile for an ETF or an
  ETN; it stays locked signed out and opens the sign-in dialog, as Financials does. Closed-end funds
  and unit trusts open Financials; mutual funds are not listed.
- The view follows the answer's view kind: a listing opened as Financials whose answer is a fund
  switches to the Profile, header included, and the other way round.
- Two tabs, Overview and Holdings. Overview, in TradingView's order:
  - **Key stats** (the scan document): AUM and Fund flows (1Y) with the USD unit, Dividend yield
    (indicated), Discount/Premium to NAV, Shares outstanding, Expense ratio. 16/400 labels over
    `title-sm` values, 4 × 347.5 at a 32px gap. Key stats, Fund info and Classification take
    TradingView's container steps (re-measured 2026-10-31 at areas 701, 702, 957, 958, 1213, 1214
    and 1854): five per row from 1854, four from 1214, three from 958, two from 702; under 702 one
    per row, 20 apart, with the values at 16/600/24 (labels and units keep their size).
  - **Fund info** (the fund document): Issuer, Brand, Home page (the host, external link, hovering
    `fin-link-hover` from anywhere in its 2px padding, set off by a −2px margin as TradingView's),
    Inception date, Structure, Index tracked, Replication method, Management
    style, Dividend treatment,
    Distribution tax treatment, Income tax type, Max ST and LT capital gains rates, Primary advisor,
    Distributor, Identifiers (ISIN with copy, "+2 more" for CUSIP and FIGI; under a 702 area ISIN,
    CUSIP and FIGI as their own stats, each with its copy button, as TradingView's, re-measured
    2026-11-08 at areas 451, 701 and 703), CFI code (copy). The
    copy button is TradingView's 18 × 18 box (radius 4, no fill) around its 18px glyph,
    `fin-ink-muted` at rest and `fin-ink-strong` under the pointer. Its hit area reaches 3px past
    the box (24 × 24, WCAG 2.5.8), inside the 8px gap before the tag. A row
    the socket does not send is left out and the grid closes up. Structure, replication and the two
    tax rows are readable codes printed in sentence case ("Unit investment trust", "Capital gains").
    About follows, 24px under the grid, with Key facts' About grammar and its line breaks kept
    (`white-space: pre-line`).
  - **Classification** (the fund document's codes): Asset class, Category, Focus, Niche, Strategy,
    Geography, Weighting scheme, Selection criteria, in our own words. A code we have no label for
    hides its row; Geography prints a country's English name for an ISO country code and our name
    for a region code (Global, Global ex-U.S., Emerging markets, Emerging markets ex-China,
    Developed markets ex-U.S., Developed markets ex-North America, Latin America, Africa, Puerto
    Rico).
  - **Returns** (the scan document): Price performance and NAV total return over 1 month, 3 months,
    Year to date, 1 year, 3 years and 5 years, every stored period printed.
  - **What's in the fund** with the holdings date: the exposure list ("Stocks" from the socket's
    Stock type, "Bonds, Cash & Other" from every other type) beside the two-ring sunburst.
    **Breakdown by region**: the seven regions as a list in the first card column, Cash and N/A
    dropped and the rest rescaled to 100, largest first, ties in the order North America, Latin
    America, Europe, Asia, Africa, Middle East, Oceania. Our own map is a later item.
    **Top 10 holdings** as 6 + 4 rows, the Top 10 weight bar and the total count, the two tables
    side by side from a 1214 area. The head is 40 tall, 12 under the title, with no rule; each row
    is 49 with a 1px `fin-rule-soft` rule on its top; the weight row's rule closes the list and its
    caption sits 8 under the bar (TradingView's, re-measured 2026-11-01). Under 1214 they are one
    list of ten under one head, as TradingView's (re-measured 2026-11-01 at areas 1213 and 1214:
    rows 49 apart from 76 under the title, the weight row's rule at 566 and its caption at 607):
    the right table follows the left with no gap and its head is kept for screen readers only, so
    its first row's rule lies under the left table's last row. "See all holdings"
    opens the Holdings tab. It is `fin-fund-link` and hovers `fin-fund-link-hover` with no underline,
    over a `fin-fund-link-hover-fill` box 10px past the line on each side and 4px above and below,
    radius 4, as TradingView's text button.
  - **Dividends**: the amount per distribution chart and the payout history (Phase 4's table and
    "Show more"), from the fund document's payouts. A fund that pays none shows no section. A
    distribution label wraps at its space once its width + 10 passes its column and the chart
    grows 17, as a large chart's period labels (TradingView's SPY at 801, 2026-11-07: "Mar '25",
    "Sep '25", "Dec '25", "Mar '26" and "Sep '26" on two lines, the June ones on one, a 179 pane).
  - **Assets under management (AUM)** and **Fund Flows** (the series document): the
    `financials-series-chart` grammar, ranges 1M 3M 1Y 5Y ALL and 1M 3M 6M YTD 1Y, opening on 1M.
- **Holdings tab**: Fund composition with the holdings date, every stored row (up to 1,000) sorted
  by weight, sortable by any column; Symbol is the logo (`financials-logo`), the ticker badge (the
  symbol after its exchange, none for a row without one) and the name; Market value carries the
  unit. A list cut at 1,000 ends with "Showing the 1,000 largest of 17,397 holdings."
  (`financials-holdings-note`). The columns are TradingView's (re-measured 2026-11-08, SPY at
  areas 451, 551, 701, 703, 751, 951 and 1566): each row is a flex line of a 460 Symbol column,
  frozen at every width, and three figure cells that start at the row's full width and shrink in
  proportion to that width less their padding (TradingView's `flex: 1 1 auto` at `width: 100%`),
  to at least 120. The last cell's 20px end inset makes it the widest by an amount that changes
  with the width: 160 + 178.28 / 178.27 / 184.45 at 701, 460 + 161.41 / 161.39 / 168.2 at 951,
  460 + 353.25 / 353.25 / 359.5 at 1566 (a 1526 table). The table scrolls sideways at areas 702
  to 819 (820); under 702 the Symbol column is 160 with the name hidden after a ticker and the
  figure cells at least 140 (580). The frozen column's seam shows once the table has scrolled 5px,
  at once (TradingView's 4px intersection indicator): a 5px strip at the column's edge, twice its
  row's height, with a 0 0 6px `fin-seam` shade, clipped to the 20px past the edge and to its row
  above the rule. The table shows no scrollbar, and each row clips what its cells draw past it, so
  the last row's strip does not make the table scroll down (TradingView's scroller, re-measured
  2026-11-08 with scrollbars shown at 801 and 1101: offsetHeight equals clientHeight). Every head
  keeps its 18px sort arrow laid out, hidden until its column is sorted, 4 before the title (after
  it in the Symbol column), and the title wraps, right-aligned, with the arrow centred beside it:
  "Market value" takes two lines in a 120 cell (88 inside) at 1053 and 1101, one in a 140 cell.
- **ETN** (the socket's `legal_structure` `exchange-traded-note`, VXX): Key stats, Fund info with
  About, Returns, AUM and Fund Flows. No Classification, What's in the fund, Breakdown by region,
  Top 10 holdings or Dividends; TradingView draws Classification for VXX and we do not. Its
  Holdings tab is the settled fact "No holdings", "VXX is an exchange-traded note: a debt of its
  issuer that holds no securities." An ETF the socket answered without holdings gets the same
  frame with "{SYMBOL}'s holdings aren't in its TradingView data."
- **States.** Whole-page loading, preparing and failed are the shell's. Key stats and Returns render
  as soon as the scan document is stored; the fund document's sections and the series charts keep
  their own loading shapes (real titles, skeleton values, a chart as one 240px block with its range
  control live). Because the fund document also says whether the listing is a note, these sections
  load for every fund and an ETN's then go. A section whose source is unavailable keeps its title
  over "TradingView data isn't available for this fund right now."
- **No tier lock.** Every stored value shows: Returns 5Y, every payout, AUM 5Y and ALL, every
  holding. No lock icon or upgrade prompt. The data carries the TradingView source label the stock
  tabs use; no vendor text.

**Deviations from TradingView, by rule.**

- The tab bar draws no Estimates pill, so under an 898 area our row keeps a pill that TradingView's
  moves into its `•••`: Earnings at areas 734 to 844 and Dividends at 631 to 741. TradingView's
  Earnings fits from 845 (re-measured 2026-10-31) and its Dividends from 742 by the same fit (the
  pill, 8, the 52px `•••` and 54 for Share). Segments follows TradingView's step (Layout).
- The Summary donut's net income uses `viz-miss` (TradingView `#f23645`). The Market Cap dot
  uses `viz-estimate-mark` (TradingView `#9c9c9c`).
- Values replace TradingView's logged-out lock cells, because this product has no tier lock on
  this data.
- Debt (Overview Debt level and coverage, Statements, Statistics) is read from SEC companyfacts,
  which hold no filer-namespace figures. AAOI's bank acceptances are one: its 2025 Debt bar is
  214.72 M against TradingView's 248.08 M (2024: 171.60 M against 190.86 M), and the card draws
  the same ±400 M axis. docs/architecture/financials.md, Known limits.
- A bank's Financial health is one line (`financials-overview.html`, the bank frame), where
  TradingView draws two bank cards: Loans and customer deposits, and Capital adequacy analysis.
  JPM has no current/non-current split, no total debt and no free cash flow: a filer without
  current assets keeps free cash flow empty when it tags no capex (SEC content revision 5),
  because TradingView rearranges a bank's operating cash flow (JPM 2024–2025: 79.41 and
  100.87 B there, −42.01 and −147.78 B filed).
- A bank's statements (the banking template) show SEC figures, so FactSet's moves are not copied
  (JPM 2024, TradingView then ours): Non-interest income 84.75 / 84.97 B, Net revenue 177.33 /
  177.56 B, Non-interest expense −90.83 / −91.80 B, Net operating profit 75.82 / 75.08 B, Total
  revenue 278.68 / 278.91 B and Other interest income 51.78 / 101.58 B. Net interest income and
  interest income equal TradingView's for every bank sampled; non-interest income, and with it Net
  revenue and Total revenue, almost never does. A breakdown row reads a us-gaap concept only where
  the concept is TradingView's line on every sampled bank (the concept test in
  docs/architecture/financials.md, Banking template figures), so rows whose concept is another
  line on some bank stay empty even where it was TradingView's JPM figure: the interbank,
  securities and deposits-with-banks interest, realized gains, other operating income, equipment
  expense, cash & due from banks, securities bought under resale, interest receivables and
  deferred tax assets. TradingView's rearranged operating and investing cash flows (79.41 B and −284.83 B
  against the filed −42.01 B and −163.40 B) stay the filed ones, so Free cash flow stays empty for
  a bank without a capex. Where SEC figures give TradingView's own arithmetic, the rows follow it:
  After tax other income/expense is the earnings allocated to participating securities, taken out
  of Net income (58.13 B, the filed 58.47 B less 344 M), the stock line counts preferred
  redemptions, the debt line is what the other financing lines leave and Miscellaneous funds what
  the sections leave of the net change (0.00). Rows with no SEC figure are hidden: Unusual
  income/expense, the security, loan and borrowing breakdowns and five of the seven regulatory
  capital rows, which no us-gaap concept carries, Trust income and Fee & commission Income, whose
  concepts miss TradingView on every sampled bank, and the rows the concept test refuses (JPM
  shows 32 of TradingView's 50 income rows, 26 of 81 and 15 of 43). A row whose parent is hidden hangs from its nearest shown ancestor (JPM's Interbank
  placements & reverse repos under Total assets); TradingView keeps every template row in place,
  which is not built yet for any template. The other and insurance templates (SCHW, PGR) are not
  built: those companies get the industrial rows.
- A statement row with no value in any period is hidden, and a kept row whose parent rows are
  hidden hangs from its nearest kept ancestor. TradingView keeps every template row (— or 0.00)
  and its nesting. BRK.B tags no operating income, so its Non-operating income rows are empty here
  and its Pretax equity in earnings is a top-level row between Total revenue and Pretax income
  (label x 40); TradingView has it two levels down, under Non-operating income (total) ›
  Non-operating income (excl. interest expenses) (label x 84). Keeping every template row and its
  nesting is a later change.
- `•••` overflow pills (tab bar and statement row): a pill chosen from the menu stays in it, and
  the `•••` pill shows it committed. TradingView swaps the chosen pill into the row and moves the
  last visible one into the menu (both rows, measured 2026-10-24). The view clips its overflow, so
  at windows of 768 to 771 (areas 418 to 421) the right 1 to 4px of the statement row's menu, past
  its "Cash flow" label, is cut at the analysis area's edge; TradingView's menu is a page-level
  layer.
- Additions TradingView does not draw (tv-03, tv-15): the price date under Current, the Key facts
  "Price as of" meta, the Statistics guard notes and the split card copies. Every price-dependent
  number here rests on one settled close, and a guard's blanks or quarter need saying.
- Earnings and Dividends (Phase 4):
  - The Earnings segment stays live while its block loads; TradingView mutes it.
  - Loading figure slots are skeleton where TradingView prints —.
  - The Dividends tab and Overview share one non-payer sentence, bounded by the data window.
  - Payout history Amount prints three decimals.
  - Price to earnings forward Current divides the settled close; TradingView uses the previous
    session's close.
- Segments, Segment revenue and the profile (Phase 5):
  - About's Show more is a button with `aria-expanded` and `aria-controls`, reachable by keyboard
    with the focus ring; TradingView's is a div that takes no focus.
  - A missing breakdown, no segment data, an unavailable quote document and a document not
    stored yet each get an explicit muted line (Segments blocks and tab, Overview cards and
    section). TradingView shows the block titles over blank five-rule bands, and on Overview
    leaves the card or the section out.
  - The stacked axis spans every year the document holds; TradingView's logged-out page reads
    only its unlocked five years. KO By country reads 0–52 B by 13 B here (2012's 48.02 B total)
    and 0–48 B by 12 B there; the other sampled blocks agree.
  - The donut tooltip keeps the app's donut grammar: one row, centred 4px above the pointer with
    the 12 × 4 notch, 13/18 on the tooltip tone. TradingView's is a two-line 14/21 box 20px beside
    the pointer with a side ear, and the hovered arc grows a 1.05 halo.
  - Segments pagers are named "Earlier periods" / "Later periods" and `aria-disabled` at either
    end; TradingView's have no name and use `disabled`. A click on a table row changes nothing;
    TradingView un-charts the row.
- The fund Profile (Phase 6):
  - Classification and the readable Fund info codes print our own sentence-case labels
    ("Unit investment trust", "Capital gains", "United States"), never TradingView's; a code we
    have no label for hides its row, as TradingView does for a code it has no label for.
  - Breakdown by region is a list with no map until our own map is drawn.
  - An ETN shows no Classification (decision 9); TradingView draws it for VXX.
  - The Holdings tab lists every stored row, up to 1,000, and Returns, payouts and the AUM 5Y and
    ALL ranges show; TradingView signed out stops at 10 holdings and locks the rest.
  - The ETN Holdings tab says why there are no holdings; TradingView prints "fund data isn't
    available".
  - The Issuer prints as text with its logo letter; TradingView links it to an issuer page this
    product does not have.
  - A range whose first day precedes the stored series is disabled rather than hidden; ALL is
    never disabled. TradingView signed out shows only the ranges it serves free.
  - The chart takes keyboard focus (Left, Right, Home, End move the point, with a live-region
    announcement); TradingView's chart does not.

## Workbench — full-page surfaces

> Drawn in `gallery/components/workbench.html`, `data-table.html`, `metrics.html`,
> `code-editor.html`, `scanner-filter-builder.html`.

Everything above frames a *canvas*. A workbench frames a *page*: `/backtester`
and `/scanner`. The chart's grammar carries over unchanged — same tokens,
same states, same density — but the page needs three things the chart never did:
a title that anchors, a rail that groups, and tables that can be read at speed.

**Three anchors, one per region. No more.** A command bar with one 20px title and
one filled accent button; a rail whose clusters are legible at a glance; a results
pane with exactly one emphasised metric band. Promote a fourth and the page
flattens back into the undifferentiated grey it started as.

### Scanner theme

`/scanner` renders in the theme the chart at `/` opens in, read from the chart's stored
layout presentation, and repaints when another tab saves a different one. It has no palette
of its own; every colour is a token already listed above:

- **Page** `{colors.surface-1}`, the command bar the chart's `chart-topbar` recipe
  (`surface-1` mixed 4% toward black, `border-subtle` hairline, 12% accent edge).
- **Controls** (asset groups, Add filter, Strategies, export, pagination) `surface-1` with a
  `border-subtle` hairline; Add filter keeps its dashed edge in `border-strong`.
  Hover is `surface-2`.
- **Wells** follow `text-input`: search and preset fields on `surface-0`, editor fields on
  the panel's `surface-1`, all with a `border-strong` hairline and an accent focus border.
- **Committed state** (the selected asset group, applied filter chips, an active index
  universe, the pressed view mode, the selected column tab) is `accent-soft` with a 40% accent
  hairline. The index count badge is the chart's `indicator-count` recipe.
- **Primary actions** (Save, Apply) are `button-primary`. Floating panels are
  `scanner-filter-panel`. Row hover is `data-table-row-hover`; change values use the dense
  positive/negative tones; asset-type pills are neutral, since their label names the type.

Only colour follows the chart. The page keeps its canvas-density type until it gets the
workbench density pass described in § Typography.

### Scanner filter builder (`scanner-filter-deck`, `scanner-filter-chip`, `scanner-filter-panel`)

**Candlestick pattern** is one catalog entry containing the 44 patterns in the user's
TradingView recording. The gallery is `scanner-candlestick-patterns.html`, reviewed in
dark and light with Playwright. It reuses the existing panel and Back/Close header;
an interval row provides the ten recording intervals, a help link and a clear action.
The default interval is **1 day**. A 36px Search field filters alphabetical 32px checkbox
rows, each with a 16px checkbox, 20px candle diagram and 8px gaps. The list scrolls
within 384px and the 40px Select all footer remains visible. Checked rows retain
their alphabetic position. Search never discards a selection. Select all operates on
all 44 patterns, including filtered-out rows, and becomes Clear all when all are checked.

Checkboxes and interval changes apply immediately without closing the menu. Patterns
within one condition match **any** selected pattern; conditions on different intervals
remain separate chips. An empty selection removes that condition. One pattern is named
in the chip; multiple patterns show their count, and selecting all shows **All patterns**.
Every chip states the interval. Candle glyphs use the existing chart-bull/chart-bear
and muted neutral data roles. The app renders these tokens in the chart's theme, which
the gallery proves in both polarities. No new tokens are introduced.

**Sector** (`scanner-sector-checklist`) is the same checklist without the interval row
and without glyphs: Search sits 10px under the header, then the 21 TradingView US sectors
in their alphabetical order, then the Select all footer. The gallery is
`scanner-sector-checklist.html`, reviewed in dark and light with Playwright. Ticks apply
immediately and the menu stays open; one condition matches **any** ticked sector, and an
empty selection removes the chip. One sector is named in the chip as **Sector is Finance**,
the wording the one-tap list used before; two or more show their count,
**Sector · 3 sectors**, with the names in the chip's tooltip. Ticking all 21 still shows
the count and never **All**: rows without a sector, crypto among them, still drop out.
Rows keep their alphabetical position on reopen, as the candlestick list does. No new
tokens are introduced.

**Country** and **Listing type** are the same checklist with other rows, drawn in the same
gallery page. Country lists the home countries of the US-listed stocks in alphabetical
order: where the company is registered, not where the row trades. Its chip reads
**Country is Israel** or **Country · 3 countries**. Listing type has three rows,
**Depositary receipt**, **Dual-listed** (an ordinary share that also trades on its home
exchange) and **US listing only**; its chip reads **Listing type is Dual-listed** or
**Listing type · 2 types**. A free-text Country chip saved before the checklist (`is not`,
`contains`) still opens in the manual editor. Listing type's three rows are shorter than the
filter dialog's 260px minimum, so they keep to the top and the footer to the bottom
(`pc-scanner-short-list` in the gallery). An applied Country or Listing type chip adds
its text column to the Custom view; the Overview view always carries both. No new tokens
are introduced.

**Strategies** (`scanner-strategies`) are the Community scripts from the chart's Indicators
menu that draw a `triangle_up` (buy) or `triangle_down` (sell) `plotshape` marker; a script that
only plots lines is left out, because the scanner could never match it. The list appears in two
places: the **Strategies · Stocks** group of the Add filter catalog, one option row per strategy
under its own title, and the **Strategies** control after Add filter, which opens the same list
alone in the filter panel with a **Search strategies** well. The control is a plain
`scanner-filter-control` (no dashed edge: it opens a list, it does not add a blank condition) and
carries no committed state; applied strategies are ordinary chips. A row already applied carries
the accent check. Choosing a row opens the **Strategy signal** editor on that strategy — Buy or
Sell, 1 day or 1 week, a window in days — and Back returns to the list it came from. Loading,
empty and unavailable are one muted status line in the list's place; the section count appears
only once the library has answered. The gallery specimen is `scanner-filter-builder.html#strategies`,
in both themes. No new tokens are introduced.

**Auto Trend Lines** has a dedicated draft editor with the same 340px panel, 48px
header, 30px Back/Close controls, 14px body padding/gaps, labeled field wells, and
32px Apply footer as the Custom price-extreme editor. The header retains the
existing support/resistance distance title, with **Auto Trend Lines** beneath it.
The reference is
`scanner-trendline-editor.html`; it was reviewed with Playwright screenshots in
dark and light themes, including collapsed, expanded, hover, focus, invalid, and
disabled states.

The quick menu starts with **Touching line**, **Near line within 1% (either side)**,
and **Near line within 2% (either side)**, followed by the existing approach and
cross presets. Its manual link reads **Adjust condition & trend lines**. Filters
whose geometry differs from the one the screener opens on reopen directly in the
editor; filters on that geometry, and legacy simple filters, retain the quick menu.
The draft editor orders **Side → Condition → Timeframe → condition value →
explanation → Trend line settings → Apply**.

Resistance and support are one filter, not two. The catalog lists it once, as
**Distance to support/resistance (Auto Trend Lines) %**, and a **Side** select
chooses the line: it sits in the quick menu's parameter row beside Timeframe and
at the top of the draft editor, and the panel heading, the quick conditions and
the explanation all follow it. The seven settings are ordered as the chart's own
Inputs dialog renders them, ATR tolerance last, so the two screens read as one
geometry. The **Defaults**/**Custom** badge is measured against the geometry
**Reset defaults** restores, not against the shipped constant, so a filter that
opened on the trader's own chart settings is not labelled custom before it is
touched. It keeps every existing
scanner timeframe available. Touching line needs no numeric condition value:
the latest candle on the selected timeframe must intersect any retained selected-side trend
line between its high and low. Near line uses a nonnegative **Within** percentage
of live price, measured to any retained selected-side line on either side. The existing signed
comparisons, ranges, and crosses remain available. Their explanation preserves
the current sign convention: support distance is positive when price is above
the line and negative below; resistance distance is positive when price is below
the line and negative above.

**Trend line settings** is a native disclosure, initially collapsed, with a
Defaults/Custom status at the right of its summary. Opening it reveals two equal
columns with an 8px gap and the chart's seven geometry inputs: **Pivot bars**
2–20, default 5; **Lookback bars** 30–1500, default 750; **Min touches** 2–8,
default 3; **Lines per side** 1–8, default 3; **ATR tolerance** 0.1–3, default
0.35; **Min length bars** 0–1500, default 0 (automatic sizing); **Max length
bars** 0–1500, default 0 (no limit). Whole-bar fields require integers. The
minimum lookback is `max(30, pivot + 1 + max(pivot × 4, (touches − 1) ×
(pivot + 2)))`; a 20-bar pivot with eight touches requires 175 lookback bars.
Nonzero maximum length cannot be smaller than minimum length. The quiet
**Reset defaults** action resets geometry without changing the condition or
timeframe. Invalid drafts keep their entered values, show a specific correction,
mark the offending field, and disable Apply. Closing or going back discards the
draft. Applying preserves geometry and condition together in the filter and
replaces the originating chip. The chip states the timeframe and condition;
nondefault geometry adds **custom settings**, with the complete values available
when reopening. No new design tokens are introduced.

**S/R Vol settings** is the same disclosure on the volume-scored zone filters, drawn in
`scanner-volume-zone-editor.html` and reviewed with Playwright screenshots in dark and light
themes, including collapsed, expanded, hover, focus, invalid and disabled states. It reuses the
trend-line panel recipe exactly — border, summary, Defaults/Custom status, two equal columns,
22px mono inputs, quiet Reset defaults — and introduces no tokens. It differs in where it sits:
the zone filters keep the shared filter editor rather than a dedicated one, so the panel opens
inside **Adjust condition**, after the condition's explanation and before Apply, while the
**Min strength** floor keeps its place in the parameters row above, visible from the one-tap list
too. It holds the chart study's six inputs in the chart's order: **Pivot lookback bars** 1-500,
default 20; **Max zones** 1-500, default 8; **Min strength** 1-500, default 2; **History bars per
timeframe** 1-500, default 300; **Fib confirmation %** 0-100, default 30; **Merge distance %**
0.01-100, default 3.31. The ranges are the chart dialog's own, so any geometry the study can hold
is expressible here and a filter opened on the trader's chart is never silently clamped; the
study's engine then applies its own effective ceilings (20 zones, strength 10), which the panel's
note states rather than enforcing twice. Two controls are named **Min strength** on purpose: the
one inside the panel prunes the zones the study keeps, the one above screens which symbols answer,
and the panel's note says so. History is counted in each timeframe's own bars, which the note also
states, because 300 is 300 daily, 300 weekly and 300 monthly bars of one daily history. The
Defaults/Custom badge is measured against what **Reset defaults** restores — the chart's own study
when there is one — so a filter that opened on the trader's settings is not labelled custom before
it is touched. A chip states its geometry beside its strength floor, and reopening it lands on the
settings rather than the one-tap list. Unlike the trend-line panel, this one opens **collapsed**
for a new filter however custom its geometry, and expanded only for a saved chip that carries one:
the explanation above it is six lines long in this editor, and opening six inputs under that would
push Apply out of the 560px panel on arrival.

**The Bollinger Bands filter** (`scanner-bollinger-editor`) is drawn in
`scanner-bollinger-editor.html` and follows TradingView's screener popup for this indicator. Length
and Timeframe are not a labelled row in the body: they are quiet words with a caret on the title's
second line ("20 ⌄ 1 day ⌄"). Each word is the selected option, and a transparent native select
covers it, so the caret sits right after the text and the whole word opens the list. The one-tap
list has no Plot control, because every preset names its plot. Its captions are TradingView's,
including **Overbought re-entry** for Upper crosses down Price and **Oversold re-entry** for Lower
crosses up Price. Manual setup stacks Plot, Condition, Target and Value as 34px boxes, 10px apart,
with no visible caption; the caption stays as the control's accessible name. Target comes before
the bounds. A new condition opens on Basis / Above or equal / Value with an empty "Enter value"
well, as TradingView's does. The close button, the Apply footer and the unit inside the well stay
the scanner's own. Only this indicator uses this anatomy; every other indicator keeps the labelled
parameters row.

**The VWAP filter** (`scanner-vwap-editor`, `scanner-vwap-settings`) is drawn in
`scanner-vwap-editor.html` and reviewed with Playwright and Selenium in both themes and at 390px
(`design/qa/2026-09-26-vwap/gallery-scanner-vwap-*.png`). TradingView's screener has no anchor or
band settings, so the parameters come from the chart's VWAP dialog and the editor is our shared
comparable-indicator editor. The one-tap list offers, worded from the price's side: **Price above
VWAP**, **Price below VWAP**, **Price crosses up VWAP**, **Price crosses down VWAP**, **Price above
Upper Band**, **Price below Lower Band**, **Price crosses up Upper Band** and **Price crosses down
Lower Band**. Each row carries a muted subtitle (Bullish bias, Bearish bias, Bullish crossover,
Bearish crossover, Stretched above the band, Stretched below the band, Upside breakout, Downside
breakdown), drawn as the app's condition rows are: 49px, a body-dense title over a label-dense
subtitle. The list is at most 320px tall and scrolls inside itself. **Manual setup** is not a row: it is the footer's
right-aligned button with the sliders icon, `{colors.surface-1}` with a `{colors.border-subtle}`
hairline, at weight 400. The header has a back arrow to the filter list. Each preset chooses its own
plot, so the parameters row above the list holds only Timeframe. A preset carries the VWAP settings
the editor is holding (the chart's VWAP when there is one, TradingView's defaults otherwise), and
the panel title's second line states them ("Session anchor · bands at 1 standard deviation").

Manual setup adds **Plot** (VWAP, Upper Band, Lower Band) beside Timeframe in the parameters row,
then the Condition and Target every average has (a new filter opens on "Above or equal" and a
Value target, as every average's Manual setup does), a USD Value well for a Value target, and a line
that explains the chosen plot in words ("Upper Band is VWAP plus 2 standard deviations, anchored at
the first bar of each year."). **VWAP settings** is the trend-line disclosure: collapsed, a
Defaults/Custom badge measured against what Reset defaults restores, two equal columns, a quiet
Reset defaults, and no new tokens. It holds the chart dialog's order: **Anchor Period**, **Source**,
**Bands Calculation Mode**, **Bands Multiplier**. Anchor Period offers Session, Week, Month,
Quarter, Year, Decade, Century and Earnings (stocks only); Dividends and Splits stay in the list,
disabled, under an `optgroup` labelled "No dividend or split history", and the note under the
settings repeats the reason in full, because the scanner keeps no dividend or split history. On a
venue without earnings, Earnings moves into a disabled group labelled "Stocks only". Source is
stated, not offered: "(H + L + C)/3" in a borderless `{colors.surface-0}` field at full ink, the
rule of `scanner-filter-parameter-fixed` applied inside the grid. Bands Multiplier is a 22px mono
number, min 0; ArrowUp/ArrowDown step by 0.5 and any typed value of 0 or more is valid, as in
TradingView. While Plot is VWAP, Bands Calculation Mode and Bands Multiplier drop to
45%, keep their values, and are described by the visible note "Bands Calculation Mode and Bands
Multiplier apply to the Upper Band and Lower Band plots." A caption that wraps to two lines (Bands
Calculation Mode) keeps its row's controls on one line: grid fields align their control to the
bottom. An invalid multiplier keeps what was typed, turns its field `{colors.negative}`, shows
"Bands Multiplier: enter 0 or more." and disables Apply. Only an empty, non-numeric or negative
value is invalid. Offset, Hide VWAP on 1D or
Above and Wait for timeframe closes are left out: a snapshot has no plot shift, no chart and no
forming bar. Every VWAP panel, the one-tap list included, stops at 560px: the header stays fixed
and the body scrolls under it. Select values are body-dense at weight 400.

The chip follows the comparable-indicator grammar, `[VWAP] [anchor] [band and width] [timeframe]
[condition] [target]`, like `BB 20 upper 1D below price`: `VWAP Session 1D below price`,
`VWAP Year upper ×2 1D below price` (two standard deviations), `VWAP Month upper +1.5% 1D below
price` (Percentage mode; a lower band reads `−1.5%`). The anchor always shows, because a bare VWAP
used to mean Session. The chip words the stored comparison, the VWAP plot against price, so
**Price above VWAP** reads `VWAP Session 1D below price`, as every average's chip does. A
percentage range uses the range format every average's chip uses: `by 0%–2%`. Summaries
ellipsize; the full text is the summary button's title. At 390px the panel keeps its 340px, its 12px
gutters and its 560px cap, the settings keep two columns, and the chip lane scrolls inside itself.

**SNR multi-timeframe support and resistance** reuses this editor, its numeric parameter well,
percentage condition field and applied chip. Its lookback defaults to 34 whole bars (1-500);
timeframe choices are Daily, Weekly and Monthly only. Support and resistance are independent
filters, as are different lookbacks and timeframes. Distance is positive before price reaches
the level, zero at the level, and negative after crossing it. The specimen lives in
`scanner-filter-builder.html` and uses the same states in both themes.

The chart catalog exposes **Support and Resistance Multi Time frame** (`SNR`) through the
existing picker, input dialog and legend. One lookback input applies to all three source
timeframes. Six continuous one-pixel line series replace the supplied Pine dots/crosses:
Daily support/resistance green, Weekly yellow, Monthly red. These user-requested plot colors
are editable data colors, like the other indicator plots; they do not change UI accent roles.
Six existing style color wells control Resistance Daily, Support Daily, Resistance Weekly,
Support Weekly, Resistance Monthly and Support Monthly independently, matching the reference video.
The plot-style menu recipe above supplies the same eleven choices and Price line toggle for each row; no new chrome token is introduced.

**EMA 20/50/100/200** uses the existing indicator picker, price pane and legend. Each
legend value matches its line. The four editable plot colors default to red (`#f23645`),
orange (`#ff9800`), aqua (`#00bcd4`) and blue (`#2962ff`) in order of length.

The chart catalog exposes **Moving Average Distance** (`MA Distance %`) through the existing
picker, input dialog, oscillator pane and legend. Its MA type is the Inputs tab's existing select
row, labelled `MA type`; the `#2962ff` line is an editable data color. No new chrome token is
introduced.

The chart catalog exposes **Average True Range Percent** (`ATR %`) the same way: picker, input
dialog (Length, Smoothing) and one value in the main chart's legend, with no pane and no plot. ATR's
`#b71c1c` is the editable color of that legend value. No new chrome token is introduced.

The chart catalog exposes John Person's **Persons Market Catcher** (`PMC`) and **Person's Pivot
Study** (`PPS`) through the existing picker, input dialog, panes and legend, in thinkorswim's own
data colors sampled from its chart: PMC's histogram `#55ffff` / `#0000ff` / `#ff0000` / `#ff00ff`
by stage and its 2px average `#ffff00` rising, `#0000ff` falling; PPS's 1px averages `#55ffff` slow
and `#e7c600` fast. All six and four are editable data colors. PMC's average changes color without
a gap: the segment into a bar takes that bar's color. PPS marks signals with a new plot marker
shape, a thinkorswim-style arrow (6px head, 2px shaft, 13px long) pointing at the bar from 2px
beyond its low (buy) or high (sell), in the signal's data color. A legend value takes its plot's
color on the bar it reads. No new chrome token is introduced.

The scanner separates commands from committed state. Its first lane is stable:

`[Search symbols] [Choose indices] [+ Add filter] [Strategies] ······ [Reset]`

The second lane contains **only applied conditions**, never permanent starter shortcuts. Applied
chips wrap on desktop and scroll inside their lane on compact screens; each carries one summary
button and a separate remove button. A removed condition disappears from the lane and can be added
again through the catalog. Summary text ellipsizes before a chip can widen the page.

The editor's numeric value is one well (`scanner-filter-value`) holding the input and the
unit. **The unit belongs inside the field**, at its right edge, because it is part of the
number; parked outside as a sibling it reads as a caption and the field looks unfinished. A
field carries one only when its value really has a unit — a percentage does, an oscillator's
reading does not, and a bounded range like "0–100" is not a unit at all and must not be
dressed as one. The well has no arrows: the chevron stepper it once carried was removed with
the app-wide `number-input` rule (no stepper on any number field).

**A typed number must parse, or Apply stays off** (`scanner-filter-value-invalid`). The editor
reads Value, From, To, From % and To % with the scan's own grammar: an optional sign, digits
with an optional decimal point and exponent, commas ignored, and one optional K, M, B or T
suffix. Text it cannot read, such as `1C`, `5%` or `$100`, stays as typed. The field and its
well turn `{colors.negative}`, one line under the fields names the bound ("Value must be a
number."), and Apply is disabled. Before this, such a chip was applied and then ignored by
the scan, and a Between with an unreadable To matched nothing. An empty bound only disables
Apply; it is not an error until something is typed. A strategy-signal filter likewise keeps
Apply disabled until a strategy is chosen and its day count is valid.

**Quantity fields write themselves compactly** (`scanner-filter-value-compact`). On the fields
that carry the K/M/B/T hint (volumes, market cap, enterprise value, share counts, employees,
revenue and the other dollar totals), a plain number of a thousand or more becomes its exact
compact form when the field loses focus and when Apply commits it: `1000000000` reads `1B`, and
`2500000000000` reads `2.5T`. The rewrite happens only when it is exact, so the condition never
changes meaning. Prices, percentages and ratios are never rewritten.

Inside the editor, the indicator parameter row mixes controls with facts. A parameter the
scanner serves only one way — MACD's fast/slow pair, which the snapshot precomputes at the
chart's shipped settings — is **stated, never offered** (`scanner-filter-parameter-fixed`). It is not
a disabled `<select>`: a disabled control promises something that could be enabled, and this
one never can. It keeps the input well and the caps label above it and drops only the border and
the caret — at the same 34px, in the same slot, at full ink. **It is not dimmed**: disabled
opacity would say "unavailable", and this reads as a stated fact that happens not to be
adjustable. Dropping the caret is what carries that; the row still reads as one row.

**The price-extreme entries in the filter catalog are New high, New low and Price range.** New
high and New low keep the TradingView-style menu: one-tap **52 weeks, 1 month, 3 months, 6 months,
All Time**, then **Custom…**. Choosing a preset applies it immediately. Custom opens a draft editor
with the same New high or New low title and the selected period. It does not add another catalog
entry. Price range is specified after the Custom editor below.

The Custom editor is one vertical sequence: **Period → Direction → Condition → Percentage →
Apply**. Period is a numeric whole value and a **Days / Weeks / Months / Years / All time** unit
select, inside one labeled group with two equal columns. All time hides the number and expands
the select; it means the available stored daily history. These are calendar spans, independent of
the scanner's Timeframe. Custom periods include arbitrary values such as 50 weeks.

Direction offers **Below high / Above high** or **Above low / Below low**. **Above high** and
**Below low** are disabled: the reference includes the current daily candle, so price cannot be
beyond that extreme. Saved filters keep an unavailable positive direction visible, explain it
immediately, and disable Apply until a supported direction is chosen. Saved zero-offset conditions
reopen on the supported side with the comparator reversed, preserving their meaning.
High defaults to Below high; low defaults to Above low. Condition offers **Less than, At most, Equal to, At least,
Greater than, Between**, with At least as the default. Every value measures percentage distance
from the selected high or low. For a high of 100, 80% below means 20; At least 80% below includes
20 and lower. For a low of 100, 30%–35% above means 130 through 135. The old ratio Measure control
and separate percentage catalog entries are absent; existing saved filters reopen using this
distance vocabulary.

Between replaces the single **Percentage** field with equal-width **From** and **To** wells,
each retaining its own `%` suffix. Its endpoints are inclusive. Between also adds an **Across
high** or **Across low** direction, with captions **From (below)** and **To (above)**, and accessible
input names From and To. For example, 20% below through 30% above a high of 100 means 80 through
130. Leaving Between removes Across and returns to the normal direction for that filter.
Below distances are 0%–100%; above distances can exceed 100%. Negative, empty, non-finite or
out-of-bound percentages, invalid periods, and reversed same-direction ranges disable Apply and
show a specific inline correction. An Across range permits either magnitude because its two
endpoints are on different sides of the reference.

Apply replaces the originating chip; Close leaves it unchanged, and Back returns to the period
menu. The chip always retains New high or New low, period, comparator and direction:
`New high · 52 weeks · ≥80% below`, `New low · 50 weeks · 30–35% above`, or
`New high · 52 weeks · 20% below–30% above`.

The gallery's `data-extreme-editor` variant follows the existing app manual-editor geometry:
340px panel, 48px header with 30px back/close slots, 14px body gutters/gaps, boxed fields with 6px
radii, and a separated footer with a right-aligned 32px Apply button. Period and percentage
range columns use an 8px gap. Captions remain muted uppercase; numeric inputs use the mono font.
The inline hint states that percentages compare the last price with the period's high or low,
including the current daily candle, and explains why price cannot exceed that high or fall below
that low. For All time it also states the available-history boundary.
Its palette uses design tokens in both themes, and the app renders it in the chart's theme. The
gallery includes normal high, interactive low range, Across, focus, invalid and disabled states,
reviewed in dark and light themes.

**Price range screens how wide a period's high-low band is** (`scanner-price-range-editor`), the
consolidation question: "the last 30 days stayed within 10%". It is the third price-extreme
catalog row under **Performance · Stocks**, after New high and New low. It has no one-tap list:
the row opens the editor directly, titled **Price range**, and Back returns to the filter list.
The editor is the Custom extreme editor without Direction, since a band has no side:
**Period → Condition → Percentage → Apply**, with the same Period control, the same six
conditions and the same From / To split for Between. A new chip opens on **1 month** and **At
most** with an empty percentage. The reading is (period high − period low) ÷ period low × 100,
from the same stored daily highs and lows New high and New low read, including the current daily
candle; the hint says so. Percentages are nonnegative with no upper limit, and Between needs From
≤ To; anything else disables Apply with the extreme editor's inline correction. Choosing the
catalog row again adds another chip rather than reopening the first, so two periods can screen
together, and the row keeps its check while any Price range chip is applied. Chips read
`Price range · 30 days · ≤10%` and `Price range · 3 months · 5–15%`. In the Custom table view
each period with an applied chip adds a sortable **Price range** column, sublabel the period,
printed in the percent format every other percent column uses.

**In a one-tap condition list the selected row leads on reopen.** Hover and selection share a fill
there, so position and the check are what carry the reader's current answer. This is scoped to lists
whose order is arbitrary: where the order is editorial -- a scale, a severity -- resorting it by
whatever happens to be selected destroys the thing the order was saying.

The 340px builder is a fixed floating layer anchored 6px from the control that opened it. Prefer
below/left alignment, then shift into a 20px desktop or 12px compact viewport gutter; flip above when
that side has more useful room. Its comfortable height caps at 560px, then shrinks to the available
visual viewport inside the same gutter; the catalog/editor scrolls inside the shell. Opening or focusing it must never
change document width or horizontal scroll. Escape closes it and returns focus to its opener.

### Command bar (`command-bar`)

One 48px band per page — never a brand strip stacked on a title strip.

`[mark] Wordmark │ Title  (badge) ······ ● status  [Primary]  [Ghost]`

- Mark 24px square, `{colors.accent}` fill, `{rounded.md}`. **No skew, no compound
  radius** — the 27px `skew(-7deg)` / `7px 7px 2px 7px` mark in legacy page CSS is
  drift, not a brand asset.
- Title `{typography.heading-sm}` (20/600) — the page's single type anchor, and the
  only role above 16px anywhere in the product. Everything else in the bar is 12–13px.
- `{components.button-primary}` is the page's **only** filled accent element.
  Secondary actions are `{components.button-ghost}`.
- `{components.divider}` separates brand from title, exactly as it separates
  toolbar clusters.

### Rail (`rail`, `rail-field`, `segmented`, `progress-rail`)

The rail is a bar, so it obeys the bar grammar in § Layout: **0-gap clusters split
by `{components.divider}`** (1px × 24px). A rail of eight ungrouped controls is a
defect, not a density win — grouping costs nothing and is the whole difference
between scanning and reading.

- Clusters are `inline-flex` with `{spacing.s4}` internal gap.
- `rail-field` controls are **28px at 13px** (the workbench setting of
  `{typography.label-dense}`); `{typography.eyebrow-cap}` (12px) is reserved for
  the caps label beside them, which is not interactive. The control height does not
  change with the density — TradingView carries 14px text in a 28px filter pill.
- `segmented` marks its selection with the universal committed grammar —
  `{colors.accent-soft}` plus a 40% accent hairline. Never a bespoke accent tint,
  never accent ink sitting on a tinted fill.
- Context/summary copy is right-aligned, one line, ellipsised. It never wraps and
  grows the rail; the full string stays in the DOM for `aria-describedby`.
- `progress-rail` is `{colors.accent}` on a 15% accent track, sitting at
  `bottom: -1px` so it overlays the rail's hairline instead of adding height.
  **In-flight work is accent. `{colors.focus-ring}` stays keyboard-focus only.**

### Tabs (`tab`)

The one sanctioned deviation from "selected = `{colors.accent-soft}`": a strip of
four filled tabs reads as four selected buttons. A tab is marked by a 2px
`{colors.accent}` bottom border plus `{colors.text-strong}` ink, with no fill.

### Data table (`data-table`)

`{typography.mono-cell}` (13px mono), `tabular-nums`, `{spacing.s4} {spacing.s5}`
cells, 1px `{colors.border-subtle}` row rules. Three rules make it readable:

1. **The header is chrome, not data.** `{colors.surface-2}` 60% wash, 13px/700
   sentence case, and a `{colors.border-strong}` bottom hairline — a heavier rule
   than the ones between rows. The hairline is what marks it as the header; caps
   at this size only cost width (§ Two densities).
2. **The frozen column must separate.** `data-table-sticky-col` keeps
   `{colors.surface-1}` and adds `box-shadow: 1px 0 0 {colors.border-subtle}`.
   Sharing the body fill lets the ticker smear into whatever scrolls under it.
3. **One column leads.** `data-table-lead` puts the metric the reader opened the
   table for at weight 600; every other numeric column stays 500. Emphasise two and
   ten columns of numbers go flat again.

Row hover is plain `{colors.surface-2}` — the universal grammar, not a partial mix.
Tone cells use the `-dense` tokens (see § Dense/ledger tones).

#### Sortable header (`data-table-header-sortable`)

A header that sorts stops being a caption and becomes a control, so it is drawn as
one: a `<button>` fills the whole cell and the cell's padding moves onto it. A
label with a separate caret beside it is two hit targets pretending to be one, and
the gap between them is where clicks get lost.

The caret is a **7×4px CSS triangle in `currentColor`**, `{spacing.s3}` after the
label — not a glyph, which at 11px would sit on a font's own baseline and blur.
Its box is reserved with `visibility`, never `display`: a column must not change
width when it becomes the sorted one. **Down means descending**, up ascending, and
it tracks the column's text alignment (right in numeric columns, left in the
frozen first one) so it never separates from the word it modifies.

States are the universal grammar, nothing bespoke: hover fills `{colors.surface-2}`
and previews the caret at 45% opacity — the column advertises what a click will do
— sorted fills `{colors.accent-soft}` with a 40% `{colors.accent}` hairline laid
inset over the header rule and colours the caret `{colors.accent}`, and keyboard
focus is `inset 0 0 0 2px {colors.focus-ring}`.

The sorted column does **not** also take `data-table-lead`. Lead marks the metric
the table exists for and is fixed per table; sorting is transient. Two emphases
competing in one row of headers flatten each other.

Sorting a paginated table is a **server** concern. If the endpoint pages, the sort
parameter goes to the endpoint — a header that reorders only the rows currently
downloaded is a lie the design cannot signal its way out of.

#### Column resizer (`data-table-resizer`)

Rest is **invisible**. A vertical rule between every column turns a quote list into a
spreadsheet, so the boundaries exist only while the reader is looking at the header:
one hover anywhere on the header row reveals the whole set at 1px
`{colors.border-subtle}`. That is the advertisement — the table says "adjustable" at
the moment the reader is in a position to adjust it, and says nothing the rest of the
time.

Enter a grab zone and that one boundary commits: **2px `{colors.accent}`** across the
header, plus a **12% accent guide** continuing down the body to the bottom of the list,
so the reader can see which rows the drag is about to reflow. It is the same
accent-on-drag grammar as the chart's pane handle; below the header it is a tint, not a
line, because at full strength it reads as a table border that just appeared. The state
is on **hover**, not only on drag — an affordance the reader has to press to discover is
not an affordance.

The zone is **7px** and straddles the boundary. The line is 1px, but nobody aims at 1px,
which is why the zone is positioned against the cell rather than being a border on it.
In the watchlist the line reads `--wb-divider`, the widget bar's alias for
`{colors.border-subtle}` — that pane carries TradingView's measured light palette, as the
rest of its chrome already does.

**A numeric divider resizes the column to its left; the last column absorbs the delta.**
Columns in between keep their width and simply shift. Handing that delta to the immediate
right-hand neighbour would make every numeric drag a two-column edit: widening one column
would silently re-narrow one the reader had already fixed. The Symbol divider is the boundary
case because Symbol has no stored width; it pays the first visible numeric column so the line
can close the leading gap while that column's right edge and every later column stay anchored.
The widest rendered value supplies a live minimum width, preventing the price from spilling into
its neighbour. The last column still has no resizer of its own, only the table's edge.

#### Detached header (`data-table-detached-header`)

Some tables cannot scroll their header with their body — the watchlist's does not,
because the resize guide is measured against a box the header and the list share.
The moment the header sits *outside* the scroller, **the scroller must not take
layout width from the rows**: on any platform with classic space-taking scrollbars
every value slides a scrollbar-width left of the label above it, and a column of
numbers that no longer lines up with its own header reads as broken alignment
rather than as a scrollbar. Hide it — `scrollbar-width: none` plus the WebKit
pseudo-element — so the header and the rows keep one right edge everywhere.
Reserving the space instead (`scrollbar-gutter: stable`) also aligns them, but it
buys the alignment with a permanent empty strip the reader never asked for.

The **edge gutters are 16px on both sides** and are built from two halves, not one:
the last numeric column stops `{spacing.s4}` short of the table's edge and carries
another `{spacing.s4}` of its own padding, and the first cell's content clears the
row's marker track by the same total. Both measured off TradingView's watchlist at
its 300px default, which this table tracks.

#### Scanner frozen symbol column (`scanner-results-symbol-col`)

The scanner results table's Symbol column is `data-table-sticky-col`: sticky at left 0,
opaque `{colors.surface-1}`, and the 1px `{colors.border-subtle}` cast on its right edge.
It is 330px wide on desktop and **194px at phone width** (≤720px), which is the width of
TradingView's screener frozen column, measured at both 390px and 402px viewports. The
cell padding stays `0 12px`, so the content is 306px on desktop and 170px on a phone.

**The frozen cell stays a real table cell.** The badge, ticker chip and name are laid out
by a flex wrapper inside the cell, never by the `<td>` itself. A `display: flex` `<td>` is
not a table cell in either engine, so its width rules stop sizing the column. The table's
min-width surplus then flows into column 0, and the sticky Symbol header grows to about
393px and covers every header title that scrolls under it (Price, Chg %, Mkt cap). In
WebKit (iPhone Safari) the body cell's sticky containing block also becomes an anonymous
wrapper cell, so the frozen cell scrolls away after about 63px.

At phone width a row reads on one line, like TradingView's: the 24px circle badge, 9px,
the ticker chip (unchanged recipe), 10px, then the company name, ellipsized into whatever
width is left. The name gives way first and can shrink to nothing; the chip keeps its
width. A ticker wider than the room beside the badge ellipsizes inside its chip and does
not widen the column. Row height (43px
on a phone) and the header are unchanged, and the header cell of column 0 is exactly as
wide as the body symbol cells in every engine. Drawn in
`gallery/components/data-table.html`.

#### Scanner pinned header (`scanner-results-pinned-header`)

The scanner page scrolls the document, and the results viewport scrolls only sideways. A
sticky header row inside that viewport has nothing to stick to, so it used to leave with the
first rows, and a reader deep in the list could not tell Price from Mkt cap. The titles are
now a `data-table-detached-header`: their own table above the viewport, sticky at the
topbar's height (64px, 48px at phone width) for the whole results panel, at z-index 20. That
is over the frozen Symbol cells and under the topbar (30) and every scanner dialog and menu
(40 and up). The header leaves with the footer at the end of the panel.

The page keeps its single scroller on purpose. A viewport with its own bounded height, which is
how TradingView's screener pins its header, only works when the whole page is one fixed-height
frame. On this page it would be a scroller nested inside a scrolling page: a swipe that starts
on the rows would scroll them while the filters stayed on screen and the bottom of the
viewport stayed below the fold.

**One set of column widths.** The columns are sized by their content, so the header table
cannot size itself. A zero-height copy of the title row stays inside the rows' table
(`aria-hidden`, `inert`), so every title still counts in the column widths. Each of its cells'
widths is written onto the header table's `<col>`s (`table-layout: fixed`) whenever one
changes, before paint. The frozen Symbol column keeps `scanner-results-symbol-col` in both
tables.

**Sideways, in step.** Both containers scroll sideways and follow each other, so a swipe or a
wheel on the titles moves the rows too, as it did when they shared a scroller. Only the
container the reader last touched, wheeled or focused is followed, so the position copied to
the other one never echoes back during momentum. The header's scrollbar is hidden; the rows'
viewport keeps its own. Drawn in `gallery/components/data-table.html`.

### Metrics (`metric-tile`, `metric-band`)

A tile is a `{typography.cell-label}` label over a mono `tabular-nums` value, so
values align down the grid. Sentence case, not caps — the label is read, not
glanced at (§ Two densities). The trailing `detail` span is 13px at 78% opacity —
a *second reading of the same number* (a percent beside a dollar), never a second
number.

`metric-tile-primary` raises the value to `{typography.heading-sm}`. Exactly one
section per pane may carry it.

### Code editor (`code-editor`, `code-editor-gutter`, `code-editor-diagnostic`)

> Drawn in `gallery/components/code-editor.html`.

Every other workbench element is for *reading* — a table, a tile, a rail. This is
the one surface the user **writes** into (`/backtester`, and the Strategy Lab dock
on `/`). It is deliberately the smallest honest editor: a gutter, the source, one
diagnostic. No minimap, no icon column, no syntax colouring — ProScript is a
twenty-line language and decoration would be the only thing added.

**Row height is a hard 21px, never a ratio.** The gutter and the error wash place
rows by multiplying that number, so a computed `13px × 1.62 = 21.06px` would drift
a full pixel every seventeen rows and visibly desync the numbers from the code.
Ratios are for prose; a gutter needs an integer.

**The source does not wrap** (`white-space: pre`, `wrap="off"`). One logical line
must be one visual row or the gutter is lying about where line 40 is. Long lines
scroll horizontally underneath a gutter that does not move with them.

**The gutter is chrome, not data.** Numbers sit at `{colors.text-muted}` against
the code's `{colors.text-strong}` — the second voice in the box. Exactly two things
brighten a number: the caret line (`{colors.text-strong}`, no fill — where you are
is not a selection) and an error (`{colors.negative-dense}` at 600 plus a `●` in
the gutter's left slot, so the digits stay right-aligned in one column whichever
row is marked).

**An error is marked twice.** The row wash says *where*, the diagnostic strip says
*what*. A wash alone is a puzzle; a message alone makes the reader count rows. The
strip is the `error-banner` construction turned bottom-up — border-**top**, because
it sits under the code it is about — and it is a `<button>`: it puts the caret on
the offending line. It is **absent**, not empty, when the source compiles. Errors
the compiler cannot pin to a row label themselves `Source` and paint no wash; the
strip never claims a line it does not have.

Keyboard focus rings the **surface**, not the text field inside it — a ring drawn
around the code but inside the gutter would cut the box in half. It is an `outline`
rather than a `box-shadow`: per CSS paint order an outline is drawn *after* the
element's descendants, so it survives over the gutter and source fills, where an
inset shadow on the same box would be painted underneath them.

**Frozen is the one sanctioned deviation from "disabled = 45% opacity."** While a
run is in flight the source cannot be edited, but it still has to be *read* — 13px
mono at 45% is not readable. The source fill goes inert at
`{colors.surface-2}` — the one fill that stays distinct from both the resting well
and the gutter in both polarities — and the caret goes; the ink stays
`{colors.text-strong}`.
45% opacity is for controls you might click, not for text you must read.

#### The head (`code-editor-head`, `code-editor-lang`)

A `code-editor` that accepts more than one language grows a head: the source label,
a flexible spacer, the language switch, and a trailing slot for whatever else speaks
about the whole buffer — the action that rewrites it (`/backtester`) or its line count
(the Publish indicator dialog). 32px, one hairline underneath, filled one step off
`{colors.surface-1}` toward `{colors.surface-2}` — the same "this row is chrome, the
box below is content" move the footer makes from the other end. The trailing slot is
also the first thing dropped when the row runs out of width: it is derivable from the
source, and the switch is not.

**The switch is mono, the label beside it is not.** § Two densities puts chrome in
Rubik and live values in `{typography.mono-dense}`; a language name is neither a
tick nor prose but a *token of the language itself*, and setting `ProScript` or
`Python Beta` in the UI face would be the only place in the product where an
identifier is not in the mono face. The `{typography.micro-cap}` "Language" label
in `{colors.text-muted}` is ordinary compact-field chrome and stays Rubik.

**The action is the quiet text button, never the accent one.** "Restore example"
throws the buffer away; the accent belongs to the footer's commit, and two accent
buttons framing one editor would make the destructive one look like the goal.

**The switch freezes; the source does not.** While a run or a publish is in flight
the switch takes the ordinary 45%-opacity disabled state — the buffer it selects
between is already committed, and there is nothing in it to read. That is not a
contradiction of the frozen-source exception above: the exception exists because
13px of mono at 45% is unreadable, and applies to *text you must read*, not to a
control you might click.

#### The name readout (`code-editor-name`)

> Drawn in `gallery/components/code-editor.html`.

A buffer that will be **published into a shared library carries a name**, and that
name is written *in the source* — `indicator "EMA ribbon"`, or
`indicator("EMA ribbon")` in the Python dialect — never in a field beside the
editor. Two names for one study is one too many: a field would have to win or lose
against the declaration on every save, and either answer is a surprise.

So the footer's leading slot reads the declaration back: **`PUBLISHES AS` ·
*the name***. It updates on every keystroke, which is the whole point — the author
finds out what the community will call the study while they can still change it,
rather than by publishing and reading the row.

**The label is chrome, the name is a value.** Rubik micro-cap in
`{colors.text-muted}` against `{typography.mono-dense}` in `{colors.text-strong}` —
the same split the head makes between "Language" and `ProScript`. It is one line
and ellipsises; the footer is 24px and a two-line footer is a different component.

**Unset is muted, not negative.** A buffer nobody has named yet is not an error, it
is unfinished; the readout says `name this with indicator "…"` in the muted ink and
stops there. When it *becomes* an error — at publish — the diagnostic strip says so,
against the line that is missing. A footer that turns red while someone is still
typing line 1 is a footer people learn to stop reading.

This slot replaces a static per-language sentence that used to sit there ("AST-only
sandbox", "Statements run from top to bottom"). Both facts are already carried by
the dialog's badge and by the syntax guide beside the editor; the name was carried
nowhere.

#### The community row's language (`script-row-kind`, `script-row-edit`)

> Drawn in `gallery/components/menus.html`.

A published study is a menu row plus two things a built-in indicator has no use for.

**The trailing slot names the language the author wrote in** — `ProScript` or
`Python` — not the language the row is stored as. Every study is lowered to ProScript
before it is saved, so a row that labelled a Python study `ProScript` was letting the
storage format leak through the one surface that is about *authorship*, which is
exactly the thing a reader cannot check for themselves.

**The pencil belongs to the rows you published, and it is always visible.** The
favourite star on a built-in row hides until hover because a favourite is a whim you
can discover by pointing at the row; editing what the whole community sees is not a
whim, and on a touch screen a hover-only control does not exist at all — the same
reason the indicator legend keeps one always-visible action under `(hover: none)`.
It sits **outside** the row button: the row
adds the study to the chart, and a control that does something else may never be
nested inside the control that does. Its 28px slot is **held open on every row**;
without that the language label steps in and out by 28px from row to row and stops
reading as a column.

**A row you published is marked, and it is also somewhere.** The Community list
carries a `Yours` pill (`{colors.accent-soft}` + 40% accent hairline, the selected
grammar) on your own rows, because in a list of everybody's studies the only other
way to tell yours apart is to notice it has extra buttons. And ownership gets its
own rail category — **My scripts**, beside Favorites under Personal — because
*where do I edit mine* should be answered by a place, not by spotting a control.
That list drops the `Community ·` prefix, which is true of every row in it and
therefore says nothing, and spends the line on when the study last changed.

**The trash follows the `row-action` grammar** (§ Right widget bar): muted at rest,
`{colors.negative}` ink on `{colors.surface-3}` on hover. At rest the row is not
dangerous and is not painted as though it were; the counter-accent is spent at the
moment the pointer is on the control that destroys something.

**The unset readout names the line to type**, in the dialect the buffer is in —
`name it: indicator "Name"` or `name it: indicator("Name")`. A readout that only
says a name is missing makes the reader go and find out how to supply one.

### States (`skeleton`, `empty-state`, `error-banner`, `route-error`, `notice-warn`, `pager`)

> Drawn in `gallery/components/loading-states.html`.

- `skeleton`: a `{colors.skeleton-base}` block with a `{colors.skeleton-sheen}` gradient
  sweeping across it at `{motion.skeleton}`. Three variants that differ in **radius only** —
  `{rounded.pill}` for a line of text or one numeric cell, `{rounded.xs}` for a block,
  `{rounded.circle}` for a logo slot. See the four rules below.
- `empty-state`: a **dashed** `{colors.border-subtle}` frame at `{rounded.md}`,
  capped at 420px and centred. Dashed says "this fills in"; solid would say "this
  is finished." An empty state that owns most of the viewport earns an action
  button — two lines of grey text in a void does not.
- `error-banner`: `{colors.negative-dense}` on a 6% negative wash with a 45%
  negative hairline. Loud enough to stop a scan, quiet enough to sit above data
  without becoming the subject. `notice-warn` is the same construction one step down.
- `route-error`: the full-viewport failure surface — Next's `error.tsx` / `global-error.tsx`.
  `empty-state`'s centred 420px card, but with a **solid** 45% negative hairline on a 6%
  negative wash and a `{typography.micro-cap}` label in `{colors.negative-dense}`, both
  borrowed verbatim from `error-banner`. See "Loading is not empty is not failed" below.
- `pager`: 40px footer, count in `{typography.mono-dense}`, prev/next at 28px.

#### The four rules of `skeleton`

**1 · A skeleton is content-shaped.** It takes the width and height of the thing it stands in
for, so it owns a radius and a fill but never a dimension — size is not a variant axis. A
price cell becomes a price-width bar *inside that cell*; screener rows become skeleton `<td>`s
inside the real table. The centred spinner over an empty body is the thing this replaces: it
hides the shape of the answer and then jolts the layout when the answer lands. Vary the bar
widths down a column — a column of identical bars reads as a rendered UI element rather than
as absent text.

**2 · Loading is not empty, and loading is not re-loading.** `empty-state` is **dashed**
because "this fills in"; a skeleton is **solid** because it is already filling in. Rendering
the empty state during a fetch tells the reader there is nothing here, which is a claim the
code has not earned yet. At the other end, a value that is re-polling keeps its number and
flashes (§ Price flash) — a skeleton means *never had this yet*, and nothing else. The
corollary is that a surface which cannot tell "not fetched" from "fetched, no value" has a
data bug, not a styling gap: give it the settled flag first, then the placeholder. `—` is
then free to mean only the second thing.

#### Loading is not empty is not failed

Rule 2 above draws the line between `skeleton` and `empty-state`; `route-error` is the third
point on it, and the border says which is which. `empty-state` is **dashed** — nothing here
yet, something will fill it. `route-error` is **solid** — this did not empty, it *failed*, and
it stays failed until the reader acts. Rendering a skeleton or an empty state after a throw
tells the reader to wait for something that is never coming.

Two consequences:

- **The action button is required, not earned.** § `empty-state` says a state owning most of
  the viewport *earns* a button. An error screen without one is a dead end, so here it is
  mandatory: a primary that retries the segment, and a secondary that leaves for a surface
  known to work.
- **A 404 is not an error.** `not-found.tsx` keeps the plain dashed `empty-state` card. The
  page is absent; nothing broke, and dressing it in negative ink overstates what happened.

Both live inside the route's own frame, so the surrounding chrome survives the fault — the
same reason the app shell above draws its skeletons into the real frame rather than over a
blank canvas.

**3 · The 140ms delay belongs to the component.** `{motion.skeleton-in}` is a 160ms fade with
a 140ms delay and `animation-fill-mode: both`, so the block is held at zero opacity through
the delay and a fetch that resolves faster than that never paints at all. Callers must not
implement their own debounce around it; a skeleton that flashes for 60ms is worse than the
blank it replaced.

**4 · Colour never animates.** The sheen is a fixed gradient on a pseudo-element that
*translates* across the block. `color-mix()` inside `@keyframes` does not survive the CSS
build — the `from` frame is dropped — and transform is
the compositor path regardless. Under `prefers-reduced-motion: reduce` the sheen is hidden and
the block goes static; the fade-in is dropped with it, so the placeholder appears immediately.
That is deliberate: the delay exists to hide *motion*, and there is none left to hide.

A skeleton is the system's one component with **no pointer states** — no hover, no active, no
focus, no disabled. Its state axis is motion. It is `aria-hidden`; the *region* carries
`aria-busy` and an `sr-only` `role="status"`.

**The app shell.** `EmailConfirmationGuard` and `AuthGate` block their whole page while
`getSession()` is in flight, so the loading screen there is the terminal's own frame — built
from `{frame.topbar-height}` and `{frame.rail-width}` — with skeletons in the slots, not a
spinner on an empty canvas. A shell that already has the right shape also means nothing
reflows when the real chrome mounts.

**Surfaces with their own palette** re-point `{colors.skeleton-base}` and
`{colors.skeleton-sheen}` locally rather than forking the recipe — that is why the two are
named roles and not direct `{colors.surface-2}` / `{colors.surface-3}` references. The sheen
is always **one rung up the ladder** from the base: lighter on dark, darker on light. The rule
is the rung, not the direction.

## Admin console — the operations surface

`/admin` is **not** the terminal. It is a separate, deliberately single-theme
system: a fixed dark operations console with its own palette (`{colors-admin.*}`,
scoped to `.admin-shell` in the app and `.admin-scope` in the gallery). It has
never shipped a light variant, and the database studio does not introduce one —
that omission is a decision, not drift. The two-accent lime/pink rule above
governs the terminal only; the console's semantic inks are green (healthy),
yellow (attention), red (blocked) and blue (informational and *current*).

The console's state grammar mirrors the terminal's with console values:
rest = `{colors-admin.admin-panel}` · hover = `{colors-admin.admin-panel-raised}`
+ `{colors-admin.admin-border-strong}` · current/selected =
`{colors-admin.admin-select}` + a 40% blue hairline · keyboard focus = a 2px
`{colors-admin.admin-blue}` outline at 2px offset · disabled = 45% opacity.

### Database studio

Drawn in `design/gallery/components/admin-database-studio.html`; implemented at
`/admin/database`. It renders every table with its data, the relations between
tables, and the Postgres/Supabase feature inventory behind them.

- **`admin-studio-subnav`** — the section's own row of pill links under the
  existing `admin-topbar`. Current section carries the blue wash, never a
  different type weight.
- **`admin-studio-schema`** — schema switch; the table count rides in mono at
  11px and turns blue when the schema is current, so the row reads as data.
- **`admin-studio-card`** — one card per table: mono name, RLS pill, and three
  mono metrics (rows, size, columns) on a 3-column grid. Row estimates are
  prefixed `~` when they come from the planner rather than an exact count.
- **`admin-studio-pill` / `admin-studio-badge`** — the pill carries table-level
  state (RLS on/off, relation count); the badge carries column-level key roles
  (PK yellow, FK blue, unique green). A `public` table with RLS off is
  `warn`, because on this deployment that is a finding, not a neutral fact.
- **`admin-studio-table`** — the shared dense ledger for columns, data rows,
  policies, indexes and every inventory list. Sticky header, mono data cells one
  step calmer than labels (`{colors-admin.admin-mono-ink}`), and `NULL` rendered
  as an italic muted keyword so it can never be mistaken for the text "null".
- **`admin-studio-erd-node` / `-edge`** — server-rendered SVG. Nodes are panel
  boxes with a raised header; key columns take the yellow ink; edges are blue
  1.25px curves with endpoint dots and a mono constraint label.
- **`admin-studio-editor` / `admin-studio-notice`** — the read-only SQL console
  and its guard messages. The `info` notice states the read-only contract on
  every render; the `danger` notice names the rejected keyword.

**Density:** cards on a 268px minimum track, 12px grid gap; ledger cells 8/10px;
pills 22px; badges 18px; sub-nav 34px. Nothing in the console grows padding to
fill space — it drops columns instead.

**Type:** the console owns no font sizes. Every rule resolves through the shared
`{typography.*}` tokens — chrome on `{typography.control}`, ledger body on
`{typography.control-light}`, column and metric labels on `{typography.micro-cap}`,
mono values on `{typography.price-mono}` / `{typography.mono-dense}`, the SQL editor on
`{typography.mono-cell}` — so the same grep gate that guards the terminal
(`font-(size|weight): [0-9]` must return nothing) guards the console too.

## Do's and Don'ts

### Do
- Consume tokens only: `var(--surface-2)`, `var(--accent-soft)` … Every color in
  app CSS must resolve to a token in this file.
- Keep the state grammar universal: rest = quiet, hover = `{colors.surface-2}`,
  committed = `{colors.accent-soft}` (+ accent hairline), keyboard focus =
  `{colors.focus-ring}`.
- Use `{typography.price-mono}` for every live number.
- Use the surface ladder for docked depth and shadows only for floating layers.
- Draw a component in `design/gallery/` and get it approved before writing app
  code (see WORKFLOW.md).

### Don't
- Don't introduce new hex values, new accents (no teal/orange/blue fills), or a
  third semantic color — lime and pink carry the whole system. The chart canvas's
  TradingView marks (candles, earnings markers, extended-hours bands) are the one
  exception the Overview names.
- Don't use lime for body text or large fills; `{colors.accent-soft}` is the
  ceiling for washes.
- Don't round docked chrome or shadow in-plane elements. The Financials view's frame corner is
  the one exception (§ Shapes).
- Don't go below 11px for anything interactive; 10px is caps-badges only.
- Don't invent radii (7px, 5px are legacy drift) or spacing off the 2/4/6/8 grid.
- Don't dim disabled controls by remapping to grey — use opacity.
- Don't spend `{colors.focus-ring}` on progress, running states, or anything else
  that is not keyboard focus.
- Don't stack a brand strip above a title strip, or leave a page rail as an
  ungrouped row of controls — one `command-bar`, clustered `rail`.
- Don't emphasise more than one metric band or more than one table column; the
  hierarchy only exists while it is scarce.

## Responsive Behavior

### Breakpoints

| Name | Width | Key changes |
|---|---|---|
| Desktop | ≥ 1201px | Full chrome: left rail, right widget bar, all command clusters |
| Compact | 768–1200px | Primary chart controls remain direct; secondary chart and widget actions move into **More chart actions** beside the account button |
| Mobile | ≤ 767px | The mobile chart shell below |

At Compact width, **More chart actions** opens the existing searchable command palette. It is
the responsive home for replay, undo/redo, layout/save, settings, fullscreen, snapshot, trade,
publish, and widget destinations; hiding a desktop trigger must never make its action
unreachable. **At Mobile width there is no overflow button** — every one of those triggers is
present in the command row and the row scrolls instead. A phone has one job on this page, and
burying its controls a tap deeper to save a row that the row does not need is the wrong trade.

### The mobile chart shell (`mobile-shell`)

The chart region is drawn in `gallery/components/mobile-shell.html`; the menu that
replaced the bottom navigation is drawn in `gallery/components/account-menu.html`.

```
┌───────────────────────────────────────┐
│ ☰ [◎ COST ▾] ● 1D ▮ ƒ ⏵ ↶ ▦ ⚙ … [acct]│  38px, one row — and it scrolls
├───────────────────────────────────────┤
│▌                                      │
│▌                chart                 │  everything else
│▌                                      │
└───────────────────────────────────────┘
  14px rail tab; the 44px rail slides over the chart
```

- **The shell is `100dvh` and `overflow: hidden`.** Never `100vh` — mobile Safari
  resolves `vh` against the URL-bar-expanded viewport, so `100vh` buries the last
  ~60px of chart under the browser chrome. `overscroll-behavior: none` keeps a drag
  on the canvas from becoming a pull-to-refresh. The document does not scroll; the
  chart does. Below the 38px bar, every remaining pixel of height and width belongs
  to the canvas.
- **The bar keeps its 38px and its single row — and that row scrolls.** It never
  wraps: labels drop to glyphs (`chart style`, `indicators`, the exchange under the
  ticker), and whatever still does not fit is reached by swiping the row rather than by
  hiding it. A wrapped command bar is a defect — every row it grows costs the chart the
  same height. Nothing inside the row may shrink (`flex: 0 0 auto`): a shrinking control
  squeezes itself to fit, the row stops overflowing, and the scroll never happens.
- **Sideways is the row's only axis.** The row is the bar minus its hairline, so no
  command in it may be taller than that — a 38px control centred in the 37px row
  overhangs by half a pixel at each end, and `overflow-x: auto` makes the other axis a
  scrollport too, which iOS then rubber-bands a whole row's worth on a vertical drag.
  The row is `overflow-y: hidden` and `touch-action: pan-x`, so a finger can only take
  it sideways.
- **The menu does not scroll, and neither does Log in / Sign up.** The menu is
  `sticky; left: 0`, carrying the bar's own fill so commands pass beneath it. On the right
  only the *guest* cluster is pinned: it is two pills wide and the sign-up path must never
  need a swipe. The signed-in cluster is some 700px of commands — pinning it would blanket
  the row — so it scrolls, and its account actions are in the menu as well. A 12px fade
  marks whichever edge still has something past it; the affordance is the fade, not a pair
  of arrow buttons, which would cost more width than they reveal.
- **The rail is closed on every load**, and a 14 × 48 tab on the left edge of the chart
  opens it. Open, it keeps its 44px width and 38px rows but floats *over* the canvas with
  `{shadow.menu}` instead of taking a column, so the plot never reflows and a drawing
  stays where it was drawn when the rail closes. It still does not become a sheet: a
  sheet costs a tap plus an occlusion, while the tab costs 14px and no tap at all to
  read past.
- **There is no bottom navigation.** Watchlist, Chart, Explore and Community are rows in
  the menu the ☰ opens, grouped under **Go to** above the account rows, with the chart's
  current destination marked `aria-current="page"`. That returns 56px plus the safe area
  to the chart, which is the point of the shell.
- **The right widget rail is hidden by default.** Choosing a widget destination from the
  menu opens that page as a contained drawer over the chart, running to the bottom of the
  shell now that nothing sits below it. The drawer has its own label and Close control;
  closing it restores the full chart. A persisted desktop widget selection does not open the
  drawer automatically on a phone.
- **The menu is the mobile account entry too.** Guests can open sign-in or create an
  account there; signed-in users can open account actions and log out. The existing
  compact and desktop account controls keep their current behavior, and a guest choosing
  a gated destination still lands on sign-in exactly as before.
- **Chart command menus stay anchored dropdowns**, clamped to the viewport
  (`position: fixed; top: calc({frame.topbar-height} + 8px)`, insets of 10px, height
  capped against `100dvh`). Not bottom sheets: the trigger stays visible, and the
  same menu markup serves both form factors. The account menu and mobile sign-in
  chooser use the full-screen modal surface specified above.

### Touch & density
- Interactive rows never shrink below 30px, inside a 38px bar; icon-only buttons
  keep a ≥32px wide hit area, and rail buttons are 44 × 38.
- Density is preserved on mobile — the system drops *labels*, not controls, and never adds
  padding or grows type. At Compact width the secondary triggers move into More; at phone
  width they stay in the row and the row scrolls.
- The canvas owns touch: `touch-action: none` on the chart, and the page is
  published with `user-scalable=no`, because the chart implements its own pan and
  pinch-zoom. Browser zoom fighting chart zoom is the worst mobile-chart defect.

## Iteration Guide

Auto Trend Lines length controls reuse the existing Inputs dialog rows and numeric
inputs, including its focus treatment, without new app CSS or tokens. The two rows
appear after Lines per side. Their note explains confirmed-touch length and the zero
defaults. Saved layout settings retain both values; Defaults restores both to zero.
The Dialogs gallery contains reviewed dark/light, keyboard-focus and disabled examples.

1. One component per iteration. Reference tokens and component names literally
   (`{colors.accent-soft}`, `button-toolbar-active`) — never paraphrase.
2. New element? Start at `design/proposals/_TEMPLATE.md`, then draw it in
   `design/gallery/components/` using only `../tokens.css` variables.
3. States are separate frontmatter entries (`-hover`, `-active`, `-focused`,
   `-disabled`) — don't bury them in prose.
4. Promotion to this file is the approval gate; app code lands after, consuming
   the same variable names.
5. If implementation reveals a better value, change it HERE first, then in the
   app — the two must never drift.
## Native app entry screen — Watchlist

The native React Native app opens on **Watchlist**. The visual reference is the
user's `ScreenRecording_09-06-2026 13-43-22_1.MP4`, specifically its initial index
rows and scrolled stock rows. This scoped reference promotes a white mobile
surface, native system typography, teal gains and red losses. The existing
desktop terminal palette, typography and mobile chart shell stay independent.
Native values are exported by `--mobile-*` tokens; the native implementation maps
the exact roles and values to TypeScript.

The gallery reference is `gallery/components/native-watchlist.html` (light by
default, `?theme=dark` for future parity, `?states=1` for state specimens,
`?status=loading|ready|stale|unavailable|unsupported|mixed` for quote states and
`?sheet=sort` / `?sheet=quote` for supporting sheets). Dark is a future design
reference; the shipping native app uses light appearance.

- Respect platform safe areas and the operating system status bar; do not draw
  fake time, battery, camera island or device frame in the app.
- Keep a 48px fixed top bar with a 44px options target and 44px search target.
  The centered brand pairs the 22px brand tile (`brand-logo`) with 16px/600 **TradingVoo**
  text and a 5px gap. Header horizontal inset is 6px. Search reveals a local
  symbol/company field. The screen respects native safe areas, with a 12px
  minimum top inset and 8px minimum bottom inset for web parity.
- Follow with a 52px horizontally scrollable collection selector. The selected
  list is a neutral rounded tab with 14px corners, 13px horizontal padding,
  17px/600 type and 10px gaps. Signed out there is exactly **one** collection,
  **Watchlist**, named after the website's own default list and holding every
  seeded symbol — indices and ETFs in the untitled leading group, then **Stocks**,
  then **Crypto**. A category never has a collection of its own: a signed-out
  visitor has no lists to switch between, and the selector fills with the
  account's saved lists once one is signed in. Quote scrolling must not move
  the fixed header, collection selector, quote status strip or bottom bar.
- Below the collection tabs, keep a quote status strip at least 44px tall, with
  16px horizontal insets and an 8px gap. Use 12px muted text, 16px line height
  and a right-aligned **Refresh** button with a 44px touch target, 8px horizontal
  padding, 14px corners and 12px/600 foreground text. Status may wrap on narrow
  screens. Reuse `--mobile-background`, `--mobile-muted`, `--mobile-foreground`,
  `--mobile-selected`, `--mobile-focus` and `--mobile-disabled-opacity`.
  Status reads **Loading quotes…**, **Fetched HH:MM:SS · Prices may be delayed**,
  **Some quotes unavailable**, or **Quotes may be stale**. Fetched time is the
  successful response receipt time, distinct from the provider quote timestamp.
  Refresh is disabled during loading and uses the existing neutral interaction
  states. Only pulling the list down shows its spinner; the button and the timed refreshes
  show this strip alone. No new palette is introduced.
- Rows are at least 60px with 4px vertical padding, separated by a 1px divider with a 16px leading inset. Each has
  a 36px circular identifier, 12px gap, flexible ticker/company column and
  right-aligned price/change column: 128px, capped at 44% of row width; crypto
  uses the full 44%. Long prices and changes may scale to 80% to avoid clipping.
  Tickers and prices use 18px type; company and change text use 15px, with the
  platform tabular-number variant. This native typography is a scoped exception
  to desktop Rubik/Monaco. Quote rows omit decorative market and delayed markers;
  market session appears in quote details only when supplied. Price and change
  text each use an explicit 100% width and right alignment within the quote
  column. Price and change text use natural line height: fixed heights can clip
  the native text box and force iOS `adjustsFontSizeToFit` to shrink fetched
  values after a loading placeholder. Do not constrain either numeric line.
- A changed price follows § Price flash with `--mobile-positive` / `--mobile-negative`: the
  whole number for 500ms, then only the changed digits until the next change. It applies to
  every row, whether the new price was streamed (crypto) or polled. The change line keeps its
  own colour. The first paint, and a price after an em dash, is plain. The system's Reduce
  Motion setting drops the 500ms step. Streamed prices also move the symbol page and the
  Chart tab's legend, without the flash. **Biggest gainers** ranks by the newest quotes when
  it is picked, and again after each refresh. A tick, a row's status change or a trip to the
  background never moves a row.
- Use badge palette tokens for generated identifiers, contrasting initials or
  a simple financial mark. Badge text stays single-line: 8px for labels longer
  than four characters (including **iShares** and **Micron**), 10px for four
  characters, 14px for two/three characters and 25px for a single mark. Microsoft
  and Apple use compact SVG marks. Do not copy the reference product's logo.
- Use explicit `+`/`−` signs as well as teal/red colors. Runtime rows display
  fetched market values only. Loading shows an em dash and **Loading**; ready
  shows price and change; stale retains its last price and change with a muted
  **Stale** caption; unavailable shows an em dash and **Unavailable**;
  unsupported shows an em dash and **Not supported**. Placeholder states use
  muted change text. Stale rows keep the 60px minimum and 4px vertical padding,
  with natural price/change line heights and a 12px status font/line height. Every populated collection
  ends with **Market data · Prices may be delayed**. A 36px **Stocks** divider
  follows the index/ETF block in the default list.
- Bottom navigation is 52px plus device bottom inset, with five equal cells:
  **Watchlist**, Chart, Explore, Community and Menu. Watchlist is selected;
  **Menu** opens the native account screen. Chart, Explore, and Community remain
  disabled at 45% opacity with accessible availability labels.
- Hover/press/selection use `--mobile-selected`; selection uses a pill or filled
  bookmark and stronger label. Focus is a 2px `--mobile-focus` outline on
  keyboard-capable previews. Disabled controls use `--mobile-disabled-opacity`.
  These roles are a scoped exception to desktop lime/purple state grammar.
- Options open a bottom sheet for **Original order**, **Symbol A–Z** and
  **Biggest gainers**, applied within existing sections. The options sheet says
  **Changes last for this session.** Search/filter state stays local.
- Rows open a quote detail sheet without navigation. Details show source,
  fetched timestamp, provider quote timestamp only when supplied, and
  **Prices may be delayed.** Never infer market time from fetched time.
  Include stale, unavailable or unsupported status. If supplied, market session
  reads **Market closed**, **Regular session**, **Pre-market** or **After-hours**.
  Sheets use `--mobile-scrim`, `--mobile-sheet-radius` upper corners, 16px insets,
  a 44px Close target, platform modal semantics and a dismissible backdrop.

The original gallery was reviewed against the supplied video and backported from
native/browser captures for four collections, quote widths, single-line badge
labels, SVG marks, selected bookmark and section-preserving sorting. Dark remains
a future design reference and does not imply a shipping theme toggle.

Real quote integration review: proposed within the existing Watchlist component,
drawn and reviewed before native implementation, then promoted here. Gallery
numeric values and timestamps remain illustrative design samples, labeled in the
states panel; the prototype performs no market-data requests. Playwright checked
320px, 402px and 430px in light and future dark appearances without document
overflow; the Refresh target measures 44px. Mixed and stale screenshots were
visually reviewed. Loading, refresh completion and quote details were checked.


## Native app chart screen

Tapping a watchlist row opens a full-screen chart. It replaces the quote-detail
sheet as the row's tap destination, and it is what the bottom bar's **Chart**
cell has been reserving: on this screen Chart is enabled and selected, and the
quote details that used to live in the sheet are carried by the header.

The chart is drawn natively with `react-native-svg`, not a WebView of the
desktop terminal. The terminal is a dark indicator-rich surface; this is the
light native app, and its chart reads as part of it. The gallery reference is
`gallery/components/native-chart-screen.html` (`?tf=1D|1W|1M|3M|1Y|5Y` selects a
timeframe, `?states=1` shows the state specimens, `?theme=dark` the future dark
reference). Its `drawChart` is the reference geometry; the native renderer
mirrors it exactly.

- **Header, 48px** (`{mobile-layout.topbar-height}`), 6px inset like the
  watchlist: a 44px back target carrying a chevron and the word **Back**, the
  symbol as the title at 18px/600, and a 44px overflow target. The overflow
  target opens the existing **quote details** sheet — the surface a watchlist row
  used to open. Moving the row's tap to the chart would otherwise drop the quote's
  provenance (its source, receipt time, provider timestamp, session and the
  delayed-price notice), and provenance is not decoration. Indicators, drawings
  and chart settings each need their own proposal before anything else lands
  behind that control.
- **Identity is the watchlist row's anatomy, not the sheet's**: the same 36px
  badge, then a two-line stack of the company name at 15px muted and a baseline
  row pairing the 32px tabular price with the 18px change. Those two numbers are
  the **quote**, not the drawn series: they stay the row's live price and day
  change as the collection refreshes, and switching timeframe does not restate
  them. A period return computed from the visible candles would be a different
  number under the same label, and on a partial first bar it would be a wrong one. Price and change
  share one line and wrap only when a long crypto pair needs the room, which
  costs the plot two lines instead of three. Explicit `+`/`−` and the row's
  teal/red, so a green row and a green candle agree.
- **The plot takes every remaining pixel** and runs full-bleed to both side
  edges — it is the content, and the watchlist's 16px inset does not apply to a
  canvas. A 56px right gutter (`{mobile-layout.chart-axis-width}`) holds the
  price axis and a 20px strip (`{mobile-layout.chart-axis-height}`) holds the
  time axis; 8px of top pad keeps the highest wick off the identity block.
- **Five horizontal grid lines on the price ticks, and no vertical grid.** They
  are `{mobile-colors-light.divider}` at 1px, snapped to a half pixel so they
  stay hairlines. Axis labels are 12px muted tabular: prices right of the plot,
  four time labels along the bottom anchored start/middle/end so neither end
  label overhangs the screen.
- **Candles** take 70% of the column pitch with a 1px centred wick, and a body
  at least 1px tall so a doji still paints. The price range is the lowest low to
  the highest high padded 4% at each end; a flat series has no range to divide
  by and takes a symmetric 2% instead.
- **Timeframe row, 52px** (`{mobile-layout.tabs-height}`): six pills — **1D 1W
  1M 3M 1Y 5Y** — on the watchlist collection-tab recipe exactly (14px radius,
  13px horizontal padding, 17px/600, 10px gap, 36px tall). They resolve to
  `5m/96`, `30m/120`, `1d/24`, `1d/66`, `1d/252` and `1w/260` against the same
  history endpoints for both venues.
- **Plot states.** Loading is a centred 15px muted **Loading chart…** with no
  axes and no skeleton candles — a skeleton candle is a price that was never
  quoted. Empty reads **No price history for this timeframe.** Error reads
  **Chart unavailable.** above a **Retry** control on the Refresh recipe. A
  timeframe switch keeps the previous candles on screen at
  `{mobile-layout.disabled-opacity}` rather than blanking the plot, so the
  switch reads as a refinement instead of a reload.
- Hover, selection, focus and disabled follow the native grammar already scoped
  for the watchlist: `{mobile-colors-light.selected}` for hover and selection,
  a 2px `{mobile-colors-light.focus}` inset outline on keyboard-capable
  previews, 45% opacity when disabled.

Only three tokens were added, all sizes — `chart-price-size`, `chart-axis-width`
and `chart-axis-height`. Candles reuse the row direction colors, grid lines and
the axis rule reuse the divider, and the crosshair is the muted ink dashed 4-4.
No new color ships. The hero price gets its own size because the watchlist sheet
borrows `badge-size` (36px) as a font size, which is a coincidence of value
rather than a role, and a header that also carries a company line needs a
smaller one.

The bottom bar's **Chart** cell becomes available once a symbol has been charted
and reopens the last one; before that it stays disabled with the rest. Its glyph
is the gallery's line chart (`M4 4V20H20M7 14L11 8L15 12L20 3`) — the app had been
drawing a different, malformed path there, which the disabled 45% opacity had
hidden for as long as the destination was dead.

Reviewed with Playwright at 402×874 in light and the future dark reference:
no document overflow on either axis, 48/52/52 bar heights intact, 44px back and
overflow targets, five grid lines and nine axis labels, and every plot and
timeframe state captured in the states panel. The implementation was then
measured against those same numbers — plot 402×633, five grid lines, nine axis
labels, no overflow — and run on an iOS 26.4 simulator against live market data.


## Native app symbol page, Chart tab and chart sheets

The 2026-09-15 recording of TradingView's iOS app supplies the layout; the content
is only what the native app already has. A watchlist row opens the **symbol page**;
its expand control and the bottom bar's **Chart** cell open the **Chart tab**; the
Chart tab's toolbar opens three sheets. Trade, news, drawings, indicators, alerts,
compare, replay, layouts, templates, ticks and seconds are not drawn because nothing
behind them exists in the app. The page tabs under the quote, and the Financials,
Profile and Holdings tabs, are § Native app financials and fund Profile. The gallery reference is
`gallery/components/native-symbol-page.html` (`?view=overview|chart|fullscreen|interval|search|more`,
`?range=`, `?style=candles|line|area`, `?scrub=1`, `?states=1`, `?theme=dark`); its
`drawChart` is the reference geometry for both plots.

- **Symbol page.** The 48px top bar keeps the chart screen's 44px **Back** and
  overflow targets; the overflow still opens the quote-details sheet. Below it the
  identity row is the watchlist row's badge beside the full name at 18/600 and a
  15px muted listing line `SYMBOL · Stock|Index|ETF|Crypto` ending in an 8px session
  dot — positive while the market is in its regular session, muted otherwise. The
  quote block stacks the 32/600 tabular price with its 15/600 muted unit (`USD`, or
  the pair's quote asset), the 18/600 quote change with a 15px muted suffix
  (**today** for stocks, **24h** for a Binance pair, since that change is rolling),
  and a 15/500 **range return** computed from the drawn series and labelled for it:
  *past 5 days, past month, past 3 months, year to date, past year, past 5 years,
  all time*. The hero numbers stay the quote; the range line is the only derived
  figure and it says what it measures. Nothing is shown for 1D, where it would
  restate the quote.
- **The plot** keeps the chart screen's geometry but moves the 56px price gutter to
  the **left**, labels at the 16px inset, as the recording does. A dashed 4-4 muted
  rule marks the previous close (quote price minus quote change) when it falls
  inside the drawn range. Dragging a finger across the plot shows a dashed
  crosshair on the nearest candle and a 12px tabular tooltip card — O/H/L/C, the
  bar's change, its date or time — anchored 8px from the top on the side away from
  the finger. A 44px circular style toggle sits over the plot 16px from the right
  and 8px above the time axis, switching candles and area.
- **Range row, 52px:** `1D 5D 1M 3M YTD 1Y 5Y All` as 36px pills at 15/600 on the
  chip radius, muted at rest and `selected`-filled when chosen, then a 44px expand
  target at the far end that opens the Chart tab. Ranges resolve to 5m, 30m, 1d,
  1d, 1d, 1d, 1w and 1M, with bar counts per venue — a stock's day is 78 five-minute
  bars and a pair's is 288 — and **YTD** counts calendar days since 1 January.
- **Chart tab.** No header: the plot takes the whole height above a 52px toolbar,
  right gutter as before, and a legend 8px in from the corner reading
  `SYMBOL · INTERVAL` at 14/600 over the quote at 14/500 in its direction color;
  while scrubbing, the second line becomes the touched bar's O H L C. The last
  close carries an 18px tag in the gutter — direction fill, background ink, 12/600
  tabular — and a 1-3 dotted rule across the plot in the same color. The toolbar
  holds the symbol at 18/600 (opens search), the interval at 18/500 (opens the
  interval sheet), then 44px **tools** and **fullscreen** targets. Fullscreen hides
  the bottom bar and swaps the glyph for the collapse arrows; the toolbar stays.
  The Chart cell in the bottom bar is live from the start and opens the last
  charted symbol, or the first row of the active collection.
- **Moving the chart.** The Chart tab loads 500 bars and opens on the newest 150. One
  finger drags the window through them — right for older bars, left past the last bar
  into empty space with five bars kept, as the recording shows — and two fingers pinch
  it around their focal column, from ten bars up to everything loaded. A finger held
  350ms without moving becomes the crosshair instead, so the long press reads a bar
  and the drag moves the chart, never both. Panned away from the end, the last-price
  tag stays on the axis (clamped to its ends) and its dotted rule appears only while
  the price is inside the drawn range. Once more than 400 days are on screen the time
  axis reads **Apr 2024** instead of **18 Apr**; intraday windows read a clock as
  before. The symbol page keeps drag-to-scrub; its range row is how that plot moves.
- **Line and area** draw the close polyline at 1.5px in the drawn range's direction
  color — teal when the last close is above the first open, red below — and area
  fills under it with that color at 12% opacity. An opacity of an existing token,
  not a new color.
- **Sheets** share the watchlist sheet's shell: 24px upper corners, a 36×4 handle,
  a 52px header with the 20/600 title and a 44px close. Chips are 44px tall on the
  chip radius at 15/600 with an 8px gap, `selected`-filled at rest, `divider` on
  hover and `icon`-filled with background ink when chosen — the account menu's
  primary recipe, which is also what the recording does. Group captions are 12/600
  uppercase muted. Tiles are the same chip in a three-column grid, 84px tall, with
  a 24px glyph over a 12/500 label.
  - **Interval sheet:** *Date range* chips in a horizontal row (the eight ranges),
    then *Interval* in three groups — Minutes `1m 5m 15m 30m`, Hours `1H 4H 8H 12H`,
    Days `1D 1W 1M`. That is exactly the set both history endpoints accept; ticks,
    seconds, ranges, custom intervals and favourites have nothing to back them.
  - **Search sheet:** full height, a 44px field at 10px radius on the `selected`
    fill with a Close text action, an `All / Stocks / Crypto` tab row on the
    watchlist tab recipe, and result rows on the watchlist row anatomy — badge,
    18/500 symbol over the 15px muted name, right-aligned exchange over a 12px
    muted kind. Idle, searching, empty and unavailable states are 15px muted
    copy centred in the list. Stocks and indices come from `/api/symbols/search`,
    pairs from the Binance catalog filtered on the device. A result charts the
    symbol; adding it to a watchlist is not offered because the native app has
    no membership editing yet.
  - **Chart tools sheet** (the recording's *Analysis hub*, holding what exists):
    a *Chart type* tile group — Candles, Line, Area — and a *Symbol* group with
    Symbol details, Change symbol and Interval.
- Hover, selection, focus and disabled follow the native grammar: `selected` for
  hover on the plain pills and toolbar, `divider` on the filled chips, a 2px
  `focus` inset outline on keyboard-capable previews, 45% opacity when disabled.

One token was added: `chip-radius: 12px`, the corner of every sheet chip, tile,
range pill and toolbar target. Reviewed with Playwright at 402×874 against the
recording's frames, light and dark: no document overflow in any view, 48/52/52 bar
heights, 44px targets, five grid lines and nine axis labels on the symbol page, one
last-price tag on the Chart tab.

## Native app financials and fund Profile

TradingView's phone web pages supply the layout: captured logged out on 2026-10-25 at
402 × 874 with an iPhone user agent (`design/qa/2026-10-25-native-financials/`). They
replace the iOS recording as the reference (decision 12 of Phase 7, revised 2026-10-25).
The content is the web Financials view's (§ Financials view): the same `/api/financials`
document, the same view models from `features/financials/lib`, the same copy. The gallery
reference is `gallery/components/native-financials.html`: `?view=` one of `financials`,
`financials-aapl`, `statements`, `statements-quarterly`, `statements-balance`,
`statements-cashflow`, `statistics`, `statistics-quarterly`, `dividends`, `dividends-aapl`,
`earnings`, `segments`, `profile`, `profile-vxx`, `holdings`, `holdings-vxx` and the six
`state-*` views; `?states=1` for every control's states; `?full=1` for full-height review.

- **Page tabs.** Under the quote block a stock gets **Overview | Financials** and a fund
  (ETF, ETN) **Overview | Profile | Holdings**; crypto and indices get no row. Labels are
  16/600 in 44px rows (12 above the label, 8 below), 24 apart. A 4px `--fin-rule` track
  (radius 2) runs across the inset and the open tab's 4px `--fin-ink` bar spans its label.
  Overview is the symbol page as before (plot, range row), the plot 16 under the track.
  Financials, Profile and Holdings replace the plot and range row with one vertical
  scroller whose first rows are the identity, quote and tab row, so those scroll away as
  on TradingView. `/api/financials` is fetched the first time one of these tabs opens and
  kept for the symbol after that.
- **Financials header.** "Fundamentals and stats" at 24/600/32, 32 above and 24 below,
  then six pills: Overview, Statements, Statistics, Dividends, Earnings, Segments. Pills
  are 34px, radius 17, padding 0 15, 16/400, 8 apart, and scroll sideways under the
  screen's edges. At rest `--fin-fill`, pressed `--fin-fill-hover`, chosen
  `--fin-pill-active-bg` with `--fin-pill-active-ink`. A chosen pill outside the view
  scrolls to the centre between the inset and the right edge.
- **Sections.** Title 20/600/24, with a 20px chevron when it opens a tab; description
  14/400/18, 8 under it; a 13px muted meta on the title's line ("Price as of Oct 8,
  2026"); 16 to the content. 32 under the pills, 48 between sections.
- **Cards.** Title 16/600/24 with its help glyph on the last word (a title that wraps ends
  in the glyph); the meta and the control on the title's first line; 8 to the content, 32
  between cards. TradingView spaces two report pills differently, and so do we: Earnings
  puts 24 under the last key fact, 16 from the segment to the chart, 16 from the legend to
  the table and 40 between its cards; Segments puts 5 from a card's title to its chart and
  32 from the legend to the table.
- **Controls.** The card toggle, Annual | Quarterly: 28px buttons, radius 6, padding 0 8,
  14/18, 4 apart; chosen `--fin-fill` at 600, pressed `--fin-fill-hover`. The table
  segment: a 185 × 34 `--fin-fill` track, radius 8, padding 3, holding 88 × 28 buttons at
  14/500 in `--fin-ink-soft`; the chosen one is the raised `--fin-segment-thumb` with
  `--fin-segment-shadow`. A chart pager is a 28px `--fin-rule-strong` ring in a 44 × 44
  target. Every pill, toggle button and segment button gets a 44px-tall touch area centred
  on it: `hitSlop` 5 above and below on a pill, 8 on a 28px button.
- **Key facts.** One column on a 62px pitch: label 14/600/18 (a chevron when it opens a
  tab), value 18/400/28 tabular, unit 11/400 uppercase. A fund's pairs are TradingView's
  ETF ones: label 16/400 over value 16/600 on a 70 pitch. An external value (Website)
  carries a muted 18px glyph. About clamps to three lines with Show more in `--fin-link`.
- **Period tables** (Statements, Statistics, Dividends, Earnings, Segments). A frozen 200px
  label column: 16 inset, 14/400/18, ellipsis. Values right-aligned, 14/400/18 tabular, 80
  wide on a 96 stride, the last column 112 so its values end 16 inside the screen. A 48px
  head: the period over its end date at 12, muted. Rows 40, or 56 with a 13px YoY line in
  `--fin-up` / `--fin-down`. A charted row takes `--fin-row-highlight` and a 4px accent in
  its series colour. A table opens on its newest columns, runs to the screen's edges and
  shows the `--fin-seam` shadow once scrolled. Statistics groups have 16/700 titles, 48
  above every group after the first. Payout history scrolls as one with no frozen column,
  40px rows.
- **Charts** use the web's phone geometry from the shared libs: the plot takes the content
  width, the pagers and legend share one row under the x labels, the forecast hatch and
  chip are the web's. Two rules apply to every native chart:
  - A period label (`Q4 '24`, `Mar '25`) on a column under 50px wraps at its space into
    two 17px lines, period over year, and the chart grows by one line (179 instead of 162
    on a large chart), as TradingView's phone pages. Annual labels stay on one line.
  - On a fund's AUM and Fund Flows charts, a price-axis label that the 16px last-value
    badge would cover is not drawn. TradingView draws every label and paints its 17px badge
    over it, as the web does (re-measured 2026-10-26); G5d takes that.
- **Selection and tooltips.** A tap selects what is under the finger, where the web hovers: a
  chart column (the `--fin-hover-band` band over the whole plot), a donut arc, a sunburst
  member, or a point of AUM or Fund Flows (the crosshair). The tooltip is the web's
  (`financials-tooltip`: `--fin-tooltip-bg`, `--fin-tooltip-ink`, radius 4, padding 6 8,
  13/18 rows, a 12 × 4 notch) in the web's grammar for that chart. It is centred on the column
  with its notch 4 above the top rule, clamped inside the chart box, the notch held on the column
  6 inside the box's edge; it may cover whatever sits above the chart (the card head, a toggle, a
  key fact): it is transient, and taps pass through it. It never rises above the page scroller's
  top edge, as the web keeps it inside `.fin-scroll`: pushed down over the chart, it drops its
  notch. A second tap on the same mark, a tap
  on another chart, a pill or tab change, or the page starting to scroll dismisses it, and there
  is one selection at a time; a tap that hits nothing dismisses it too. Taps only, never a drag,
  so the page keeps its vertical scroll. The chart's accessible name carries every figure, so a
  screen reader needs no tooltip. Chart text that the chart's fixed geometry places (axis, x
  labels, tooltips, the FORECAST chip, badges, a donut's centre) keeps its size under iOS Dynamic
  Type, as the web's SVG text does; legends wrap and scale. Drawn on the
  `?states=1` sheet (a selected 2025 column on Statements).
- **Fund identifiers and section loading.** "+2 more" opens CUSIP and FIGI under ISIN, each its
  own row 20 under the one before with a copy button (the web opens a popover). A copied value's
  glyph is a check in `--fin-up` for 1.5 s. A fund section whose document loads keeps its title
  over the 28px spinner. Both drawn on the `?states=1` sheet.
- **Fund Profile and Holdings** are the web fund builders' sections under TradingView's
  ETF titles (24/600/32, a 16/24 description, 24 to the content): Key stats, Fund info,
  Classification, Returns (a frozen 200 column and six of 144), What's in the fund (the
  200px sunburst over its list), Dividends, Assets under management (AUM) and Fund Flows.
  Holdings is "Fund composition" with its as-of date, then the holdings table. An ETN
  shows the web's settled "No holdings" fact.
- **States.** No skeleton figures: the native rule for prices extends to reported
  figures. Loading, preparing and still preparing are a 28px spinner over 16px muted copy,
  still preparing with Retry. Failed is "Financials unavailable" with a primary Retry;
  signed out is "Sign in to see financial data." with Sign in; a symbol without
  financials is "No financials for this symbol". A section with nothing says so in one
  line of the web's copy. A settled empty fact (No dividends, No holdings) leads with the
  web's drawing. Actions are 44px on the chip radius at 15/600; the primary one is
  `icon`-filled with background ink.
- **Palette.** The content uses the light `--fin-*` and `--viz-*` values as a scoped data
  palette, as the web chart canvas does. TradingView's phone financials draw exactly these
  (`#089981`, `#f23645`, the series cycle), which differ from the native quote colours
  (`positive` `#008577`, `negative` `#c62435`): a green YoY and a green candle are
  different surfaces. The chrome (top bar, bottom bar, focus, disabled) stays on
  `mobile-colors-light`. `app/mobile` mirrors the values in
  `features/financials/lib/financials-colors.ts`, pinned to `tokens.css` by
  `tests/financials-colors.test.mts`. No new tokens.
- Hover, selection, focus and disabled follow the native grammar: pressed takes the hover
  fill, focus is a 2px `focus` inset outline on keyboard-capable previews (inside a
  pager's ring), disabled is 45% opacity.

Deviations from TradingView's pages: six pills (their seventh, Estimates, has no data
here); no round search button before the pills, no floating quote card and no sticky
symbol header; the native 16px inset (theirs 20); no lock boxes, since every period is a
value; no page intro paragraph, which the web has no copy for; "Price as of" on the Key
facts title, as on the web; Capital structure keeps the web's chart beside its rows; the
Earnings card reads "EPS (adjusted)" with the web's FORECAST chip; the chart pagers sit in
a row under the plot (TradingView's sit beside it at 402).

Reviewed with Playwright at 402 × 874 against the captures: 22 views and the state sheet,
no console errors, no document overflow, every pill, toggle and segment button a 44px
touch area. Selenium (the page in a 402 × 874 frame, since headless Chrome's narrowest
window is 500) renders the same pixels as Playwright.

## Native account menu

`gallery/components/native-account-menu.html` is the reviewed native counterpart to
the supplied account-menu recording. Query `view=login|signup|recovery|confirmation|account|loading|error`
shows each static view; `states=1` exposes action states. Light is the shipping
appearance; dark remains a design reference. This surface uses the native chart-bar
brand, white background, platform text, neutral provider choices, and blue Sign up link.
The operating system supplies status bars and safe areas; never draw them in content.

Menu is available to guests and signed-in users. Its initial guest view offers
**Continue with Google**, **Continue with GitHub**, then the muted "or sign in with"
divider and **Email**. Provider rows have a 16px gap; the divider has 24px vertical
margins and 12px gaps beside its hairlines. Provider marks are 22px and reuse the
website's existing SVG artwork. Google's four official asset colors are a scoped
brand exception; GitHub uses `mobile-icon` for contrast in either theme.

Provider actions call the shared authentication controller. They never infer success
from opening a browser. While pending, the active provider shows progress and all
choices, Back, and Sign up are disabled. Cancellation, failures, and unsupported
runtime guidance use the existing feedback area, without technical copy in the
welcome view. Email login, optional-name signup, and recovery remain in the same
full-screen surface. Signup and recovery success show email instructions; returning
to login retains email and clears passwords. Signed-in content shows identity,
Help center, and Log out.

The parent owns modal presentation and Android Back. The screen respects safe-area
insets, avoids the native keyboard, and scrolls form content while preserving access
to Back and the footer. Busy requests disable Back and submissions and show progress.
Initialization has an explicit loading state and retry action on failure. Feedback
reflects the shared controller's real session and network results. No alternate
account storage or authentication protocol belongs to this component.


## Admin health and logs

`gallery/components/admin-health.html` is the reference for `/admin/health` and
`/admin/health/<service>`. This surface uses the separate, single-theme admin
palette. The gallery theme control must not change that palette. Recipes live
under `.pc-health-*` in `gallery/preview.css` and are mirrored in the health
feature stylesheet.

The overview shows service cards with a name, a written health state, probe
summary, response duration and log availability. Each card opens that service's
page. Cards use the database studio's 10px corners and 16px inset, with 12px gaps.
Healthy uses admin green, degraded admin yellow, unavailable admin red, and
unconfigured the muted ink. Color always accompanies a written label.

The logger has Service, Level, Time range and Search logs controls. Filters have
visible labels and a 36px minimum height. On narrow screens the four-column
filter row becomes two columns, then one below 420px. The log table keeps its
720px minimum width inside its own horizontal scroller, never on the document.
The table contains UTC time, level, service and an expandable message with
monospace structured context. Rows are newest first; history is bounded and its
limit, truncation and source availability are visible. Export downloads the
currently visible rows as JSON.

Live mode refreshes every ten seconds and pauses polling while the tab is
hidden. Pause retains the displayed result; Refresh explicitly requests another
snapshot. Refresh failure keeps the previous result and reports that it is stale.
A missing source cannot be represented as an empty healthy log. Initial loading,
no matching entries, unavailable sources and expired sessions have written
states. Pause is selected with the admin blue selection fill; controls and
cards have a 2px admin blue focus outline and disabled controls use 45% opacity.

Reviewed in Playwright at 1440px and 390px, under both gallery theme selections:
no document overflow or runtime exceptions; dark and light preserve admin token
values. The reference includes rest, hover, selected, focus, disabled, loading,
empty, source unavailable and refresh failure states.

Operational checks and incident history use the existing logger panel and table recipes.
Checks show name, service, written result, detail, UTC observation time and optional probe
latency. History shows first failure, pending/open/resolved state, service, check detail and
last observation. A pending episode opens after three failed observations and resolves after
two healthy observations. Missing data has an explicit unavailable state. Tables scroll
inside their regions at 390px. Partial and stale sources show their failure details; archive
bounds and last collection time are visible. Selected-service counts, checks and incidents
are scoped to that service. Gallery reviewed at 1440px and 390px with both theme selections
on 2026-10-05; no new tokens or recipes. A written notification status below history identifies unavailable alert delivery.

## Admin health API tokens

`gallery/components/admin-health-tokens.html` is the reference for
`/admin/health/tokens`. It extends the single-theme admin health controls, panels,
status pills and scrolling table without new tokens. The health heading links to
this page with the existing control recipe.

The generation form has a flexible name field, a 160px expiry selector and a
Generate token action, with 12px gaps and a 16px inset. Below 760px it becomes one
column. Labels use admin muted ink and the label-dense typography. Generated
credentials appear once in a separate panel, with a copy action and explicit
dismissal. Further creation is disabled until that credential is dismissed.

Code blocks use admin panel-muted, admin mono ink, a 1px admin border, 6px
corners, 12px inset, label-dense monospace type and a 1.6 line height. They wrap
long URLs and tokens within the panel. The connection panel shows the HTTP bearer
example and MCP endpoint; the secret is confined to the one-time panel.

The lifecycle table shows token name and prefix, written Active/Expired/Revoked
status, UTC creation/expiry/last-used times, and a revoke action. Name cells are
180–280px and wrap; dates stay on one line inside the table's own scroller. Revoke
confirmation uses the existing warning state with 12px between copy and actions.
Loading, empty, failure, expired session, copying and mutation states retain
explicit text. Rest, hover, focus and disabled controls reuse the health recipe.

The gallery was inspected at 1440px and 390px under dark and light theme settings:
no document overflow or runtime exceptions; both themes preserve admin tokens.
