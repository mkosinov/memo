# Codex project setup

Memo's repository-wide instructions live in the root `AGENTS.md`, which Codex reads when working from this repository. A file at `.codex/AGENTS.md` would be scoped to work inside `.codex/`; it is not a substitute for the root instruction file.

## Files

- `config.toml` contains project-level Codex settings and custom agent role declarations. Codex loads this project configuration only when the repository is trusted.
- `agents/plan-reviewer.toml` defines the retained read-only Codex plan-reviewer role. The active `design-phase` skill uses the OpenCode free-model `plan-reviewer` as part of the panel.
- Project skills are stored in the sibling `.agents/skills/<skill-name>/SKILL.md` tree. The Codex workflow uses `auto-design` for manual kickoff, `design-phase` for DESIGN, and `impl-phase` in a separate task for host IMPL. The GitHub board skill uses the Codex-local CLI at `.codex/scripts/gh_board.py`; zcode and OpenCode keep their own copies in their harness directories.

The free-model review panel remains in the OpenCode container: Codex stages review inputs and invokes `.opencode/scripts/panel_review.sh`. The legacy `.zcode` and `.opencode` files are retained for their own workflows; Codex scripts live under `.codex` and Codex skills live under `.agents/skills/`.

Keep Codex-specific configuration here, portable workflow skills under `.agents/skills/`, and shared repository rules in the root `AGENTS.md`.
