# Upstream source

Source: [cursor/plugins, pstack/create-verification-skill](https://github.com/cursor/plugins/tree/032be146865d973682535de75f2287da438550bf/pstack/skills/create-verification-skill).

Revision: `032be146865d973682535de75f2287da438550bf`.

`SKILL.md` and all three Markdown files in `references/feature-map-example/` are copied
byte for byte. Do not reword or format them. `agents/openai.yaml` preserves the
generator's explicit-invocation setting for Codex without changing its frontmatter.

The generated ProCharting skill lives at `../verify-procharting/`. Claude Code and Cursor
use repository-relative directory symlinks to these shared `.agents/skills` folders.
When invoking this unchanged generator, create the `.agents/skills/verify-<app>` directory
and its `.cursor/skills/verify-<app>` link first so its prescribed Cursor output path writes
to the shared source; add the matching `.claude/skills` link for Claude Code.

The upstream generator keeps evidence during cleanup. The project-specific verification
skill follows the repository's existing image-cleanup rule: retain textual proof, inspect
raw images and traces, then remove those task-created raw artifacts. Existing user
instructions take precedence. The separately linked maintenance skill is not installed.
