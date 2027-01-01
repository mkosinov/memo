---
name: impl-phase
description: Implement one approved Memo issue plan in a host Codex task, then prepare its PR and follow the green-CI merge gate. Use when the user says to start or resume IMPL for an issue.
---

# Memo implementation in Codex

This skill owns IMPL on the host in its own Codex task. The preceding DESIGN task is complete; OpenCode is not an implementation runtime.

## Start and ownership

1. Read the root `AGENTS.md` and `$github-board`. Run `git fetch origin && git status -sb`. Do not reset, rebase, or overwrite unrelated work. Prefer the task's isolated Codex worktree; never implement in the user's shared dirty checkout.
2. Read the GitHub issue, board card, approved spec, and approved plan from `origin/main`. Confirm the issue is open, the card is `Ready to IMPL`, the gate is empty, and each required artifact is committed. If an issue is already `In IMPL`, resume only when this Codex task clearly owns its existing worktree/branch; otherwise stop and report the owner conflict.
3. Claim the card before implementation: `python3 .codex/scripts/gh_board.py status N "In IMPL" imac`; read it back with `show N`. Never start or re-enable the OpenCode auto-IMPL watcher from this task.
4. Create or reuse a task-owned worktree and a branch prefixed `codex/`. Check `git branch --show-current` before each commit, as required by `AGENTS.md`.

## Implement

- Follow the approved plan task order, required docs, and definitions of done. Keep one issue per IMPL task.
- Use the approved spec as the behavior contract. If it is incomplete, conflicts with the plan, or requires a new behavior/API/data/security decision, stop implementation. Record the evidence on the issue, return the card to `In Design`, set `gate N plan` when the plan needs correction, and wait for the user's direction.
- Run only verification required by the approved plan and the user's request. Do not add scope or skip a required check silently.
- Keep implementation notes and review findings in the worktree and PR; the design spec and plan are the cross-session context, not the previous chat.

## PR and completion

1. Push the implementation branch and create a PR with the issue-closing keyword in the PR body. Immediately move the card to `PR (G7)`.
2. Follow the root merge gate: wait for `gh pr checks --watch` to exit 0, including every e2e shard. On failure, inspect the failing job logs, reproduce or isolate the cause, fix it on the PR branch, push, and watch again. For flaky tests, identify the race, shared state, timing assumption, or unstable dependency and make the test deterministic. Verify the fix with repeated targeted runs and the full CI gate. Do not mask failures with retries, skips, or relaxed assertions. Report and stop only when a concrete blocker requires a user decision or prevents a safe fix. Never use `gh pr merge --auto`.
3. Only after green checks, merge with `gh pr merge <PR> --squash --delete-branch`. Then move the card to `In-main` and confirm the issue is closed. Do not call the container-side `merged` command; it updates OpenCode scratchpad state.
4. Report the PR, merge/CI result, verification performed, and any remaining user action. Do not delete or discard a worktree with unresolved changes.
