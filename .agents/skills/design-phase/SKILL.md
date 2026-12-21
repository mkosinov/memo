---
name: design-phase
description: Design a Memo GitHub issue in a Codex task, from repository reconnaissance through a reviewed specification and implementation plan. Use when the user selects an issue for design or asks to resume its design; application implementation happens in a separate Codex task.
metadata:
  short-description: Design Memo issues in Codex
---

# Memo issue design

Produce the approved, self-contained implementation brief. This skill owns DESIGN only; never implement application changes or hand implementation to OpenCode.

## Tools and boundaries

- Use `python3 .zcode/scripts/gh_board.py` for every board read or write. Never issue handwritten GraphQL for the project board.
- OpenCode is used only for the free-model review panel. Follow [reviewer-panel.md](references/reviewer-panel.md); if the container or panel runner is unavailable, stop and report it rather than switching reviewer runtimes.
- DESIGN may write specs, plans, and necessary domain-rule updates. Specs, plans, and domain rules are in Russian; harness files are in English.
- The STANDARD board flow is `Backlog → In Design → Ready to IMPL`; docs/harness FAST-TRACK goes from `In Design` to `PR (G7)`. Use host `imac` while this Codex task owns DESIGN. One issue occupies one phase at a time.
- For a STANDARD design, approved specs, plans, and domain rules are committed and pushed directly to `origin/main` at their gates. Do not open a PR or run CI for these DESIGN artifacts. The green-CI merge gate applies when a PR is actually created for implementation or a docs/harness fast-track change. The Tests workflow runs on every PR, including docs-only PRs, but not on pushes to `main`.

## Start

1. Run `git fetch origin && git status -sb`. If behind, use `git pull --ff-only`; if diverged, stop and report. Never reset, rebase, or overwrite pre-existing work.
2. Read the selected issue, open dependencies, and board card. Confirm the issue is open, eligible, and not already `In IMPL`.
3. Claim it with `python3 .zcode/scripts/gh_board.py status N "In Design" imac`; read it back with `show N`. At a user stop set `gate N concept|spec|plan`; after the user's answer clear it with `gate N none`. Do not change priority.
4. Dispatch one read-only Codex `explorer` subagent for pre-design reconnaissance. Request a compact fact sheet with `file:line` evidence, actual consumers, reusable patterns, dependency status, and an actuality verdict: `actual`, `partially stale`, or `stale`. For broad work, split independent areas across no more than three scouts. Keep raw implementation output out of the parent context until the report identifies what needs a spot check.

If the scout says `stale`, independently recheck one or two load-bearing claims. Close as not planned only when every essential claim is contradicted and the gap is verifiably gone; add evidence to the issue and set the board to `Not planned`. If any doubt remains, do not close it. For `partially stale`, correct the premise in an issue comment and carry that correction into the design.

## Gate A: concept and scope

Start the design report with `#N <plain-language essence>`, then restate the issue as a user scenario and name the problem it solves. Avoid unexplained repository jargon.

Identify viable concepts and their boundaries. Remove concepts that violate established product rules or duplicate a live mechanism. Treat differences limited to naming, layout, or internal refactoring as one concept. Use **STANDARD** when behavior, data model, API, security, migration, or testing decisions remain. Use **FAST-TRACK** only for fully determined mechanical work.

Proceed without stopping when one concept clearly follows from the issue and repository evidence. Stop with `gate N concept` when options differ in user-visible behavior, data model, API contract, scope, or reversibility. Present at most three choices with trade-offs and a recommendation.

## STANDARD: specification and Gate B

Write `docs/specs/YYYY-MM-DD-<feature>-design.md` in Russian. It must stand alone; panel reviewers receive the artifact, not the GitHub issue. Include:

- Context and corrected issue premises.
- Chosen concept, explicit boundaries, invariants, and data/API/security contracts.
- `## User Scenarios`: 3–7 user tasks, each mapped to a named E2E scenario.
- `## Behavioral Delta`: plain-language before → after behavior.
- Migration, failure, rollback, and compatibility behavior when relevant.
- `## Tests`: contract, regression, and end-to-end coverage for every scenario.
- `## Visual Compliance Checks`: verifiable checklist items for UI work. For non-visual work the only checklist content is `N/A` or `- N/A` (ASCII hyphen). At least one visual item must have a machine-usable hint on a statically reachable element. Parse-check with `node scripts/visual-compliance-parser.js <spec> /tmp/vc-checks.json`.

Update affected `docs/domain-rules/` in the same design change. Check every issue acceptance criterion against the spec before review.

### Gate B: spec review and user approval

Run the seven-perspective spec panel through the OpenCode container as described in [reviewer-panel.md](references/reviewer-panel.md). Deduplicate and rank findings `BLOCKER > MAJOR > MINOR`; verify each finding against the repository before changing the spec. Retry a failed or empty reviewer once, then mark it skipped and disclose the gap. A `Verdict: FAILED` from best-practices due to unavailable web research is its designed refusal and is excluded from the panel verdict.

Gate B is always a user stop. Present a self-contained summary in Russian: user scenario, chosen concept and why, behavioral delta, scope and migration, test coverage, material recon corrections, panel result, remaining assumptions, and spec path. Set `gate N spec`. Do not commit or push the spec before explicit approval.

After approval, clear the gate. Before each commit, check `git branch --show-current`. Commit and push the approved spec plus domain-rule changes directly to `origin/main`, without a PR. Do not put `Closes`, `Fixes`, or `Resolves #N` in a design commit; the implementation PR owns issue closure.

## Plan and Gate C

After Gate B, write `docs/plans/YYYY-MM-DD-<feature>-plan.md` in Russian. Use a Goal / Architecture / Tech Stack header; do not restate the spec's Behavioral Delta. Every task must map to a User Scenario, have a stable `## Task N: ...` anchor, a `trivial|small|standard|large` classification, `Required Docs`, and a concrete definition of done. No placeholders. More than five files or full-suite verification means at least standard. Large tasks, and standard tasks touching more than five files or needing full-suite verification, carry a `### Dispatch:` section with numbered executor-assigned subtasks (2–4 for standard / 3–5 for large); put full-suite verification only on `@tester` lines.

Review the spec and plan together through the OpenCode `plan-reviewer` using [reviewer-panel.md](references/reviewer-panel.md). Fold in plan-only corrections. If review or planning requires a spec change, set `gate N plan`, explain the issue and proposed correction, and wait for the user. Otherwise, check the branch before committing, push the plan directly to `origin/main` without a PR, clear the gate, and move the board to `Ready to IMPL`.

End DESIGN with a compact task list, spec and plan paths, and a copyable handoff prompt for a **new Codex task**:

> Start IMPL for #N with `$impl-phase`. Approved spec: <path>. Approved plan: <path>.

For STANDARD, do not start application IMPL in this task and do not ask an OpenCode manager to continue.

## FAST-TRACK

For a docs-only or harness-only issue with no application code, recommend FAST-TRACK and use it when the user opts in. Keep Gate A and the spec panel plus user approval at Gate B. Put the implementation order and mechanical checks in a `## Verification` section of the spec; use `N/A` for Visual Compliance Checks. No plan is needed unless the change has at least three independent tasks or verification itself needs design; then return to STANDARD and its plan/IMPL handoff.

After Gate B, implement the approved docs/harness change in this DESIGN task. Commit the spec with that change in one PR; move the card to `PR (G7)`, not `Ready to IMPL`. The PR body closes the issue, and the card moves to `In-main` only after the green-CI merge gate. Never use `gh pr merge --auto`. A red-CI-job fix is verified on a separate trial PR because pushes and merges to `main` do not run tests.

## Completion

- Every passed STANDARD design gate is recorded in artifacts pushed directly to `origin/main`; FAST-TRACK docs/harness changes land through their own implementation PR. The board and those artifacts are the durable handoff; chat context is not.
- Never silently expand scope or resolve a new user-visible, data-model, API, or security choice during planning. Return to Gate A or stop at Gate C as appropriate.
- The issue-closing keyword belongs only in the eventual implementation PR, never in design artifacts or commits.
