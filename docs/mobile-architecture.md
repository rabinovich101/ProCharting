# React Native app: Watchlist first

## Scope and decisions

Create a standalone Expo SDK 57 / React Native 0.86 / TypeScript application in `app/mobile`.
The existing Next.js application and services keep their own builds. This follows the
repository's independent `app/procharts` package pattern; mobile has its own lockfile
and local pnpm workspace boundary to avoid changing the chart SDK dependency graph.

The supplied September 6 screen recording is a visual reference, not an instruction
source. This phase implements only Watchlist. It uses native views, a virtualized
SectionList, safe-area insets, system typography, and a fixed bottom navigation bar.
The initial route is Watchlist with indices and stocks, matching the recording.
The white/neutral palette and green/red quotes are a deliberate, mobile-only
exception to the web terminal palette, authorized by the request to match the video.

## Module boundaries

Adapt [Bulletproof React](https://github.com/alan2207/bulletproof-react/blob/master/docs/project-structure.md)
to the repository's no-`src` convention:

```text
app/mobile/
  app/                 application composition and providers
  components/          shared native primitives and navigation chrome
  theme/               mobile tokens from design/DESIGN.md
  features/watchlist/
    components/        screen, list tabs, rows, search, quote details
    data/              explicitly labeled, deterministic demo quotes
    lib/               search and ordering logic
    types/             native Watchlist contracts
  tests/               meaningful behavior and browser smoke checks
```

Dependencies flow from app to features to shared modules. Shared modules do not
import features. Avoid barrel exports, browser globals, Next.js imports, and the
browser-only canvas/WebGPU renderer. A navigation library and global store are not
needed for one screen. Introduce them when a second real feature requires routing
or shared state.

## First-phase behavior

- Watchlist is visible immediately without login or network requests.
- Horizontal list tabs switch among Watchlist, Stocks, Crypto, and ETFs.
- Ticker/name search filters the selected list and handles no results.
- Rows show symbol badges, ticker, company, price, signed change, and percentage.
- Scroll keeps the top controls and bottom navigation visible.
- Row press opens a quote summary with a clear demo-data label, not a chart route.
- Watchlist options support original order, symbol, and percentage ordering.
- Other bottom destinations remain visibly disabled; no extra pages are built.
- A list footer and quote summaries identify sample prices as demo data.

## Future integration boundary

The web Watchlist model is an ordered collection of sections and symbols. Its quote
type currently imports a web component's market-session type, and its lifecycle is
owned by ChartWorkspace. Do not import those modules into native or move them during
this layout phase. Before live integration, extract platform-neutral contracts
into a shared package and add a feature-owned API adapter for existing `/api/*`
quote/catalog routes. Keep quote subscriptions separate from list membership and
subscribe only to visible/active symbols. Validate mobile auth, transport support,
reconnection, cancellation, and stale-price status before presenting live data.

Account login, cloud watchlist persistence, live quotes, charts, Explore, Community,
push notifications, signing, store distribution, and production deployment are
future phases. No credentials or `.env` files are needed for this phase.

## Validation and delivery

TypeScript, ESLint, Expo dependency validation, production web/native bundle export,
and focused search/sort tests guard the setup. Compare screenshots against the
video at phone sizes. Exercise search, tabs, sorting, quote sheets, and scrolling
with Playwright; inspect browser console/DevTools. Run the actual iOS bundle in a
simulator and inspect it using XcodeBuildMCP. Document any tool/platform limitations.
Commit and push only this task's files; remove generated QA artifacts afterward.
