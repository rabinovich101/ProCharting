# Backtester universe picker

Users choose up to 500 US-listed symbols for a backtest in the "Choose US-listed symbols"
dialog. They search, screen by index and market cap, import a scanner CSV, then Apply.
This map covers the picker only. Runs, results and exports have their own tests in
`backtester.spec.ts`.

## Sub-features

- `universe-search`: plain ticker search over `/api/backtester/universe`, at most 50 matches.
- `universe-screen`: Index chips and the Market cap row (Condition, Value, or From and To
  under Between) screen through `/api/backtester/screen`. Add all takes the largest matches
  by market cap, up to the 500-symbol limit.
- `universe-cap-invalid`: Value, From or To text the screen cannot read (`1C`, `5%`, `$100`)
  turns the field red. An alert names the bound ("Value must be a number.", "From …",
  "To …"), and the screen is held. No request is sent, no rows are listed, Add all is
  hidden, and the status reads "Market cap not applied. Nothing is screened until it is a
  number." An empty bound is only incomplete and shows no error. A To left over from
  Between is ignored by the other conditions.
- `universe-cap-compact`: on blur, a plain number of 1,000 or more is rewritten to its exact
  K/M/B/T form (`300000000000` becomes `300B`). This neither refetches nor clears the list
  or an Add all notice.
- `universe-csv`: Import scanner CSV replaces the draft selection.

## How to get to it (user POV)

- Open `/backtester` signed in, then click `Choose symbols`.

## Driving it with Playwright

Preconditions: `installBacktesterMocks` in `tests/e2e/backtester.spec.ts` signs in with
`signInAsTestUser` and mocks every `/api/backtester/**` route. The screen fixture holds 620
symbols with caps from 1B to 620B. `listRequests` records each universe and screen request.

- **Run:** `rtk pnpm --dir app/procharts exec playwright test tests/e2e/backtester.spec.ts -g "screens the universe by index|unreadable market cap" --trace on`.
- **Invalid cap:** click `S&P 500`, then fill `Value` with `1C`. Require the alert text,
  `aria-invalid="true"` and the alert as the input's description. With the field still
  focused, require the field border `rgb(200, 66, 116)` (light `--negative`). Require the
  held status, zero checkboxes and no `Add all` button. After 750ms (past the 250ms
  debounce), `listRequests` must not have grown.
- **Between:** a valid From with To `1C` must not screen From alone. Switching to Greater
  than must apply From and clear the error.
- **Compact:** fill To with `300000000000`, then click `Add all 201` (the click takes the
  blur). Require To `300B`, the status `Added 201 symbols.` after 750ms, and no new list
  request.
- **Proof:** the status line text, the request log, and a dialog screenshot.

## Gotchas

- The backtester renders light only (`data-theme="light"` on `main.chart-terminal`). To
  check dark tokens, set `data-theme="dark"` on that element in a throwaway probe. Shipping
  users never see that state.
- The runtime telemetry heartbeat posts `/api/telemetry` on mount. Locally the route answers
  503 once forwarding to the absent collector fails, several seconds later. A short test ends
  before that. A longer test that asserts on console errors must route it:
  `page.route('**/api/telemetry', (r) => r.fulfill({ status: 204, body: '' }))`.
- At 390px the filter row is one column. The alert and the hint must sit in that column, not
  column 2. Check that the Index and Market cap labels are full width.
