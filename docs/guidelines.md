# ProCharting engineering guidelines

This is the pointer file for the external rule set vendored at `docs/ai-dev-os`
([ai-dev-os-rules-typescript](https://github.com/yunbow/ai-dev-os-rules-typescript), MIT,
pinned by submodule SHA — the upstream repo publishes no tags).

Only the 13 files listed below are in force. The other 72 files in that submodule are **not**
project rules: they encode a stack we do not run (NextAuth + Prisma/SQLite + React Hook Form +
Zod + next-intl + Pino + Vercel + Server-Actions-only, no client store). Reading them for context
is fine; applying them is not.

**Precedence, highest first:**

1. `CLAUDE.md` / `AGENTS.md` (workflow rules)
2. `design/DESIGN.md` + `design/WORKFLOW.md` (all UI work)
3. "Project overrides" in this file
4. The `vercel-react-best-practices` skill, for performance mechanics (waterfalls, bundle size,
   re-render cost, RSC serialization). It is complementary, not competing: it governs *how fast*
   code runs, the files below govern *how it is written and where it lives*. Where both speak —
   dynamic-importing heavy client components — they agree. Its `client-swr-dedup` rule is the one
   exception, see the override below.
5. The 13 referenced files below
6. Everything else in `docs/ai-dev-os` — not binding

---

## Referenced rules (13)

| # | File | In force | Not in force |
|---|------|----------|--------------|
| 1 | `03_guidelines/common/ai-coding.md` | All of it. Context files stay under 500 lines; 10-15 high-impact rules only; static context vs. dynamic checks; the AI-review checklist (§3) | — |
| 2 | `03_guidelines/common/code.md` | §1 principles, §2 TypeScript standards (no `as any`, union literals over enums, exhaustive `never` checks), §3.1/§3.3 lint sets + import order, §6 comment standards, §7.6/§7.7 reuse criteria and anti-patterns | **§4 Prettier** — `.prettierrc` is authoritative. **§3.2** — `eslint-plugin-unused-imports` is not installed. **§7.1/§7.4** — Server Action factories and their hook layer |
| 3 | `03_guidelines/common/comment-format.md` | The JSDoc layer: ASCII-only, document intent/side effects/exceptions, never restate the function name. §2 templates, §3 tag adoption, §4 anti-patterns, §6-§7 | **§1 two-layer language rule** — this codebase is English-only, including `//` comments. **§5** lint config is not wired up |
| 4 | `03_guidelines/common/naming.md` | §1 length thresholds and abbreviation ban, §7 schema casing, §8 `handle<Noun><Verb>` / `on<Noun><Verb>`, §10 realtime naming. Kebab-case for **new** files | **§2-§3** (Prisma relations, SQLite physical names), **§6** (`.service.ts`/`.repository.ts`), **§9** (React Hook Form). Existing camelCase in `app/procharts/lib/` stays — do not mass-rename |
| 5 | `03_guidelines/common/security.md` | §1 zero trust, §2 CSRF/clickjacking, §3 authorization, §3.1 IDOR ownership checks, §3.2 rate-limit presets, and below | `auth()` call sites are NextAuth — use `lib/admin-session.ts` / Supabase equivalents |
| 6 | `03_guidelines/common/error-handling.md` | §1 error taxonomy and propagation, §2 UI fallbacks, §3 route-handler response format and status rules, §4 log levels and PII exclusion | `ActionResult<T>` examples — we have one Server Action (`app/admin/database/sql/actions.ts`), not an ActionResult architecture |
| 7 | `03_guidelines/common/performance.md` | All of it — RSC-by-default, hole punching, dynamic import, tree-shakable imports, `next/image`, `next/font`, CSS | §3 "CDN (Vercel/Amplify)" — our edge is Caddy on the VM |
| 8 | `03_guidelines/common/cors.md` | All of it — origin allowlist via env, preflight, replay/timestamp checks, webhook signature verification | §3 `VERCEL_URL` auto-allow |
| 9 | `03_guidelines/common/rate-limiting.md` | §1-§6 policy, presets, proxy-aware client IP, standard headers, auth-endpoint protection | §7.2 is an Upstash example — we use the `redis` client (`lib/redis-cache.ts`, `lib/distributed-admission.ts`) |
| 10 | `03_guidelines/frameworks/nextjs/routing.md` | All of it — App Router conventions, dynamic/catch-all routes, metadata, SSR/SSG/ISR selection, RSC vs. CC responsibilities | — |
| 11 | `03_guidelines/frameworks/nextjs/build.md` | §1.1-§1.3 server-first and client-code minimization, the `use client` waterfall, §2 code splitting, §3 SSG/SSR load | §1.4 Vercel edge/ISR — we ship `output: "standalone"` behind Caddy blue-green |
| 12 | `03_guidelines/frameworks/nextjs/ui.md` | Tailwind + shadcn/ui conventions, CVA, dark mode, §A11y (aria patterns, checklist), loading/skeleton patterns | Anything that contradicts `design/DESIGN.md`, `design/tokens.css`, or the `design/gallery` → `design/DESIGN.md` promotion flow. The design system wins |
| 13 | `03_guidelines/frameworks/nodejs-cli/mcp-server.md` | All of it — stdout is JSON-RPC only, timeouts, capability declaration, verb-first tool names, enums for string choices, flat params, annotations, the five description elements. Applies to `packages/mcp` and `app/procharts/lib/mcp` | — |

---

## Project overrides

Where a referenced file assumes otherwise, these facts win:

- **State:** Zustand is the workspace store (`features/chart/state/chart-workspace-store.ts`). The submodule's
  `nextjs/state.md:16` bans global stores — that file is not referenced and does not apply.
- **Data flow:** the chart reads through `/api/*`, SSE and WebSocket from the client by design.
  `nextjs/state.md:12` ("never via client-side `fetch()`") does not apply.
- **Auth/DB:** Supabase (`@supabase/supabase-js`, `middleware.ts`, `lib/admin-session.ts`) + Redis.
  No NextAuth, no Prisma, no SQLite.
- **Formatting:** `.prettierrc` — `singleQuote: true`, `trailingComma: "all"`, `printWidth: 100`.
- **Lint:** ESLint 8 legacy config — `.eslintrc.json` (root) and `app/procharts/.eslintrc.cjs`. No flat config.
- **Paths:** no `src/`. App root is `app/procharts/` with `app/ features/ lib/ components/`; `@/*` → `./*`.
- **Tests:** `node --experimental-strip-types` / `tsx` over flat `app/procharts/tests/*.test.mts`, plus Playwright.
  No Jest, no MSW.
- **Deploy:** GitHub Actions → blue-green VM release and Kubernetes. Not Vercel.
- **Not installed, do not introduce as a side effect of a rule:** zod, react-hook-form, next-intl,
  pino, prisma, swr. The `vercel-react-best-practices` rule `client-swr-dedup` recommends SWR for
  client-side request deduplication — the chart data path dedupes through its own request pool
  (`tests/candle-request-pool.test.mts`). Take the rule's intent, not its dependency.

## Deliberately not referenced

`nextjs/{overview,project-structure,state,client-hooks,server-actions,form,auth,database,api,middleware,format}.md`,
`common/{i18n,cicd,logging,env,testing,validation}.md`, `common/*-prompt.md`, `01_philosophy/*`,
`02_decision-criteria/*`, `templates/*`, `docs/*`.

Two are worth revisiting if the stack changes: `nextjs/project-structure.md` §3/§5 (vertical slices,
no cross-feature deps) already describes our `features/` layout, and `common/testing.md`'s layer
strategy is sound once its Jest/MSW examples are translated.

**Never run `templates/nextjs/submodule-setup.sh`.** In this repo it writes a root `eslint.config.mjs`
(flat config on ESLint 8), a root `prettier.config.js` that contradicts `.prettierrc` and uses
`module.exports` under `"type": "module"`, a stray root `postcss.config.mjs`, and three
`.claude/skills/` whose commands assume npm, `src/`, and Prisma.

## Updating

```bash
git submodule update --remote docs/ai-dev-os   # review the diff before committing the new SHA
```

Re-check this file's "In force / Not in force" columns when the upstream sections move.
