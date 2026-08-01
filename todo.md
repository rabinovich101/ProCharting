# Publish professional ProCharting MCP installation documentation

## Scope and decisions

- Expand the root `README.md` MCP section in place so GitHub visitors can install and operate the existing server without searching the codebase.
- Document both supported transports: local stdio for privacy/development and hosted streamable HTTP for zero-install use.
- Provide first-class Codex commands plus a portable `mcpServers` JSON example for Claude, Cursor, Kimi Code, and other compatible clients.
- Cover prerequisites, clone/build, macOS/Linux and Windows path handling, verification, example prompts, updates, removal, privacy/security, and MCP-specific troubleshooting.
- Do not change the MCP implementation or application architecture; preserve the unrelated user edit in `AGENTS.md`.

## Plan (checklist)

- [x] 1. Inspect the current README, MCP package/entry point, GitHub remote state, and current official Codex MCP guidance.
- [x] 2. Confirm the documented tools and local/hosted transport boundaries against the implementation.
- [x] 3. Replace the brief MCP setup section with a complete, scannable installation and operations guide.
- [x] 4. Review Markdown structure, links, commands, placeholders, line wrapping, and repository diff; confirm `ARCHITECTURE.md` does not need an update.
- [x] 5. Rebuild and type-check the MCP package, run its tests, and smoke-test both the local stdio server and hosted HTTP endpoint.
- [x] 6. Commit only `README.md` and `todo.md`, push the current branch, and confirm the GitHub-rendered README with Browser/Playwright and DevTools.
- [x] 7. Clean browser/test artifacts and confirm the final worktree contains only the pre-existing `AGENTS.md` modification.

## Review

- Expanded the root README MCP documentation from a minimal build/config snippet into a complete installation and operations guide.
- Added a transport comparison, prerequisites, clone/build steps, Codex setup for macOS/Linux and Windows, manual TOML configuration, portable JSON configuration, hosted HTTP setup, verification, prompts, update/removal commands, and focused troubleshooting.
- Documented the security and privacy boundary: no brokerage access or order placement, keyless public market providers, local strategy computation for stdio, and remote argument transmission for hosted HTTP.
- Confirmed every Codex command and option against the installed CLI and current official Codex MCP guidance.
- Verification passed: Prettier, `git diff --check`, MCP production build, TypeScript, package tests (no package-local test files), and live discovery of all three tools over both stdio and `https://procharts.thefiscalwire.com/api/mcp`.
- No implementation or architecture changed, so `ARCHITECTURE.md` required no update. The unrelated user modification in `AGENTS.md` remains untouched and excluded.
