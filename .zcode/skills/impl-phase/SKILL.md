---
name: impl-phase
description: IMPL phase on the host (zcode) — implement one approved Memo issue plan in this zcode session guard-first against the container auto-impl watcher, claim the board card, work in an isolated worktree, execute the plan's Dispatch blocks via general-purpose subagents, open the PR with the closing keyword, follow the green-CI merge gate to In-main. Use when the user says «делаем impl #NNN», «impl #NNN», «продолжаем impl» or asks to start or resume IMPL for an issue in a host session.
---

# Memo implementation in zcode

This skill owns IMPL in this interactive zcode session — one issue per session. The preceding DESIGN is done: the approved spec and plan are on `origin/main`, the card is `Ready to IMPL`. The container is not an implementation runtime: all code is written here; the only delegation is subagent dispatch (§ Implement).

## Start and ownership

1. Read the root `AGENTS.md` and `.zcode/skills/github-board/SKILL.md`. Git pre-flight: `git fetch origin && git status -sb`. Do not reset, rebase, or overwrite unrelated work; shared-checkout recipes (branch check before every commit, stash of a foreign dirty file) live in `AGENTS.md`, section Harness seam.
2. **Auto-impl watcher guard (before claiming):** the container's `auto_impl_watch.sh` grabs `Ready to IMPL` cards into container IMPL sessions and races this one — but ONLY when its enable-flag file exists (the script checks `/root/.local/state/opencode/auto-impl.enabled` at the top of every cycle; a running process without the flag is a sleeping no-op that grabs nothing). Check the flag, not the process: `docker exec opencode sh -c 'test -f /root/.local/state/opencode/auto-impl.enabled && echo ENABLED || echo DISABLED'`. On DISABLED — no blocker, proceed. On ENABLED, never disable it yourself (process-safety rule) — report it and ask the user to disable the flag (`docker exec opencode rm -f /root/.local/state/opencode/auto-impl.enabled`), and continue only once it is disabled. Never start or re-enable the watcher or its flag from this session.
3. Read the GitHub issue, board card, approved spec, and approved plan from `origin/main`. Confirm: the issue is open, the card is `Ready to IMPL`, the gate field is empty, and each artifact is committed. If the card is already `In IMPL`, resume only when this session clearly owns its existing worktree/branch; otherwise stop and report the owner conflict.
4. Claim the card before implementation: `python3 .zcode/scripts/gh_board.py status N "In IMPL" imac`; read it back with `show N`.
5. Create a task-owned worktree on a branch prefixed `zcode/`: `git branch zcode/<slug> origin/main`, then `bash .opencode/scripts/create-worktree.sh zcode/<slug>` from a repo checkout (provisions env files, node_modules, `backend/.venv`; `.worktrees/` is gitignored). Never implement in the user's shared dirty checkout. All implementation work and commits happen in the worktree; run `git branch --show-current` before every commit (AGENTS.md).

## Implement

- Follow the approved plan task order, Required Docs, and definitions of done. Keep one issue per IMPL session.
- The plan's `### Dispatch:` blocks are the execution units. Each numbered line becomes one `general-purpose` subagent dispatch (one level deep — a subagent never spawns agents): the prompt carries that line's brief, the task's Required Docs paths, the DoD, and the worktree path; subagents return compact facts (paths, counts, results), not file dumps. Mapping: `@executor backend` / `@executor frontend` → code executors; `@tester` owns every full-suite verification; `@impl-host` steps (merge gate, board flips) are this session's own work, never dispatched. Tasks without a Dispatch section (trivial/small) are implemented in-session or in one dispatch, whichever keeps the diff reviewable.
- Subagent spawn can fail on the z.ai quota ("exceed quota limit") — pause and retry; never move implementation into the container as a fallback.
- Use the approved spec as the behavior contract. If it is incomplete, conflicts with the plan, or requires a new behavior/API/data/security decision, stop implementation. Record the evidence on the issue, return the card to `In Design`, set `gate N plan` when the plan needs correction, and wait for the user's direction.
- Run only verification required by the approved plan and the user's request; do not add scope or skip a required check silently. When the plan requires the spec's visual checklist, parse and run it per its canon (`scripts/visual-compliance-parser.js`, `scripts/visual-compliance-check.sh`).
- Keep implementation notes and review findings in the worktree and PR; the spec and plan on main are the cross-session context, not the previous chat.

## PR and completion

1. Push the implementation branch and create a PR with the issue-closing keyword (`Closes #N`) in the PR body — closing keywords never appear in direct commits. Immediately move the card to `PR (G7)`.
2. Follow the root merge gate exactly: `gh pr checks --watch` blocks until every check concludes, including both e2e shards; merge only on its exit 0. Red CI means stop and report. Never use `gh pr merge --auto`.
3. Only after green checks, merge with `gh pr merge <PR> --squash --delete-branch`. Then `python3 .zcode/scripts/gh_board.py status N "In-main"` — the board auto-close closes the issue; confirm it. Never call container-side commands — this session owns no opencode scratchpad state.
4. Report the PR, merge/CI result, verification performed, and any remaining user action. Do not delete or discard a worktree with unresolved changes.
