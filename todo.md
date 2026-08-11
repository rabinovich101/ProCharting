# Persist and account-sync indicator pane sizes

Problem: dragging the RSI/MACD pane divider resizes the panes, but the sizes lived only in
ephemeral React state (`indicatorPaneSizesByPane`), so every refresh reset them. And no
chart layout had ever been synced to the account, so nothing followed the user to another
session or PC.

## Part 1 - persist pane sizes in the saved layout (fixes refresh)
- [x] Add `paneStackPercents?: number[]` to `SavedChartPaneSnapshot`
- [x] Write percents positionally in `buildSavedChartLayout`
- [x] Restore percents in `restoreSavedChartLayout` (positional, id-churn safe)
- [x] Persist on resize end via a commit token + effect (avoids stale drag closure)
- [x] Add `indicatorPaneSizesByPane` to the autosave effect deps

## Part 2 - sync all saved layouts to the account (fixes other session / PC)
- [x] Migration `012_chart_layouts_client_sync.sql`: `client_id`, `deleted_at`, unique index
- [x] New pure module `lib/chartLayoutSync.ts` (row mapping + last-write-wins merge)
- [x] Pull effect on sign-in (merge, apply tombstones, re-apply active layout once)
- [x] Debounced push effect for changed layouts
- [x] Active-layout pointer via `is_autosave` (two-step flip)
- [x] Tombstone on delete
- [x] Admin dashboard: exclude tombstoned rows

## Verification
- [x] Unit tests `tests/chart-layout-sync.test.mts` + package.json wiring
- [x] Playwright: resize -> reload keeps sizes
- [x] Playwright: resize -> clear localStorage, keep session -> reload restores from server
- [x] Playwright: first-run seed does not overwrite the account
- [x] Legacy layouts without `paneStackPercents` still load
- [x] `pnpm test`, `next build`, `next lint`, console clean
- [x] ARCHITECTURE.md updated

## Review

### What changed

**The refresh bug.** `indicatorPaneSizesByPane` had exactly three references in the
codebase: its declaration, one read, one write. Nothing ever persisted it. Pane heights now
ride in the saved layout as `SavedChartPaneSnapshot.paneStackPercents`.

They are stored **positionally** (`[price, oscillator0, oscillator1]`) rather than keyed by
`ActiveIndicator.id`, because `restoreSavedChartLayout` regenerates every indicator id on
restore — an id-keyed map would have silently fallen back to defaults on every reload. This
was confirmed in the browser: after a reload the ids went from `rsi-1786453195659-3` to
`rsi-1786453263260-3` while the sizes held.

Saving happens through a commit token plus an effect rather than from inside the drag's
`stopResize`, because that pointer closure still holds the *pre-drag* sizes (the drag
updates state functionally) and would have written stale percentages.

**The cross-device half.** `public.chart_layouts` existed with RLS since migration 001 but
had zero client code — the admin dashboard was reading a permanently empty table. Layouts
now sync automatically whenever a session exists, using the browser client under the
existing owner-scoped policies (same shape as the scanner-preset sync, no API route).
Pure mapping/merge logic went into `lib/chartLayoutSync.ts` so the conflict rules are
unit-testable; `page.tsx` (~28k lines) only gained effects.

Two extractions kept the diff honest: `lib/paneStackSizes.ts` now owns the stack-size
maths that was inline in `page.tsx`, so its merge semantics have real tests.

### Three problems found and fixed during verification

1. **Partial unique index broke the upsert.** `ON CONFLICT (user_id, client_id)` returned
   `42P10`. Postgres can only infer a *partial* unique index when the statement carries a
   matching `WHERE`, which PostgREST does not emit. Made the index non-partial — NULLs are
   already distinct in Postgres, so rows predating the migration still do not collide.
2. **A first-run seed clobbered the account.** On a machine with empty browser storage the
   app seeds a default layout stamped `updatedAt = now`, which outranked every real layout
   on the server; the first sync overwrote the user's layouts with an empty default. This
   actually happened during testing. The seed is now excluded from the merge.
3. **A dangling active-layout id.** When the merge drops the layout a browser had active,
   the active id now falls back to the newest merged layout instead of pointing at nothing.

### Deliberate choices

- **Merge on the snapshot's `updatedAt`, not the row's `updated_at` column.** The
  `set_chart_layouts_updated_at` trigger rewrites that column on every UPDATE, so it is
  server write time; using it would rank a mechanical re-push above a newer edit made
  elsewhere. (The scanner-preset sync merges on the column and has this latent bug — not
  copied, and not fixed here since it is outside this task.)
- **Tombstones instead of hard deletes**, or a layout deleted on one machine is resurrected
  by the next push from another.
- **The account layout is re-applied only on the first sync of a page session**, and only
  when strictly newer, so a background sync can never yank a chart mid-use.
- Sync failures degrade silently to the previous localStorage-only behavior.

### Not done

- The existing `Autosave` toggle stays localStorage-only and untouched; account sync is
  separate and always on when signed in.
- Signed-out users still get the guest-tier indicator reset on reload, so they have no
  oscillator pane to restore. The sizes are written either way; nothing regressed.
