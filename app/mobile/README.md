# ProCharting mobile

React Native app built with Expo SDK 57. Watchlist is the first and only active
screen in this phase, with a layout based on the supplied screen recording.
The bundled quotes are **demo snapshots, not live market prices**.

## Run

Only Watchlist is active. The other bottom destinations are labeled as future
features and disabled. Search, list selection, sorting, and quote details work
locally; preferences reset when the app restarts.

Use Node 22.13 or newer and pnpm 10:

```sh
cd app/mobile
pnpm install --frozen-lockfile
pnpm start
```

Press `i` for an installed iOS simulator or `a` for an Android emulator. On a
physical phone, open the current Expo Go app (SDK 57) and scan the Metro QR code;
keep the computer and phone on the same network. The SDK major version in the
project must match the version supported by Expo Go.

After updating this checkout from SDK 55, stop the old Metro server and run:

```sh
pnpm install --frozen-lockfile
pnpm start --clear
```

Scan the newly printed QR code instead of reopening the old recent-project entry.
There is no Expo account or `.env` requirement for local Expo Go development.

```sh
pnpm ios
pnpm android
pnpm web
```

`ios`/`android` start Metro and open Expo Go. To generate and build a standalone
native development project later, use `pnpm exec expo run:ios` or
`pnpm exec expo run:android`. Generated platform directories are ignored; app
configuration stays in `app.json`. Store signing/distribution is a later phase.

## Structure

- `app/`: application composition and native providers.
- `features/watchlist/`: screen, rows, typed demo data, search and sorting.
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
