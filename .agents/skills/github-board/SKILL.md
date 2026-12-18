---
name: github-board
description: Manage GitHub Project board — check card statuses, pick the next card (priority-ordered), move issue status when starting/finishing work. Invoke whenever the board comes up — session start, the user pastes a board/issue link or picks an issue, workflow finishing.
---

For the active Codex workflow, the host DESIGN and IMPL tasks own their board flips. The legacy OpenCode container manager still owns board updates when its pipeline is explicitly run. Codex does not use or update the container scratchpad.

**Project identity:** comes from `docs/board/board_config.json` (format v1) — generated once by `board_bootstrap.py adopt` and committed as repo content. Never hand-set ids in the script: the script is byte-identical across repos, only the config is per-repo (the script resolves the repo root from its own path, so both copies read the same file).
**Script:** the canonical command path for Codex is `.zcode/scripts/gh_board.py`. The byte-identical `.opencode/scripts/gh_board.py` copy remains for the legacy container workflow; if the script changes, update both copies together as required by root `AGENTS.md`.
**Board shape** (statuses, fields, option order): `docs/board/board-etalon.md` — the declarative definition `board_bootstrap.py` creates boards from. Status/host/gate option ids are read live from the board at write time — the option list is user-managed in the web UI, never hardcode.

## Model

The board = the development trajectory (durable, cross-session). For Codex, the approved spec and plan plus the issue comment carry context between DESIGN and IMPL. The legacy container pipeline may also use its scratchpad.

- **Status** — lifecycle stage: `Hold → Backlog → In Design → Ready to IMPL → In IMPL → PR (G7) → In-main → deployed`; `Not planned` = closed without plans
- **Priority** — importance (Critical/High/Medium/Low). Both pick commands order status-eligible cards Critical > High > Medium > Low (unset last; ties by the older issue number) — priority never overrides status eligibility: a `Backlog` Critical card is not visible to `pick-next`, and a `Ready to IMPL` Low card loses only to other `Ready to IMPL` cards.
- **host** — which machine owns the card (single-select per the etalon: `imac` / `macbook` / `hk` / `gcp`). Single ownership source for `In IMPL` / `In Design` cards: stamped automatically on entering those statuses (host arg > `GH_BOARD_HOST` env > container label file), cleared automatically on leaving them — except the label survives `PR (G7)`: a card on CI stays visibly owned by its machine (and returns to it if CI is red) while occupying no IMPL slot; the label clears when the card leaves `PR (G7)`. Per-host budgets (`host_budgets` in `board_config.json`; etalon: imac 2, macbook 1, hk 1, gcp 1; default 1 for unknown hosts) count **`In IMPL` cards only** — design capacity is the one-design-at-a-time invariant, and an `In IMPL` card with an empty host blocks no one.
- **gate** — the pending-ask marker (`concept` / `spec` / `plan` / `blocked`): a design gate stop (concept = Gate A, spec = Gate B, plan = Gate C) or an IMPL blocker awaiting the user. Set via `gh_board.py gate N <value>`, cleared at the user's answer (`gate N none`) and automatically when the card leaves `In Design`/`In IMPL` via `status`; entering `PR (G7)` clears the gate but keeps the host. Empty = nothing awaits the user. Machine-stamped values (e.g. the hang monitor's `hang`) may also appear when that tooling is enabled. The option list itself is user-managed in the web UI.

Statuses are coarse positions; inside `In Design` the pending design gate is the **gate field** on the card, set at the stop and cleared at the user's answer. Empty gate + `In Design` = the agent is working, nothing awaits the user. The design card flips only once: `In Design` → `Ready to IMPL` at Gate C (fast-track skips `Ready to IMPL` entirely). Single exception: `In IMPL` flips at IMPL dispatch, before G3 evidence exists — a flip placed after the blocking dispatch lands hours late or never (see touchpoint below). (In Review and Staging / QA were removed — never used.)

| Status | Gate | Meaning | Set by |
|---|---|---|---|
| Hold | — | paused | user |
| Backlog | — | not in the trajectory | user |
| In Design | A/B/C | design in progress — gates live here; the gate field names the pending ask (concept pick / spec OK / plan forces a spec change) | DESIGN session |
| Ready to IMPL | C | Gate C passed (auto unless the plan forced a spec change): plan reviewed and pushed — the signal for IMPL start (plan-only start) | DESIGN session |
| In IMPL | G3 | IMPL started from the approved plan in a host Codex task; legacy container runs may also use this status | Codex IMPL task (host) |
| PR (G7) | G7 | finishing: PR open, CI/merge pending | Codex IMPL task or legacy container |
| In-main | — | merged to main | Codex IMPL task or legacy manager |
| deployed | — | released to production | user |
| Not planned | — | closed without plans (stale-issue auto-close lands here too) | DESIGN session / user |

## Pick protocol (token commands)

- `pick-next [host]` — the legacy auto-impl watcher's token: prints `NONE` or an issue number. Needs a resolved host (arg > `GH_BOARD_HOST` env > container label file; unresolved → error). Budget first: cards `In IMPL` on this host at `host_budgets[host]` → `NONE`. Candidates: OPEN issues at `Ready to IMPL`, priority order. Skips: cards whose auto-impl log comment's last entry is a fresh (≤ 1 h) CLAIM/BLOCKED, and cards whose body declares `depends-on: #N` with N still OPEN. Codex starts a user-selected issue directly and does not rely on the watcher.
- `pick-next-design` — the DESIGN kickoff token: prints an issue number or `NONE (reason)`. One design at a time: any card in `In Design` → `NONE (design slot busy: …)`. Candidates: OPEN `Backlog` cards, priority order, `depends-on` skips → `NONE (all Backlog cards blocked by depends-on)` when nothing is eligible.

## Commands

```bash
python3 .zcode/scripts/gh_board.py show 176                      # read one card: status, host, gate; `show all` = whole board as a table
python3 .zcode/scripts/gh_board.py pick-next imac                # legacy watcher token: NONE | <issue>
python3 .zcode/scripts/gh_board.py pick-next-design              # manual design kickoff: <issue> | NONE (reason)
python3 .zcode/scripts/gh_board.py status 176 "In IMPL" imac     # move a card and assign it to the host Codex task
python3 .zcode/scripts/gh_board.py host 176                      # read the card's host field (empty when unset)
python3 .zcode/scripts/gh_board.py gate 176 spec                 # pending-ask marker: concept|spec|plan|blocked; none clears; idempotent
python3 .zcode/scripts/gh_board.py auto-log 176 "BLOCKED …"      # legacy watcher/manager channel
python3 .zcode/scripts/gh_board.py auto-state 176                # last auto-impl log entry (diagnostics)
python3 .zcode/scripts/gh_board.py reconcile [host] [--dry-run]  # legacy watcher sweep; --dry-run prints the plan, mutates nothing
python3 .zcode/scripts/gh_board.py issue 176                     # standard issue view: state, labels, body (≤120 lines)
python3 .zcode/scripts/gh_board.py merged 176 177 "short title"  # legacy container scratchpad command; do not call from Codex
```

An issue is automatically added to the board on the first set/status call if it wasn't there.

## Fast-track (docs-only, not a command)

For a fully determined docs-only or harness-only fast-track, DESIGN may record the approved scope and verification notes in the issue instead of writing a spec and plan. Implementation still happens in a separate Codex task: `In Design → Ready to IMPL → In IMPL → PR (G7) → In-main`. Fast-track never means implementing in the DESIGN task. Use the root merge gate for every PR.

## Workflow touchpoints

| Moment | Action | Who |
|---|---|---|
| **Codex task start, no active workflow** | `show all` → board overview; the user's choice controls what starts | Codex task, on request |
| **Legacy auto-impl watcher loop (container)** | `reconcile <host>` → `pick-next <host>` → claim and dispatch a container run; available only when manually re-enabled | legacy container watcher |
| **Card status check (pre-flight, triage, "can X run in parallel?")** | `gh_board.py show N` (or `show all`) | Codex task |
| **Design kickoff** | user selects an issue, or explicitly asks for the next eligible card; `pick-next-design` → `status N "In Design" imac` | manual `auto-design` / DESIGN task |
| **User picked a task** | `status N "In Design" imac` | Codex DESIGN task |
| **Design stop / gate passed (A/B/C)** | stop → `gate N concept\|spec\|plan`; user answered → `gate N none`; Gate C passed → `status N "Ready to IMPL"` (the flip clears the gate and the host automatically) | whoever runs DESIGN |
| **New issue created (gh issue create)** | add the card in the same breath: `status N "Backlog"` — the user tracks work in the project board and does not see card-less issues. Deadline lives in the issue body (reason + risk) AND the card's Target date field — GitHub reminds no one about dates (2026-12-04). No new milestone for a single issue; assigning an existing wave milestone is fine — if milestone ownership is not obvious from the conversation context, ask the owner (offering a recommendation) instead of leaving the card milestone-less silently | Codex task that creates the issue |
| **IMPL entry: user starts a separate Codex task for #N, card at `Ready to IMPL`** | verify the approved artifacts on `origin/main` → `status N "In IMPL" imac` → create/reuse the task-owned worktree and implement | Codex IMPL task, host |
| **IMPL blocked: spec/plan invalid (return path)** | Codex reports the mismatch → user decides → issue comment + `status N "In Design" imac`; a broken plan additionally sets `gate N plan` so a new DESIGN task resumes at Gate C. Keep or discard the task worktree only by user decision | Codex IMPL task, after user decision |
| **Finishing: PR created** | set `PR (G7)`, then follow root `AGENTS.md` green-CI-only watch and merge gate | Codex IMPL task, host |
| **Workflow finished, PR merged** | set `In-main`; confirm the issue closed; do not call the legacy container `merged` scratchpad command | Codex IMPL task, host |

## Rules

- ALL board interaction — reads AND writes — goes through this script only. NEVER hand-write `gh api graphql` against the project: reads waste calls and have historically gone wrong (wrong owner type, nonexistent fields), and field-definition mutations destroy data. Exception: `board_bootstrap.py` is the rollout-time board writer (create/link/seed during repo setup only); everyday board writes remain exclusively this script's.
- Changing the Status or gate option list (adding/renaming options) is **user-only, via the GitHub web UI**. The agent never runs `updateProjectV2Field`: the mutation replaces the whole option list and detaches every card's value (2026-09-09: 65/69 cards lost Status this way). Need a new status → ask the user to add it in the web UI.
- Project identity (`docs/board/board_config.json`) is written only by `board_bootstrap.py adopt` — never hand-edit the config, never bake ids into the script.
- Every new issue gets its board card (Status=Backlog) immediately at creation — the board mirrors ALL open issues; an off-board issue is invisible to the user.
- Don't move Status on every micro-task — only when the whole task's stage changes.
- Declare hard dependencies in the issue body as a `depends-on: #N, #M` line — the pickers skip a card while a referenced issue is OPEN. Examples only inline in backticks: any line-start `depends-on:` is parsed as a real declaration.
- The legacy auto-impl watcher sweeps stale cards when enabled. Do not enable it from a Codex task: its session-liveness check is OpenCode-specific and can misclassify a Codex-owned `In IMPL` card. `reconcile --dry-run` remains available for deliberate diagnostics.
- Fast-track fixes without an issue: do NOT create an issue or a board card — don't touch the board. A PR is still required (green-CI merge gate). Fast-track on an existing issue uses the separate Codex IMPL task and the normal board lifecycle.
