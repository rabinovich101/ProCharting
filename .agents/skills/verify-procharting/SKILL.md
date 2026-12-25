---
name: verify-procharting
description: Verify ProCharting web behavior with its local Next.js app, existing Playwright suites, and browser DevTools evidence. Use after changing chart, watchlist, scanner, or documentation behavior, or when asked to prove a user flow.
---

# Verify ProCharting

Read `AGENTS.md`, `CLAUDE.md`, `docs/guidelines.md`, and [the feature index](features/README.md).
Select the feature and every entry point affected by the task. The main surface is the
Next.js app in `app/procharts`; the native app in `app/mobile` requires its own device
verification. A web check does not prove native, MCP, scanner-service, or backtester-service behavior.

Run commands from the repository root. Prefix shell commands with `rtk`.
This skill is shared through `.agents/skills`, `.claude/skills`, and `.cursor/skills`.

## Launch

Requirements: Node.js 22 or newer, pnpm 10 (the root package pins the version), and
Playwright Chromium. The root pnpm workspace covers packages and benchmarks; the Next.js
app is separate and has its own `package-lock.json`. In a fresh checkout, install both:

```sh
rtk pnpm install --frozen-lockfile
rtk proxy npm ci --prefix app/procharts
rtk pnpm --dir app/procharts exec playwright install chromium
```

The install runs the root `prepare` script, which builds the packages and facade.
If dependencies were installed with scripts disabled, run:

```sh
rtk pnpm --filter './packages/*' build
rtk pnpm run build:facade
```

Check that port 3100 has no listener before starting either mode:

```sh
rtk proxy lsof -nP -iTCP:3100 -sTCP:LISTEN
```

No output with exit code 1 means the port is free. If occupied, identify the owner and
wait for that run; do not stop or drive somebody else's server. The existing auth fixture
fixes its origin to `http://127.0.0.1:3100`. Only one verification run can use that port,
even across worktrees. Browser contexts are disposable; no personal browser profile is used.

**Existing suites:** let `app/procharts/playwright.config.ts` launch and stop Next.js.
It uses `.next-e2e`, refuses an existing server, and configures dummy local Supabase
credentials. For the full documentation suite, first generate Pagefind's search assets:

```sh
rtk proxy env NEXT_DIST_DIR=.next-verification-build NEXT_TELEMETRY_DISABLED=1 npm --prefix app/procharts run build
```

The app's `postbuild` indexes the built pages into `public/_pagefind`. A fresh dev
checkout has no index and cannot pass documentation search. If this build fails, report
the exact prerequisite failure; do not mock search results or claim search passed.
The standalone smoke below can still verify navigation and theme behavior. Run build
and dev modes sequentially because Next.js also updates `app/procharts/tsconfig.json`.

Once the search assets exist, the full documentation suite is:

```sh
rtk pnpm --dir app/procharts exec playwright test tests/e2e/docs.spec.ts --trace on
```

Read the selected spec's mocks. Authentication uses
`tests/e2e/support/session.ts`; `signInAsTestUser(page)` seeds an account and intercepts
GoTrue requests before navigation. Guest tests omit it. Seeding an account is a fixture,
not proof of login. Use `email-auth.spec.ts` for email-form behavior. Market-data,
account-storage, and service mocks differ by spec; the harness does not intercept all
external traffic globally. Mocked results do not verify live providers or account sync.

**Standalone documentation smoke:** after the suite has stopped, save the app's TypeScript
config, which Next.js rewrites on startup:

```sh
rtk proxy mkdir -p .cache/verification
rtk proxy cp app/procharts/tsconfig.json .cache/verification/tsconfig.before.json
```

Then start this command in an owned foreground terminal/process session. Keep that session
handle for teardown:

```sh
rtk proxy env NEXT_DIST_DIR=.next-verification NEXT_TELEMETRY_DISABLED=1 PROCHARTS_PUBLIC_ORIGIN=http://127.0.0.1:3100 SUPABASE_URL= SUPABASE_SERVICE_ROLE_KEY= NEXT_PUBLIC_SUPABASE_URL= NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY= NEXT_PUBLIC_SUPABASE_ANON_KEY= node --input-type=module -e '
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { createObservabilityServer } from "./services/observability/src/server.mjs";

const token = randomBytes(32).toString("hex");
const collector = createObservabilityServer({ token, background: false });
collector.listen(0, "127.0.0.1");
await once(collector, "listening");
const next = spawn(
  process.execPath,
  ["node_modules/next/dist/bin/next", "dev", "--hostname", "127.0.0.1", "--port", "3100"],
  {
    cwd: "app/procharts",
    stdio: "inherit",
    env: {
      ...process.env,
      OBSERVABILITY_URL: `http://127.0.0.1:${collector.address().port}`,
      OBSERVABILITY_TOKEN: token,
    },
  },
);
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => next.kill(signal));
next.on("exit", (code) => {
  process.exitCode = code ?? 0;
  collector.close();
  collector.closeAllConnections();
});
'
```

It runs the existing observability collector next to Next.js, because `/api/telemetry`
answers 403 without the public origin and 503 without a collector. The collector listens on
a free loopback port and keeps events in memory only. Its token is random for each run and
is never printed or written to disk.

Wait for Next.js to report `Ready`, then compile the telemetry route from another terminal.
Its first compilation can outlast the smoke's five-second navigation limit. Expect 405:

```sh
rtk proxy curl -s -o /dev/null -w '%{http_code}\n' http://127.0.0.1:3100/api/telemetry
```

Then run Doctor. The standalone smoke needs no account, seed data, other backend services,
or `.env` changes. Next.js can load existing app environment files; prefer a clean worktree
without personal env files for this run.

## Doctor

Run this read-only check before the standalone drive and whenever the instance looks wrong:

```sh
rtk proxy node .agents/skills/verify-procharting/scripts/docs-smoke.mjs doctor
```

It verifies the local checkout, installed Chromium, the `/docs` HTTP response, and the
ProCharting documentation identity. Match its checkout path and revision to the terminal
you launched. HTTP identity alone does not establish process ownership or authentication.
For suites, inspect the Playwright web-server output and the fixture's account state.
If startup fails, record the actual error and fix only task-related causes before claiming proof.

## Drive

Use [the feature map](features/README.md) for exact suite paths, selectors, entry points,
and expected outcomes. For the standalone smoke:

```sh
rtk proxy node .agents/skills/verify-procharting/scripts/docs-smoke.mjs drive .cache/verification/docs-smoke
```

The helper navigates from `/docs` through the real sidebar to the MCP guide, verifies the
Codex and Claude Code headings, selects Dark from the theme menu, and reloads to prove
persistence. It captures Chromium DevTools Protocol Runtime and Network diagnostics.
It does not seed internal application state or authenticate. It stubs only external analytics
scripts and beacons, and records those interceptions. Other requests are observed normally.

## Evidence

The helper writes `proof.json`, `before.aria.txt`, `after.aria.txt`, `before.png`, and
`after.png` under the output directory. Inspect both screenshots and the action log.
`proof.json` records the checkout revision, actions, resulting URL, theme storage, console
errors, runtime exceptions, HTTP failures, request failures, and intercepted analytics.
The process exits nonzero on a failed assertion and still saves diagnostics.

For any feature, capture the action and resulting state, then confirm persistence or other
side effects through a second observable view. Do not substitute store setters or test-only
endpoints for the user action. Record mocks, attempted entry points, skipped paths, and
the exact assertions that passed. Inspect browser Console and Network/DevTools evidence;
do not call a page load alone verification. Export checks inspect the downloaded content;
account-sync checks distinguish mocked storage from a real isolated test account.

For existing suites, traces are in `app/procharts/test-results`. Inspect them with:

```sh
rtk pnpm --dir app/procharts exec playwright show-trace /absolute/path/to/trace.zip
```

Before cleanup, summarize the proof in the task's `todo.md` review. Durable shared results
may go in `docs/verification/`; do not commit tokens, credentials, or browser traces.

## Cleanup

The Playwright runner stops the server and browsers it owns. For a standalone run, stop
the foreground server with Ctrl-C using its saved terminal session, including after failure.
The collector stops with it. Confirm the command has exited and port 3100 is no longer
listening. Never kill by process name or stop an unrelated listener.

After inspecting evidence, remove the smoke's two screenshots:

```sh
rtk proxy node .agents/skills/verify-procharting/scripts/docs-smoke.mjs clean .cache/verification/docs-smoke
```

Confirm `proof.json` and both ARIA transcripts remain. ProCharting's existing instruction
to clean Playwright images takes precedence over retaining every raw image: preserve the
textual proof and review, then remove task-created screenshots, trace archives, downloads,
and test output. Delete `.next-verification`, `.next-verification-build`, `.next-e2e`,
`public/_pagefind`, and `test-results` only if this run created them, after their processes
stop. Record the original `app/procharts/tsconfig.json` before launch; remove only the
generated Next.js changes introduced by this run. Preserve pre-existing config edits,
evidence, and user files. After a standalone run in which nobody else edited that file:

```sh
rtk proxy mv .cache/verification/tsconfig.before.json app/procharts/tsconfig.json
rtk proxy rm -r app/procharts/.next-verification
```

## Helpers

`scripts/docs-smoke.mjs` supports `doctor`, `drive <output-directory>`, and
`clean <output-directory>` as shown above. It resolves Playwright from the app's installed
dependencies and closes its own browser on success or failure. Use a new output directory
per drive; the helper refuses to overwrite one.

Maintain the matching feature file whenever routes, labels, behavior, or test fixtures change.
The original generator is preserved unchanged in `../create-verification-skill/`.
Its upstream maintenance workflow is
[/maintain-verification-skill](https://github.com/cursor/plugins/tree/main/pstack/skills/maintain-verification-skill);
that separate skill is not installed by this integration.
