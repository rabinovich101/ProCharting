# Documentation

Readers open the ProCharting guides, navigate between topics, search the SDK reference,
and choose a readable theme on desktop or a narrow screen.

## Sub-features

- `docs-entry`: open the guides directly and from the Backtester.
- `docs-navigation`: follow sidebar links to MCP and Python SDK guides.
- `docs-mcp-scanner`: discover scanner fields and read query examples and coverage limits.
- `docs-search`: find `trailing_stop(value)` from the documentation search.
- `docs-theme`: choose Dark and retain it across reload.
- `docs-mobile`: use the Menu at 390px without horizontal overflow.
- `docs-fonts`: root-layout Rubik, Geist, and Geist Mono load from bundled assets.

## How to get to it (user POV)

- Open `/docs` directly.
- From `/backtester`, choose the link `Open ProCharting documentation`.
- On desktop, use the guide sidebar; on a narrow viewport, open `Menu` first.

## Driving it with Playwright

Preconditions: follow Launch, including the production build and Pagefind index before
the full suite. It supplies a local test account and mocks the Backtester universe.
The standalone smoke uses signed-out documentation without a search index. Its launch command
also runs an in-memory telemetry collector; no other backend is needed.

- **All mapped navigation/search/mobile paths:** run
  `rtk pnpm --dir app/procharts exec playwright test tests/e2e/docs.spec.ts --trace on`.
  The suite checks the Backtester link, sidebar, search result, theme selection, return
  link, and the 390px menu. Inspect the captured Console and Network failures as well.
- **Direct entry, navigation, and persisted theme:** start the standalone server and run
  `rtk proxy node .agents/skills/verify-procharting/scripts/docs-smoke.mjs drive .cache/verification/docs-smoke`.
  Its first view must show the level-one heading `TradingVoo Documentation`.
- **Navigate:** click `aside.nextra-sidebar`'s link `Connect MCP server` with `exact: true`.
  Require `/docs/mcp-server`, the heading `Connect the ProCharting MCP server`, and the
  level-two headings `Codex` and `Claude Code`.
- **MCP scanner guide:** on `/docs/mcp-server`, require the level-two headings
  `Discover scanner capabilities`, `Build a scanner query`, and `Read results and coverage`.
  Check the `get_scanner_capabilities` example, the `vwapOptions` Year/upper-band query,
  the Supertrend all-timeframes query, the Sector `values` (Finance/Utilities) query, the
  multi-timeframe workflow, and the distinction between
  catalog support and provider coverage. Repeat direct entry and sidebar navigation at desktop
  and 390px; the new JSON and prompt blocks must scroll inside their containers without page
  overflow.
- **Theme:** click the visible control titled `Change theme`, then the option `Dark`.
  Require the `dark` class on `html`; reload and confirm that class and the stored value
  `procharting-docs-theme = dark` remain.
- **Search:** fill the visible placeholder `Search documentation…` with `trailing stop`;
  click the option matching `trailing_stop(value)`. Require `/docs/sdk-reference#...`
  and its matching level-three heading in the viewport.
- **Mobile:** at 390 by 844, click `Menu`, then `Connect MCP server` inside
  `aside.nextra-mobile-nav`. Require the guide, its code block, and no page overflow.
- **Proof:** inspect before/after screenshots, ARIA transcripts, action records, and
  DevTools diagnostics. The helper's narrow path alone does not prove search or mobile.
- **Bundled fonts:** after opening `/docs`, resolve `--font-rubik`, `--font-geist-sans`, and
  `--font-geist-mono` on `html`. For each primary family, `document.fonts.load()` must return
  loaded faces (an empty result or `document.fonts.check()` alone can pass on fallback).
  Chromium DevTools `CSS.getPlatformFontsForNode` on the main heading must report Rubik
  with `isCustomFont: true` and a positive glyph count. Capture Network before navigation;
  font responses must succeed from the app's `/_next/static/media/`, with no requests to
  Google font hosts. Repeat after sidebar navigation and reload. Pair this with a Docker
  build: its compilation step disables networking to catch build-time font downloads.

## Gotchas

- Use a new output directory per helper drive; cleanup keeps the text files.
- The helper and documentation suite intercept analytics. They do not prove analytics delivery.
- Search relies on the app's documentation search setup; report actual missing assets or
  responses rather than silently replacing search with a direct URL.
- The Backtester link needs the suite's account fixture; it is a separate entry point.
- Rendering the MCP guide does not execute its tools. Verify capability metadata, argument
  validation, paging and coverage separately through the [scanner MCP boundary](scanner.md#mcp).
