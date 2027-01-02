# ProCharting mobile

React Native interface built with Expo SDK 57. Watchlist opens first; Menu provides
account access using the same website authentication and account database.
The native layout follows the supplied screen recording.
Quotes come from the existing ProCharting backend: Yahoo Finance stock/index snapshots and Binance spot prices. Quotes refresh every 30 seconds while the active collection is foregrounded; prices may be delayed. Crypto rows also stream from Binance's public ticker socket.

## Run

Watchlist, the symbol page, the Chart tab and Menu are active; Explore and Community
are labeled as future features and disabled. A watchlist row opens the symbol page
(quote, range row, candle or area plot with a scrub crosshair); its expand control and
the Chart tab open the full chart: one finger pans it through 500 loaded bars, two
fingers pinch it, a held finger reads a bar, and its toolbar changes the symbol (search
across the website's directory and the Binance catalog), the interval, the chart type
and fullscreen. Search, list selection, sorting, and quote details work locally;
preferences reset when the app restarts.

Use Node 22.13 or newer and pnpm 10:

```sh
cd app/mobile
pnpm install --frozen-lockfile
pnpm start:expo-go
```

Press `i` for an installed iOS simulator or `a` for an Android emulator. On a
physical phone, open the current Expo Go app (SDK 57) and scan the Metro QR code;
keep the computer and phone on the same network. The SDK major version in the
project must match the version supported by Expo Go.

After updating this checkout from SDK 55, stop the old Metro server and run:

```sh
pnpm install --frozen-lockfile
pnpm start:expo-go --clear
```

Scan the newly printed QR code instead of reopening the old recent-project entry.
There is no Expo account or `.env` requirement for local Expo Go development.

The native app shows the files served by its Metro process, not the deployed website.
If you use several Git worktrees, start Metro from the intended checkout's `app/mobile`
directory. After pulling native changes there, install changed dependencies and
restart that server, then open its current QR code or URL in the matching app.
If Expo Go retains an old hot-update error after the restart, fully close and reopen
Expo Go and open the current Metro URL.

```sh
pnpm ios
pnpm android
pnpm web
```

`ios`/`android` generate and build the ProCharting development app with its registered
`procharting` callback scheme. Generated platform directories are ignored; app
configuration stays in `app.json`.

For a physical iPhone, sign into Xcode with your Apple Account, connect and unlock
the phone, trust the computer, and enable Developer Mode. Use automatically managed
signing with your Personal Team in the generated `ios/TradingVoo.xcworkspace`, then
run `pnpm ios --device --no-bundler`. A free Personal Team supports local testing;
its provisioning profile expires after seven days, requiring a rebuild and reinstall. If iOS blocks
the installed app as untrusted, open **Settings → General → VPN & Device Management**,
select your developer account, and follow the **Trust** or **Allow & Restart** prompt.

After installing the development app, start Metro from this checkout on an available
LAN port (8098 is an example):

```sh
pnpm start:dev --host lan --port 8098
```

Keep the phone and computer on the same network and open the printed development
client QR code/URL in ProCharting. Use `start:expo-go` for Expo Go and `start:dev` for
the installed ProCharting app. Store distribution is a later phase.

## Structure

- `app/`: application composition and native providers.
- `features/watchlist/`: screen, metadata-only symbol catalog, validated quote adapter, foreground refresh lifecycle, crypto ticker stream, search and sorting.
- `features/chart/`: symbol page and Chart tab, range/interval resolution, pure plot geometry, candle history and symbol search adapters, the interval, search and chart-tools sheets.
- `features/auth/`: native account screens, shared-gateway configuration, secure session lifecycle, login, signup and recovery.
- `components/`: shared native icons, sheets, and bottom navigation.
- `theme/`: tokens mirroring the mobile specification in `design/DESIGN.md`.

See [the architecture plan](../../docs/mobile-architecture.md) for the API and
shared-contract integration boundary. The package is intentionally independent
of the root chart SDK workspace and the web app's React dependency versions.

## Checks

```sh
pnpm typecheck
pnpm lint
pnpm test
pnpm exec expo install --check
pnpm export
pnpm exec playwright test
```

Playwright exercises the same React Native components through React Native Web.
Install its browser with `pnpm exec playwright install chromium` if needed.
Native iOS simulator validation additionally uses XcodeBuildMCP screenshots and
accessibility interactions. Android bundling is checked; Android device behavior
needs separate emulator/device validation before release.

Set `EXPO_E2E_PORT` to an unused port when testing a second checkout so Playwright
does not accidentally reuse another worktree's running Metro server.

CI runs `typecheck`, `lint`, `test` and the Playwright specs in the `Mobile app`
job of `.github/workflows/ci.yml`, on any change under `app/mobile/` or under the
`app/procharts` auth-lib and types directories this app imports from. `expo
install --check` and `pnpm export` are not in CI yet; run them locally before a
release. When the Playwright specs fail in CI, the job uploads `test-results/`
(traces, `error-context.md` and a JSON report) as a 7-day artifact:
`gh run download <run-id> -n mobile-e2e-test-results-attempt-<n>`.

## Accounts

Menu supports the website's Google, GitHub and email accounts. Google/GitHub require
the installed ProCharting app or a development build: Expo Go cannot register the
app callback scheme. The browser preview also directs provider sign-in to the
website; its email flows remain testable locally. See [Expo's OAuth guidance](https://docs.expo.dev/guides/authentication/).

Native provider authorization uses the existing website Supabase gateway, then
returns through `/auth/mobile-callback` to `procharting://auth/callback`. The website
route must be deployed for social sign-in to complete. It relays only a one-time
PKCE code and a per-attempt state value to the fixed app destination. The app
validates the callback and exchanges the code before persisting a session. Provider
secrets and provider configuration stay on the existing backend; no new auth project
or `.env` changes are needed.

Email signup and password recovery retain the website's existing secure confirmation
and reset pages. After confirmation, log into the native app with the same credentials.

The default gateway is the same website origin used for quotes. The app reads its
public configuration from `/api/auth/config`; a publishable/anon key may alternatively
be supplied through `EXPO_PUBLIC_SUPABASE_PUBLISHABLE_KEY` when starting Metro for an
older backend. This is a public client key, never an administrative/service-role key.
No `.env` file needs editing. Native account sessions live in Expo SecureStore and
refresh only while the app is foregrounded. Watchlists are read from the same account-owned database library as the website.
The website must deploy migration `028_user_watchlists.sql` and its persistence
code. Open the website once while signed in to migrate an existing browser-saved
watchlist, then refresh mobile. The account's actual list names, sections and
symbols replace the signed-out samples. Membership refreshes every 15 seconds,
on foreground and on manual refresh; failed reads expose retry and never display
sample lists as account data. Account changes discard the prior screen state.
Mobile search, sorting and tab selection remain presentation preferences;
watchlist editing is currently provided by the website.

## Market data

The default native API origin is `https://tradingvoo.com`. To use a development
backend, pass a public origin when starting Metro, without adding credentials to the app:

```sh
EXPO_PUBLIC_API_URL=https://your-backend.example pnpm start --clear
```

Restart Metro after changing its configuration. Native devices call that origin directly.
The crypto ticker stream ignores this setting: it always connects to Binance.
For market data, the Metro preview proxies GET `/api/stocks/snapshots` and
`/api/binance/ticker24` to the configured backend because the deployed web API does
not allow cross-origin browser requests. It also proxies public auth configuration
and the specific GoTrue operations used by the account screens. An exported web
build needs these routes reverse-proxied on its hosting origin; Metro's development
proxy is not part of the export.

Refresh or pull down to retry. Requests stop in the background, resume immediately on
foreground, and time out after 12 seconds. The open quote sheet tracks the same current quote
as the row. A failed refresh retains the last price with a **Stale** label, except on a crypto row
streamed in the last 10 seconds, which stays live; missing or invalid
quotes show **Unavailable** and em dashes. **Fetched** means receipt time, not a market tick
timestamp: the existing APIs do not expose quote timestamps or upstream cache age.

Index labels map explicitly to backend symbols (SPX → ^GSPC, DJI → ^DJI, DXY → DX-Y.NYB,
NDQ → ^NDX, VIX → ^VIX). ATOMUSD and BTC.D remain visible as **Not supported** until an
exact matching provider is integrated; the app does not substitute another pair or series.
