# ProCharting

## Where to look
- ARCHITECTURE.md is the map. Read only the docs/architecture/ topic you need.
- Coding rules: docs/guidelines.md. Open only the listed files that match your change.
  Nothing else in docs/ai-dev-os applies.
- Structure: feature folders, bulletproof-react style (app/procharts/features/).
- React and Next.js code: use the vercel-react-best-practices skill.
- UI work: follow design/WORKFLOW.md and design/DESIGN.md. Draw first, then build.
- To learn how another site or app works, use REA (check it is up to date).
- Where we copy TradingView, match what it shows. Its data is for on-screen display
  only: do not add it to MCP tools or public APIs.
- The repo root uses pnpm. app/procharts has its own package-lock.json: use npm ci there.

## How to work
- Find the root cause and fix it. No temporary fixes.
- Make the smallest change that solves the task. Leave unrelated code alone, and do not
  run Prettier on whole files.
- Decide from the code and these docs. Ask only about product choices, irreversible
  actions, or steps only the owner can do.
- Other sessions may be using this repo. Never stash, reset or commit changes you did
  not make.
- Write short, plain text in replies, docs and comments. No mannered prose.

## Done means
1. Tests for the changed area pass.
2. Changed behavior is checked with .agents/skills/verify-procharting/SKILL.md, and the
   matching feature map is updated. Check mobile changes in the iOS Simulator.
3. If the architecture changed, the matching docs/architecture/ file is edited in place:
   current state only, no dated notes.
4. The PR says what changed, how it was checked and what was not checked. Follow-ups go
   under "Open items" in todo.md.
5. When CI is green, squash-merge the PR yourself and delete the branch. Do not ask.
   Merging to main deploys to production.
6. Screenshots, traces, test servers and worktrees you created are removed.

## Production
- Connect with `ssh procharts` (key login). Never use or print passwords from .env.
- Read only, unless the task asks for a change.
- SQL scripts that write must roll back by default and commit only with apply=1.

Do not change this file without the owner's permission.
