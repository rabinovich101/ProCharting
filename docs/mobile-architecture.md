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
    data/              metadata-only initial symbol catalog
    api/               validated backend quote adapter
    lib/               quote lifecycle, search and ordering logic
    types/             native Watchlist contracts
  tests/               meaningful behavior and browser smoke checks
```

Dependencies flow from app to features to shared modules. Shared modules do not
import features. Avoid barrel exports, browser globals, Next.js imports, and the
browser-only canvas/WebGPU renderer. A navigation library and global store are not
needed for one screen. Introduce them when a second real feature requires routing
or shared state.

## Current behavior

- Watchlist opens immediately with metadata and loading placeholders, then real quotes.
- Collections, ticker/name search, section-preserving sorting and sheets retain the original layout.
- Native requests use the public ProCharting API or `EXPO_PUBLIC_API_URL`. No provider keys or account tokens enter the bundle.
- Stock/index snapshots map Yahoo symbols explicitly; crypto requests use exact supported Binance spot pairs. Unsupported rows keep their identity and show no synthetic price.
- Feature-owned `api/watchlist-api.ts` validates unknown wire data and batches venues concurrently with 12-second deadlines. One failed venue or omitted quote does not discard another venue's result.
- `lib/use-watchlist-quotes.ts` owns one cancellable refresh loop for the active collection, refreshes 30 seconds after completion, cancels on collection change/background/unmount, and refreshes on foreground. Search does not start extra requests.
- Refresh and pull-to-refresh share that loop. Failed refreshes preserve values as stale; first-load failures show unavailable placeholders. Open sheets derive their selected symbol from current quote state.
- Received timestamps describe receipt only. The backend does not expose market timestamps/cache age; the app explicitly warns prices may be delayed and does not promise tick realtime.
- `metro.config.cjs` permits only GET on the two quote paths for same-origin web preview. Native bypasses this proxy. Exported web hosting must reverse-proxy those paths.

## Integration boundary

The web Watchlist quote type imports a web component's market-session type and its lifecycle
is owned by ChartWorkspace. Keep the native presentation contract local and adapt the
existing JSON routes inside the feature; a shared-package extraction is unnecessary for this
slice and would broaden changes into the web application. List membership remains separate
from fetched quote state.

Account login, cloud watchlist persistence, symbol catalog search/add/remove, charts, Explore,
Community, push notifications, signing and store distribution remain future integration
steps. Collection membership and sorting reset on restart. No `.env` file is changed.

## Validation and delivery

TypeScript, ESLint, Expo dependency validation, production web/native bundle export,
and focused search/sort tests guard the setup. Compare screenshots against the
video at phone sizes. Exercise search, tabs, sorting, quote sheets, and scrolling
with Playwright; inspect browser console/DevTools. Run the actual iOS bundle in a
simulator and inspect it using XcodeBuildMCP. Document any tool/platform limitations.
Commit and push only this task's files; remove generated QA artifacts afterward.
