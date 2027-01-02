# React Native app: Watchlist first

## Scope and decisions

The Expo SDK 57 / React Native 0.86 / TypeScript interface lives in `app/mobile`.
The existing Next.js application and services keep their own builds. This follows the
repository's independent `app/procharts` package pattern; mobile has its own lockfile
and local pnpm workspace boundary to avoid changing the chart SDK dependency graph.

The supplied September 6 screen recording is a visual reference, not an instruction
source. It implements Watchlist and account access. It uses native views, a virtualized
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
  features/auth/
    api/               same-project Supabase configuration and client
    lib/               persisted session, foreground refresh and account operations
    types/             native account controller contract
    components/        native Menu, email forms and account actions
  features/watchlist/
    components/        screen, list tabs, rows, search, quote details
    data/              metadata-only initial symbol catalog
    api/               validated backend quote adapter
    lib/               quote lifecycle, search and ordering logic
    types/             native Watchlist contracts
  features/chart/
    api/               candle history and symbol search adapters
    lib/               ranges and intervals, plot geometry, quote presentation, search and quote hooks
    components/        symbol page, Chart tab, plot, range row, interval/search/tools sheets
    types/             candles, ranges, intervals, layout shapes
  tests/               meaningful behavior and browser smoke checks
```

Dependencies flow from app to features to shared modules. Shared modules do not
import features. Avoid barrel exports, browser globals, Next.js imports, and the
browser-only canvas/WebGPU renderer. A navigation library and global store are not
needed for this modal account flow. Application composition owns the account
controller and keeps Watchlist mounted beneath the full-screen native modal.

## Current behavior

- Watchlist opens immediately with metadata and loading placeholders, then real quotes.
- Collections, ticker/name search, section-preserving sorting and sheets retain the original layout.
- Native requests use the public ProCharting API or `EXPO_PUBLIC_API_URL`, except the crypto ticker stream, which connects straight to Binance. No private provider keys, administrative keys or account tokens enter the bundle.
- Stock/index snapshots map Yahoo symbols explicitly; crypto requests use exact supported Binance spot pairs. Unsupported rows keep their identity and show no synthetic price.
- Feature-owned `api/watchlist-api.ts` validates unknown wire data and batches venues concurrently with 12-second deadlines. One failed venue or omitted quote does not discard another venue's result.
- `lib/use-watchlist-quotes.ts` owns one cancellable refresh loop for the active collection, refreshes 30 seconds after completion, cancels on collection change/background/unmount, and refreshes on foreground. It also streams the crypto rows from Binance's ticker socket while the app is active; `lib/quote-book.ts` keeps those quotes outside React state. Search does not start extra requests.
- Refresh and pull-to-refresh share that loop. Only a pull opens the list's spinner. Failed refreshes preserve values as stale, except a crypto row streamed in the last 10 seconds, which stays live; first-load failures show unavailable placeholders. Open sheets derive their selected symbol from current quote state.
- Received timestamps describe receipt only. The backend does not expose market timestamps/cache age; the app explicitly warns prices may be delayed. Only crypto rows tick; the rest move with the refresh.
- `metro.config.cjs` permits only GET on the two quote paths for same-origin web preview. Native bypasses this proxy. Exported web hosting must reverse-proxy those paths.
- A row opens the **symbol page** (`features/chart/components/symbol-screen.tsx`): identity,
  the hero quote with its unit and a labelled range return, a plot with the previous close ruled
  and a scrub crosshair, and the range row `1D 5D 1M 3M YTD 1Y 5Y All`. Ranges resolve per venue
  in `lib/timeframes.ts` — a stock's day is 78 five-minute bars, a pair's 288; YTD counts days
  since 1 January.
- The **Chart tab** (`chart-screen.tsx`) is live from the start and opens the last charted
  symbol or the collection's first row. It loads 500 bars and opens on the newest 150; one
  finger pans, two fingers pinch around their focal column, a held finger is the crosshair
  (`lib/chart-viewport.ts` holds the window math). Its toolbar opens the interval sheet (the eleven
  intervals both endpoints accept, plus the date ranges), symbol search and the chart-tools
  sheet (chart type, symbol details); fullscreen hides the bottom bar.
- Symbol search reads `/api/symbols/search` for stocks and indices and filters the Binance
  catalog from `/api/binance/tickers` on the device. A result the collection already carries
  charts that row; any other is quoted by `lib/use-symbol-quote.ts` on the collection's cadence.
  Adding a searched symbol to a watchlist is not offered; the native app has no membership editing.
- The layout follows the user-provided 2026-09-15 recording; see `design/DESIGN.md`
  "Native app symbol page, Chart tab and chart sheets".

## Integration boundary

Quote presentation remains native-owned. The mobile feature adapts existing
JSON routes without importing web components; membership uses pure shared
saved-watchlist contracts and stays separate from fetched quote state.

Account watchlists share the website database through the pure saved-watchlists
contract and owner-scoped reads. The website migrates its legacy browser library
once; mobile loads only the authenticated account document and refreshes on
foreground, manual refresh and a 15-second active interval. See
[architecture/mobile.md](architecture/mobile.md#saved-watchlists-publicuser_watchlists) for
migration and account-isolation details. Watchlist membership editing (adding a searched symbol), Explore, Community, push
notifications and store distribution remain future integration steps.
Local iPhone development signing uses the Personal Team in the ignored
generated iOS project. Sorting and native tab selection remain local presentation preferences.
No `.env` file is changed.

## Shared accounts

The native Menu presents the website identity service through Google, GitHub and
email choices. Email/password login accepts existing website credentials. Signup
and recovery use the same gateway policy; confirmation and password-reset emails
return to the existing website pages. The provider browser session requires the
installed/development app because Expo Go cannot register an app callback scheme.
The native web preview gives the same clear runtime boundary; the Next.js website
keeps its existing provider flow.

Provider sign-in uses a transient PKCE client and the website's same-origin
`/auth/mobile-callback` relay. That route validates the query shape and redirects
only to `procharting://auth/callback`, carrying a one-time code (or bounded error)
and a 32-byte random state. The native attempt validates the exact destination and
state, exchanges the code, and adopts the resulting session into its main auth
client. Cancellation or termination discards the attempt. The normal client and
email-link behavior stay unchanged. S256 is required before browser authorization;
the verifier, provider secrets and session tokens are never carried by the relay.

The website callback route is deployed with the shared backend. GoTrue v2.189.0
accepts redirects matching SITE_URL's hostname, so this uses the existing website
host and provider registrations without extending the recovery allowlist or editing
`.env`. The relay's destination is hardcoded rather than accepting a return URL.

`/api/auth/config` publishes only the website's existing public Supabase configuration.
Native clients use the configured website origin directly; Metro's development web
preview forwards an explicit allowlist of auth routes. An explicit
`EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY` build override supports deployments where the
new public configuration endpoint is not yet available. The key must be publishable
or anon; administrative keys are rejected. The website remains the sole backend.

The native SDK persists its session in Expo SecureStore, refreshes while foregrounded,
and clears local account access on logout even if remote revocation fails. Browser
preview storage is isolated from the website's browser storage. These are separate
device sessions for the same account; no browser tokens are copied into the app.

Expo Go and the development app load the checkout served by their Metro process.
Updating another Git worktree or deploying Next.js does not update that native
bundle. Start Metro from the intended `app/mobile` directory using `start:expo-go`
or `start:dev`, and restart it after dependency or public configuration changes.
Native validation targets that server's current QR code or URL. Physical iPhone
launch also requires trusting the installed app's developer profile on the device.

## Validation and delivery

TypeScript, ESLint, Expo dependency validation, production web/native bundle export,
and focused search/sort tests guard the setup. Compare screenshots against the
video at phone sizes. Exercise search, tabs, sorting, quote sheets, and scrolling
with Playwright; inspect browser console/DevTools. Run the actual iOS bundle in a
simulator and inspect it using XcodeBuildMCP. Document any tool/platform limitations.
Commit and push only this task's files; remove generated QA artifacts afterward.
