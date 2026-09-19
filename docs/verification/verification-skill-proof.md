# Verification skill proof — 2026-09-19

Application revision: `0bf6c142440b06e9b20f5f7251cf6397edc6a85f` (`origin/main` when the
verification worktree was created). No application source was changed.

## Executed workflow

The generated `verify-procharting` instructions were followed in an isolated checkout:
install root and app dependencies, build shared packages/facade, launch Next.js on
127.0.0.1:3100, run Doctor, drive the documentation, inspect evidence, and clean up.

`docs-smoke.mjs doctor` returned HTTP 200 and the expected ProCharting documentation.
`docs-smoke.mjs drive .cache/verification/docs-smoke-verified` exited 0.

| User action | Observed result |
| --- | --- |
| Open `/docs` | ProCharting Documentation heading and desktop navigation present |
| Choose Connect MCP server in the sidebar | `/docs/mcp-server`, guide heading, Codex and Claude Code sections present |
| Choose Dark from the theme menu | `html` has the `dark` class |
| Reload the guide | Theme remains dark; `procharting-docs-theme` storage value is `dark` |

Chromium DevTools Protocol Runtime and Network collection and Playwright Console collection
recorded **0 runtime exceptions, 0 console errors, 0 failed requests, and 0 HTTP failures**.
The helper intercepted the Google Tag Manager script; it did not authenticate, seed
application stores, or mock documentation/theme behavior. Analytics delivery was not verified.

Both screenshots were visually inspected: the initial overview in the light theme and
the MCP guide in the dark theme. The owned server was stopped and port 3100 was confirmed
free. The helper's cleanup removed both screenshots; `proof.json`, `before.aria.txt`,
and `after.aria.txt` remained afterward. This document preserves the shared textual proof
when the temporary worktree and its local evidence are removed.

## Additional results and limits

- Existing `tests/e2e/docs.spec.ts`: **1 passed, 1 failed**. The 390px mobile navigation
  check passed. The desktop case passed its early navigation assertions, then could not
  find the search result because the fresh checkout had no Pagefind index.
- The app's production build, needed to generate that index, is blocked by the existing
  ESLint error in `app/procharts/lib/indicators.ts:152`: `volumeZoneOptionsFromSettings`
  is defined but never used. The unused import is unchanged by this task. The generated
  skill documents the build/index prerequisite and how to report a blocked search check.
- Search and the remaining desktop-suite actions after the failed search are not claimed
  as verified. Chart, watchlist, and scanner feature maps were grounded in existing tests;
  their suites were not run for this skill-only change. Native mobile and live services
  were not tested.
- The first smoke attempt used exact heading-name matching, which did not match the
  Nextra heading's accessible name. The helper was corrected to use the repository's
  existing heading selectors, cleaned up, and successfully rerun from launch.

## Skill integrity

- The four upstream generator/example files match Cursor revision
  `032be146865d973682535de75f2287da438550bf` byte for byte.
- The generated skill passes the bundled skill validator; both skill manifests and
  metadata parse as YAML. Codex's bundled validator rejects the unchanged generator's
  `disable-model-invocation` key, which is supported by Claude Code/Cursor; its Codex
  invocation policy is supplied separately in `agents/openai.yaml`.
- All four Claude Code/Cursor directory links resolve to the shared `.agents/skills`
  folders. Generated Markdown references and the feature-map section contract were checked.
- Agent Skillguard reported 0 active and 0 suppressed findings. This is a scan result,
  not a guarantee about all future uses of the skills.
- Existing `AGENTS.md`, `CLAUDE.md`, and `ARCHITECTURE.md` content is preserved; only
  task-specific text was appended. The user's pre-existing local instruction edits
  were left outside this branch.
- Task-created Next.js caches, Playwright output, screenshots, and automatic tsconfig
  changes were removed. Application source and dependency manifests remain unchanged.
