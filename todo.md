# Install the ProCharting MCP server in Codex

## Scope and decision

- Reuse the repository's existing standalone stdio server in `packages/mcp`; do not change its tools or application architecture.
- Register the server in this machine's shared Codex MCP configuration as `procharting`, using the absolute built entry-point path so it starts reliably from any working directory.
- Keep the server local and keyless. The hosted `/api/mcp` transport remains available but is not needed for this installation.
- Preserve the user's unrelated `AGENTS.md` worktree change.

## Plan (checklist)

- [x] 1. Inspect the repository, current Codex MCP registrations, and official Codex MCP configuration guidance.
- [x] 2. Confirm the existing server entry point, build command, exposed tools, and generated bundle.
- [x] 3. Rebuild `procharting-mcp` from the current source.
- [x] 4. Register the local stdio server as `procharting` in Codex.
- [x] 5. Verify Codex reports the registration correctly and complete an MCP initialize/tools-list smoke test against the installed command.
- [x] 6. Run the repository's MCP tests and relevant static/build checks.
- [x] 7. Complete the required browser/DevTools smoke test without retaining screenshots or temporary browser artifacts.
- [x] 8. Review the final diff, document results below, commit the task file, push the branch, and confirm the remaining worktree is clean apart from the pre-existing `AGENTS.md` change.

## Review

- Rebuilt `procharting-mcp` successfully from the current source and registered it in the shared Codex MCP configuration as an enabled stdio server named `procharting`.
- The installed command points to `/Users/olegrabinovich/Documents/ooo/ProCharting/packages/mcp/dist/index.js`; no credentials or environment variables are required.
- A live MCP client initialized the installed server and discovered `scan_market`, `backtest_proscript`, and `validate_proscript`.
- Verification passed: MCP package tests (no package-local test files), MCP TypeScript validation, production bundle build, and `git diff --check`.
- Browser/Playwright and DevTools verification passed against `https://procharts.thefiscalwire.com/`: the chart loaded two canvases, market-data loading completed, and no console warnings or errors were recorded.
- No application architecture changed, so `ARCHITECTURE.md` required no update. Browser tabs were closed and no screenshots or temporary browser artifacts were retained.
- The pre-existing `AGENTS.md` modification remains untouched and excluded from this task's commit.
