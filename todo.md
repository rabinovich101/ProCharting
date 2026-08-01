# Register the ProCharting MCP server with Claude Code and document it

## Scope and decisions

- Register the existing local stdio server (`packages/mcp/dist/index.js`) with the
  Claude Code CLI so its three tools are callable from this repository.
- Use the default `local` scope for the working registration. The entry point is an
  absolute, machine-specific path, so it must not be committed through a
  project-scoped `.mcp.json`.
- Extend the existing `README.md` MCP section with first-class Claude Code coverage
  that mirrors the current Codex sections, rather than adding a separate top-level
  section.
- Document all three scopes (`local`, `user`, `project`) because Claude Code, unlike
  Codex, exposes scope as an explicit install-time choice.
- Do not change the MCP implementation, its build, or application architecture.

## Plan (checklist)

- [x] 1. Confirm the built entry point, the `claude mcp add` syntax, and the available
     scopes against the installed CLI.
- [x] 2. Register `procharting` with Claude Code at local scope, then verify the
     connection and tool discovery.
- [x] 3. Add Claude Code to the README intro list and to the client sections: install,
     hosted transport, verification, update/removal, and troubleshooting.
- [x] 4. Renumber the local-installation subsections so the JSON-configured client step
     stays last.
- [x] 5. Run Prettier and `git diff --check` on the changed files.
- [x] 6. Verify the rendered README with Playwright and confirm the tools respond.
- [x] 7. Commit `README.md` and `todo.md`, push, and clean test artifacts.

## Review

- Registered the local stdio server with the Claude Code CLI at the default `local`
  scope. `claude mcp get procharting` reports `✔ Connected`, and the registration
  lives in `~/.claude.json` rather than a committed `.mcp.json`, so no
  machine-specific absolute path entered the repository.
- Added `#### 3. Connect Claude Code` to the README, mirroring the existing Codex
  step with macOS/Linux and PowerShell commands, and renumbered the
  JSON-configured client step to 4.
- Documented the scope model (`local`, `user`, `project`) as a table, because scope
  is an explicit install-time choice in Claude Code and the wrong one silently
  hides the server in other directories.
- Extended the hosted transport, verification, removal, and troubleshooting
  sections with their Claude Code equivalents, and added Claude Code to the
  supported-client list in the section intro.
- Verified the server over stdio end to end: `tools/list` returns all three tools,
  an unfiltered spot scan returned 1305 live Binance symbols, and
  `validate_proscript` compiled an EMA-crossover strategy to `ok: true`.
- Prettier reported `README.md` unchanged, so the new Markdown already matched
  repository formatting. `git diff --check` passed.
- No implementation or architecture changed, so `ARCHITECTURE.md` needed no update.
