# Health API tokens verification — 2026-10-05

## Scope

Admin health token creation, one-time secret copy, durable metadata, expiration,
revocation, bearer-only health snapshots and dedicated read-only MCP. The public
market-data MCP and account/admin permissions are unchanged.

## Results

- `npm --prefix app/procharts run test:health`: 19 tests passed, including storage,
  request bounds/CSRF, API admission and actual MCP SDK protocol tests.
- `node --test services/observability/tests/*.test.mjs`: 16 tests passed, including
  credential redaction and embedded health-token secrets.
- `bash scripts/tests/supabase-migrations.test.sh`: passed against PostgreSQL 15.
  Migration 043 is replayable; service-role grants are limited; anon/account access
  is denied; RLS, digest checks, expiry and revocation were exercised.
- Dedicated health-token Playwright configuration: 4 scenarios passed. The existing
  admin-health suite: 6 scenarios passed.
- Whole-app TypeScript, scoped ESLint, Prettier, design token parity, diff whitespace
  checks and the production Next.js build passed. Existing unrelated lint warnings
  remain. The build caught a control-character regex lint error; validation now uses
  character codes and its tests still pass.

## Browser proof and limits

The browser submitted the real admin login, generated/copied a token, verified
one-time display and reload persistence, read the API, connected an SDK Streamable
HTTP MCP client, discovered/called both tools, observed last-used metadata, and revoked
access. Invalid/expired/revoked tokens and admin-cookie-only API requests were denied.
Management required its independent cookie, same origin and JSON content type.
Storage failure/recovery and session expiry clearing displayed secrets were verified.

Only the server-side PostgREST table was simulated by a loopback test server. No browser
interception replaced token routes, authorization, hashing, or MCP. The collector was
intentionally unconfigured in that suite, so its real fallback response is verified;
production log availability requires a separate deployed check. SQL privileges were
verified independently against a real temporary PostgreSQL container.

CDP captured no unexpected console errors, runtime exceptions or request failures.
The failure scenario deliberately received 503/401 responses. Desktop and 390px
screenshots were inspected; the page has no document overflow and the table scrolls
inside its region. Gallery/app colors, backgrounds, borders, padding and radii match;
Next.js adds its expected font fallback names. The fixed admin theme was reviewed
under both gallery theme settings.

Independent review corrected bare-token redaction boundaries, inherited Supabase
service-role privileges and MCP schema validation for empty/oversized arguments.
No unresolved findings remain.

## Cleanup and release

Text evidence remains locally under `.cache/verification/health-tokens/` and
`.cache/verification/service-health/`. Screenshots, traces, downloads, temporary
PostgreSQL containers and generated Next.js/Pagefind output were removed. Test ports
3100/3101 are free; generated TypeScript configuration edits were restored.
Environment files and AGENTS.md were not changed. GitHub PR checks and the VM deployment
workflow record the release result.

The default Playwright configuration excludes the token-store suite; its dedicated
configuration discovers exactly four cases. The corrected configuration passed all four
again. Release status: [PR #584](https://github.com/rabinovich101/ProCharting/pull/584).
