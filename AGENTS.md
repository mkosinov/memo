# memo — repo rules for coding agents

Non-obvious conventions a fresh session must know. Keep short; details live in the files referenced below.

## Git: Merge Gate (user decision 2026-09-27, after PR #399)

- **Green CI is the ONLY merge trigger to `main`.** `gh pr checks --watch` blocks until every check concludes (incl. both e2e shards) — merge only on its exit 0, with `gh pr merge <PR> --squash --delete-branch`. Red CI → no merge, report and stop.
- **`gh pr merge --auto` is BANNED** in any harness file, agent, workflow, or ad-hoc command. This repo has NO branch protection and `allow_auto_merge=false`; gh's `--auto` falls back to an instant direct merge when the PR is immediately mergeable (a CLEAN merge-state status — non-required checks don't block), so `--auto` bypasses CI entirely. Incident: PR #399 (fast-track #384) landed on main 10 s after PR creation, 17 min before CI finished.
- In the container pipeline the CI-watch + merge dispatch is owned by **@manager** (re-dispatch of `finishing-a-development-branch` Step 5.5 after the card flips to `PR (G7)`); the architect returns right after `gh pr create` and must not watch CI.
- **Branch hygiene (user decision 2026-12-19):** an abandoned issue — closed as `Not planned` — gets its head branch deleted in the same breath (`git push origin --delete <branch>`; check for a local copy too). Closing a PR alone is NOT a trigger: a PR closure can be temporary with a follow-up PR coming, so its branch stays. Merged PRs delete their branch via the `--delete-branch` in the gate above.

## Harness seam

- Board management only via the harness-local CLI: Codex uses `.codex/scripts/gh_board.py`, zcode uses `.zcode/scripts/gh_board.py`, and OpenCode uses `.opencode/scripts/gh_board.py`. Keep the copies behaviorally aligned, but never invoke another harness's copy. Every new issue gets its board card in the same breath: `python3 .codex/scripts/gh_board.py status N "Backlog"` right after `gh issue create` in Codex — the board mirrors ALL open issues; containers (issues with sub-issues) get Hold instead. The reconcile mirror sweep is the safety net, not a license to skip.
- On the "Memo Project" board GitHub's built-in "Auto-close issue" workflow is ON: moving an OPEN issue's card to `In-main` closes the issue. Never park an issue that must stay open in `In-main` — keep it in its working status.
- Codex repo setup: this root `AGENTS.md` is the durable instruction file; project settings and custom agent roles live in `.codex/config.toml`, and Codex skills live in `.agents/skills/<name>/SKILL.md`.
- Harness files (skills, agents, scripts) are English; specs, plans, and domain rules are Russian.
- Active Codex workflow: `.agents/skills/auto-design` (manual queue kickoff), `design-phase`, `impl-phase`, `brainstorming`, `github-board`, and `zen-model-watch`. DESIGN ends after its approved artifacts; IMPL starts in a separate host task — a Codex task via `.agents/skills/impl-phase/` or a zcode session via `.zcode/skills/impl-phase/` (same protocol, zcode subagent dispatches, `zcode/` branch prefix). OpenCode is used by this workflow only to run the free-model review panel through `.opencode/scripts/panel_review.sh` and its `spec-panel-*` / `plan-reviewer` agents.
- Legacy `.zcode` and non-panel OpenCode harness files remain in place for compatibility and manual recovery. Do not delete or bulk-rewrite them as part of the Codex migration. Each harness keeps its own board CLI copy under its own directory: `.codex/scripts/gh_board.py`, `.zcode/scripts/gh_board.py`, and `.opencode/scripts/gh_board.py`.
- Machine visual-compliance hints carry UI text in straight double quotes only (`"..."`); the parser (`scripts/visual-compliance-parser.js`) does not recognize «guillemets».
- Shared working tree (the user switches branches in the same checkout): run `git branch --show-current` before every commit. A commit that landed on a foreign branch: `git reset --soft HEAD~1` + `git push origin <sha>:refs/heads/<intended-branch>`. A foreign dirty file blocking `git pull --rebase`: `git stash push -- <file>` → rebase → push → `git stash pop`.
- CI: the full test run is triggered by the PR event only; pushes and merges to `main` run no tests — by design, not a gap (do not propose a push trigger).
- After any opencode container stop or restart, check the tail of `auto-impl-watch.log` for a fresh start line and restart the script with the start command from its header if there is none — pty watchers of live sessions do not wake it.
- `backend/.env.dev` is git-tracked (unlike `.env`, `.env.local`, `.env.production` — those are ignored): `git reset --hard` wipes manual edits to it.
