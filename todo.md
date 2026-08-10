# Rename `TEST/` → `app/`, `binance-chart-test` → `procharts`

Request: "change the name of TEST folder to app to make sure all around will work the same"
then "and change binance-chart-test to procharts".

## Result

| Before | After |
|---|---|
| `TEST/binance-chart-test` | `app/procharts` |
| `TEST/mcp-adaptive-swing-2026` | `app/mcp-adaptive-swing-2026` |
| `TEST/mcp-backtest-2026-07` | `app/mcp-backtest-2026-07` |

The npm package name in the app's `package.json` also went `binance-chart-test` → `procharts`
(with `package-lock.json` kept in sync, since `deploy-vm.sh` runs `npm ci`).

## Why it was safe

- **No collision** — no `app/` existed at the repo root.
- **Depth preserved.** The app stays two levels deep, so every relative escape still resolves
  without edits: `next.config.ts`'s pinned `turbopack.root` (`__dirname/../..`),
  `lib/proscript.ts → ../../../packages/proscript/src/index.ts`, and `packages/mcp`'s
  `@/*` → `../../<app>/*` alias.
- **Not a pnpm workspace package** (`pnpm-workspace.yaml` covers only `packages/*` and
  `benchmarks/*`), so the workspace graph was untouched.
- The `TEST` hits under `infra/` are `SMS_TEST_OTP` / `S3_BACKEND_TEST_PORT` env names —
  correctly left alone.

## Checklist

### Phase 1 — move
- [x] `git mv TEST app`, then `git mv app/binance-chart-test app/procharts`
- [x] Deleted `app/procharts/.next` (build cache with absolute paths baked in)
- [x] 152 files staged as renames — full git history preserved

### Phase 2 — references (25 files)
- [x] `Dockerfile` (10), `.dockerignore` (3), `scripts/deploy-vm.sh` (`APP_DIR` default)
- [x] `package.json` (`lint`, `typecheck:test`), `tsconfig.json`, `.eslintrc.json`
- [x] `.claude/launch.json` (3 dev-server configs)
- [x] `packages/mcp/{src/index.ts,build.mjs,tsconfig.json}`
- [x] `scripts/{mcp-backtest-sweep,verify-backtest-sweep,mcp-adaptive-swing-sweep}.mjs`
- [x] `services/market-data/src/upstream/stocks.ts`, `services/market-data/README.md`
- [x] Docs: `ARCHITECTURE.md`, `README.md`, `design/*`, `CHART_QA.md`, design-audit reports
- [x] App's own `package.json` + `package-lock.json` name field

### Phase 3 — verification
- [x] `packages/mcp` build → OK (922.8kb, resolves into the app by path)
- [x] `pnpm typecheck:test` → clean
- [x] `pnpm typecheck:packages` → clean
- [x] `pnpm lint` → 250 errors, **all pre-existing** in untouched `packages/*/src` files
      (only `packages/mcp/src/index.ts` was touched there; it has zero errors)
- [x] `next build` → all routes compiled, incl. cross-boundary `packages/proscript` imports
- [x] Playwright full suite → 69 passed, 18 failed
- [x] **Failure attribution**: reverse-renamed to `TEST/binance-chart-test` and re-ran the
      three failing specs — the identical 18 failures reproduce at the old path. They trace
      to the uncommitted `app/page.tsx` work that predates this task, not to the rename.
- [x] Dev server from new path: `/`, `/scanner`, `/backtester` all HTTP 200
- [x] Browser check: chart, SMA 20, persisted parallel-channel drawing, live watchlist
      quotes all render; every network request 200; chunks now `app_procharts_*`
- [x] Zero stale `TEST/` or `binance-chart-test` references repo-wide

### Phase 4 — wrap up
- [x] `ARCHITECTURE.md` monorepo tree updated + rename note added
- [x] Review section
- [ ] Commit, push, clean

## Review

Two directory renames, 152 files moved with history intact, 25 files updated with new paths.
Nothing in the app's own source needed changing — the rename kept the nesting depth identical,
which is what made every relative import and the pinned Turbopack root keep working untouched.

Verified at four levels: typecheck, lint, production build, and a full Playwright run plus a
live browser session. The 18 e2e failures were proven pre-existing by reproducing them at the
original path before restoring the rename.

### Follow-ups for the user

1. **Production deploy needs one run of `scripts/deploy-vm.sh`.** The script's `APP_DIR`
   default now points at `app/procharts`, and it already does `pm2 delete` + `pm2 start`, so
   the saved pm2 cwd refreshes on the next deploy. Until that deploy runs, a VM reboot would
   resurrect pm2 pointing at the old path. `PROCHARTS_APP_DIR` still overrides if needed.
2. **`Dockerfile` now reads `WORKDIR /app/app/procharts`** — correct but doubled, because the
   container root is `/app` and the repo path is now also `app/`. Left mechanically correct
   rather than restructured, since changing container paths is outside this task.
3. **CodeGraph index** references the old paths; re-run `codegraph init -i` when convenient.
