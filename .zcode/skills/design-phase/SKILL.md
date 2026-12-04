---
name: design-phase
description: DESIGN phase on the host (zcode) in the host/container split topology — scout + issue-actuality check → concept gate A (auto) → spec + 7-reviewer panel → spec gate B (the user's main OK) → plan + plan-reviewer → plan gate C (auto), DoD = push to origin, board = the scripts/gh_board.py script living in memo itself, handoff to the container is «продолжаем траекторию #NNN». Use when the user writes «design #NNN», «продолжаем design», «вернулся #NNN», or asks for a spec/plan for an issue in a host session.
---

# DESIGN phase on the host (split host/container)

## 0. Topology and role

DESIGN (gates A/B/C — restructured 2026-09-18; board: `In Design` → `Ready to IMPL` + the gate field, §2) is this interactive zcode host session. IMPL (G3–G7) is the opencode container (@manager/@architect) — we do not go there. The session merges the manager+architect roles for DESIGN: talks to the user at the gates and dispatches subagents **one level deep** (the scout; the spec panel and the plan reviewer run in the container through the panel runner, §4/§5).

Only what is pushed/flipped crosses the seam (git + board). Workflow canon: `~/dev/superagents/docs/workflow/design-phase.md` (this phase) + `impl-phase.md`; migration plan: `~/dev/superagents/docs/plans/2026-09-05-host-design-container-impl-split-plan.md`.

## 1. Session start (ritual)

1. Card returned from IMPL? First `gh issue view N --comments` (read-only) — a comment is the input: re-run the affected gates, not everything from scratch.
2. Git pre-flight (in `~/dev/memo`): `git fetch origin && git status -sb`
   - behind → `git pull --ff-only`, continue;
   - **diverged (ahead+behind) → STOP**: show the user, reset nothing (precedent — passenger commit cc8bc52).
3. Board: `show all` (§7) → show the user the board; the trajectory is the user-set Priority field (Critical first, unset last).
4. The user picks an issue → `status N "In Design" imac` (third arg = the host field value; design runs on the iMac host — the field is the single ownership source for In IMPL/In Design cards). Guard: the issue must not sit in `In IMPL` — one issue lives in one phase at a time. Also grep the project memory index and `docs/specs/` for the issue number: an earlier design may exist locally (an unpushed spec) — resume it instead of re-running the whole cycle.
5. **Scout (pre-design recon) — by dispatch, not by hand.** Right after the issue is picked, dispatch built-in read-only subagents to gather facts (zcode — `Explore`, opencode — `explorer`; a cheap model is these agents' default). Default is **one**; wide scope (many subsystems / dependency issues) — several in parallel, one per zone, in a single Agent-tool message. The prompt: issue number, what the issue claims, what to verify against the live tree (dependencies, consumers, patterns) — plus an **actuality check**: is the gap the issue describes still there, claim-by-claim against live code and recently merged PRs.
   - Back comes a **compact fact sheet**: key files' structure/size vs the issue's claims; every claim confirmed/denied with `file:line`; dependency issues' state (open/closed + a one-line delta); consumer inventory; ready patterns to reuse; ending with the **actuality verdict**: `actual` / `partially stale` / `stale`.
   - **Stale-issue auto-close (2026-09-18, user decision):** verdict `stale` — every load-bearing claim of the issue contradicted by the live tree AND the described gap verifiably gone (already implemented or fully superseded; cite `file:line` and the PR/merge that closed it). The main session FIRST re-verifies 1–2 load-bearing claims itself against the code (scout reports err in paths — #287 lesson); confirmed → comment the evidence on the issue, `gh issue close N --reason "not planned"`, board card → `Not planned`, report in this session. A wrong close is one click to reopen. A doubtful verdict never closes: comment what is off and keep designing. `partially stale` → correct the stale claims in an issue comment and bake the corrections into the concept and spec; the issue body itself is not edited.
   - Until Gate A the main session reads **only scout reports** — as-is, no raw merging. No raw file bodies or grep dumps into its context (`gh issue view` on dependencies goes to the scout too). Rationale: the main session's context is expensive and lives the whole session (Gate A → Gate C); recon garbage in it is dead weight (issue #14: ~10 tool calls and a 577-line file read to produce a ~40-line concept).
   - A spot check during the Gate A dialogue (one grep / one file section) is fine by hand; bulk recon — scout only.
6. **Step-0 report + Gate A.** The design turn's first user-facing message opens with the **step-0 block** — the issue retold for a reader who has not opened it. Its FIRST LINE is the ZCode session title the user copies from here (the model cannot rename the session itself): issue number + a short plain-language phrase naming the essence, e.g. «296 лишний запрос отмененного поиска». Then: the issue as a user scenario (who does what, what changes for them — plain words, no jargon); the problem it solves. No keywords list — dropped 2026-10-08 by user decision (the title line replaced it). Then Gate A (§2): candidate approaches → auto-OK, or the divergence stop. There is no separate interactive question-by-question dialogue.

## 1.5 Session rules (talking to the user)

- A message ending in `?` is a question: answer in text, **no actions** (tools, commits, file edits). Exception: the answer needs data not in context — read-only gathering (read a file, `git log`), then an immediate text answer.
- **Report before answer**: a new message does not cancel an unread work result. First the result as a status block — a **markdown list**, one item per line (bold items on adjacent lines without blank lines collapse into a single rendered line; "Files changed" / "Evidence" items dropped 2026-09-18 by user decision, as in `~/.zcode/AGENTS.md`):
  - **Status:** `DONE | DONE_WITH_CONCERNS | BLOCKED | awaiting user OK`
  - **Open questions** or an explicit "OK to mark this done?"
  Then the answer to the new message. If no dispatches happened since the user's last message and nothing awaits their decision — say "no outstanding tasks" and answer immediately. Edits in the current turn — the final message must summarize them.

## 2. Gates (A and C auto by default; B always the user's; the card sits in `In Design` for the whole design — the `gate` field marks the pending ask; the only design flip is → `Ready to IMPL` at Gate C)

Restructured 2026-09-18 by user decision: the old interactive G1a brainstorm and the plan-approval G2 are replaced by auto gates; the panel-reviewed spec at Gate B is the main human gate. Board statuses (renamed by the user in the web UI the same day; the old `Spec OK (G1b)` option is deleted): `In Design` — ALL design work, gates A/B/C live here; `Ready to IMPL` — plan pushed, the IMPL start signal.

| Gate | Decides | User stop only when | After the gate |
|---|---|---|---|
| A — concept | what we build / deliberately do NOT (scope boundaries) | ≥2 concepts remain divergent after the filter below | auto-OK → the spec is written, no stop. Divergence stop → `gate N concept` |
| B — spec | the spec — after the panel's consolidated report and fixes | always — the user's OK is mandatory | `gate N none`; commit + **push** the spec; the card stays `In Design` |
| C — plan | the plan — after plan-reviewer | the plan forces a spec change | auto-OK: fixes folded in; commit + **push** the plan; card → `Ready to IMPL`. Stop → `gate N plan`. Gate C is the last point where the discussion may still return to Gate A |

### The gate field (board mechanics canonical in the github-board skill — here only the design session's duties)

- The design session writes only `concept` / `spec` / `plan`: set together with the stop message via `gh_board.py gate N <value>`, cleared the moment the user answers (`gate N none`); one writer — only the design session of that issue touches its gate value. Full field semantics (the one-value rule, `blocked` / `auto-retry` / `hang`, auto-clear when the card leaves In Design/In IMPL) — `.zcode/skills/github-board/SKILL.md`.
- Read–check–repair: on any session start and on return from IMPL, cross-check (status × gate) against git — the spec on main = Gate B passed, the plan on main = Gate C passed. On mismatch git wins: repair the gate/status and say so out loud.
- `gh_board.py status` matches option names exactly (`In Design`, `Ready to IMPL`); pickers match by prefix. Option lists are user-managed — agents never rename or add options (github-board rules, 2026-09-09 incident).

### Gate A divergence filter (run before any user stop)

1. Eliminate an approach that violates a rule the repo already fixes — name the rule (domain-rules, design-system, the layer invariant, board conventions).
2. Eliminate an approach that re-implements a mechanism the scout found in the live tree — reuse wins (precedent #257).
3. Approaches differing only in internals (file layout, naming, UI micro-layout, refactor shape) are one approach — auto-OK.
4. Approaches are **divergent** — the user picks — when they differ in any of: user-visible behavior; data model (tables, columns, migrations); API contract (endpoints, payloads, semantics); scope (one of them deliberately does NOT build part of the issue); reversibility (breaking or one-way change).
5. Never present more than three; merge near-identical ones first. In doubt — stop for the user: a wasted stop is cheaper than a silently wrong choice.

**Gate B message format** — plain words, no jargon, no unexplained abbreviations; self-contained (understandable without opening any file):
1. step-0 block (skip if already shown at Gate A);
2. chosen concept + why, briefly — stated even when auto-selected;
3. **Behavioral Delta**, from the spec (§3);
4. technical summary of the finished spec — what changes, where, how it is tested;
5. premises of the issue that the recon corrected (if any) — what differs from the issue text and why;
6. panel outcome in one line;
7. remaining assumptions as open questions;
8. spec path.

**Fast-track exception (docs/harness issues):** an issue touching only
documentation (`docs/`) or the harness (`.zcode/`/`.opencode/` — no app
code) may skip the container IMPL session entirely: Gates A/B unchanged,
Gate C collapsed — the spec carries a `## Verification` section (mechanical
checks) instead of a plan artifact. If a plan turns out to be needed (a
≥3-task decomposition or verification that needs design), the issue leaves
fast-track and is reclassified as a normal design: plan + Gate C →
`Ready to IMPL` → container IMPL (user decision 2026-10-07 — no plan inside
fast-track). The host session implements right after the gates; the spec
lands in the change PR; the card goes `PR (G7)` while the PR is open →
`In-main` on merge and never sits in `Ready to IMPL` or `In IMPL`; `Closes #N` belongs
in the PR description only; no handoff message. Full details:
superagents canon `docs/workflow/design-phase.md` §Fast-track (v3.10).

**Application-code fast-track (user decision 2026-12-04, applied to #673, #676+#678+#679, #685):**
fast-track is not docs/harness-only by definition — it may cover small application-code fixes when
ALL of: (1) small scope; (2) the spec is still written and panel-reviewed — Gate B stands, the
spec is never skipped; (3) the owner's explicit fast-track choice is recorded in the issue
(the «Fast-track — решение владельца» pattern). Anything bigger, or with an open behavior or
contract choice, is a normal design.

**A red-CI-job fix is verified on a separate trial PR** (user decision 2026-12-04): CI runs on
PR events only — pushes to `main` start nothing — so a fix for a red check cannot be proven by
pushing it to `main`; open a small trial PR carrying the fix and watch it green first.

## 3. Artifacts

- Spec: `docs/specs/YYYY-MM-DD-<feature>-design.md`. Must include a `## User Scenarios` section — 3–7 user tasks the feature enables, each mapping to an E2E test (anchors the plan's E2E-in-DoD rule; the completeness panelist checks it) — a `## Behavioral Delta` section — what changes for the user, before → after (written at spec time, so the panel reviews it and Gate B prints it) — and a `## Visual Compliance Checks` section (canon — next bullet). **Self-contained BEFORE the panel**: the panel does not read GH issues — the scope check against the issue is done by the main session itself, with findings baked into the spec text.
- **`## Visual Compliance Checks` canon (user decision 2026-10-08)** — mandatory in every new spec; the section's format and the N/A contract live HERE (single source: the gate's exit codes are canonized only in the header of `scripts/visual-compliance-check.sh`, everything else carries pointers to this canon). Visual or not is decided at design time and fixed in the spec, never at run time:
  - visual feature → a checklist of **verifiable items, not prose**: every item = a concrete UI element + a verifiable statement about it; canonical template `- [ ] <элемент интерфейса> — <проверяемое утверждение>`, optionally followed by the navigation hint `url="/absolute/path"` (when the checked screen is not the dev-server root); **at least one item carries a machine-usable hint** (`data-testid="…"`, `aria-label="…"`, UI text in double quotes «…») — and machine hints target **statically reachable** elements only (sub-bullet below); hint-less manual lines sit only next to a machine-hinted one;
    - canonical: `- [ ] поле телефона на форме входа — помечено data-testid="phone-input"`;
    - violation: a solid prose paragraph («Форма входа выглядит аккуратно, всё на месте») — prose is NOT a check item;
    - **machine hints are statically reachable only (2026-11-12, #576 gate seam; #593 rev.8 precedent):** a machine-usable hint must point at an element the VC runner reaches by URL navigation alone — the runner does not click, scroll, or open overlays. Items inside interactively opened surfaces (overlays, modals, drawers) are hint-less manual lines anchored next to a machine-hinted line on the host page (the #593 rev.8 pattern: 1 machine check on the loaded page + manual items for the overlay); full machine verification of such screens lives in the E2E suite (the spec's tests section references the scenario), not in the VC runner;
  - non-visual feature → the section's only content line is the N/A marker;
  - **N/A grammar:** the only content line, trimmed, equals `N/A` or `- N/A` — ASCII hyphen only, case-insensitive; the marker is N/A, never a dash (dash glyphs are recognized unreliably and silently turn the section into an ordinary checklist — panel decision, two reviewers independently). Prose paragraphs and horizontal rules do not cancel the marker; any other checklist line does. Counts under all three section names: `Visual Compliance Checks` / `UI Verification` / `Visual Checks`;
  - **self-check right after writing the section** (parse-only: no dev server, no Playwright, no dependencies): `node scripts/visual-compliance-parser.js <spec> /tmp/checks.json` → the JSON must show `applicable:true` + ≥1 check with a non-empty `targets`, or `applicable:false`; gate-level probe (both verdicts fire before any dependency/server/Playwright stage): `bash scripts/visual-compliance-check.sh <any-url> <spec> /tmp/vc-out mobile` → exit 0 «not applicable» (N/A) or exit 3 (section missing / empty / zero machine hints); exit 3 = a design hole — the card returns to `In Design`, the spec is fixed here, never patched from implementation;
  - fast-track without a spec is outside this contract; a spec fast-track nonetheless writes (docs/harness — non-UI by definition) carries the N/A marker.
- Fast-track specs additionally carry a `## Verification` section (mechanical checks instead of E2E — see §2 fast-track exception).
- Plan: `docs/plans/YYYY-MM-DD-<feature>-plan.md` per the writing-plans conventions (canon: `~/dev/superagents/.opencode/skills/writing-plans/SKILL.md`):
  - header: Goal / Architecture / Tech Stack; the behavioral delta lives in the spec's `## Behavioral Delta` (memo deviation from the writing-plans canon, 2026-09-18) — a plan task implements a User Scenario, it does not restate behavior;
  - every task anchor: `## Task N: <name>` + `### Classification: trivial|small|standard|large`; after commit, never renumber anchors;
  - classification uses objective criteria: >5 files touched or any full-suite verification → not below standard; a `large` task is invalid without a `### Dispatch:` layout;
  - every `large` task — and any `standard` task touching >5 files or needing full-suite verification — carries `### Dispatch:`: numbered executor-assigned subtasks (2–4 for standard, 3–5 for large), each `name — executor (@backend-coder / @frontend-coder / @tester / @docser) — verification`; full-suite verification appears ONLY on `@tester` lines; trivial/small tasks stay single-dispatch without the section;
  - every task carries `### Required Docs` (domain-rules for entities, design-system for UI);
  - a task implements a User Scenario (from the spec's `## User Scenarios`) → its DoD line: "E2E test for scenario N passes (RED-GREEN-REFACTOR)";
  - no placeholders ("TBD", "add validation" — that is a plan failure).
- Domain rules changed → `docs/domain-rules/` is committed together with the spec.

## 4. Panel (container runner — zen free models, D-flow since 2026-09-26)

1. Stage the inputs on the host and copy them into the container:
   ```bash
   mkdir -p /tmp/panel-<N>        # spec.md (+ prev-spec.md if a revision exists)
   docker exec opencode mkdir -p /root/workspace/panel-in
   docker cp /tmp/panel-<N> opencode:/root/workspace/panel-in/<run-id>
   ```
2. One dispatch runs the whole panel (run it in the background — a full panel takes up to ~25 min):
   `docker exec opencode bash /root/workspace/memo/.opencode/scripts/panel_review.sh <run-id> /root/workspace/panel-in/<run-id> spec-panel-completeness spec-panel-consistency spec-panel-feasibility spec-panel-simplicity spec-panel-best-practices spec-panel-security spec-panel-test-design`
   The script syncs the dedicated clean clone `/root/workspace/panel-memo` (never the IMPL clone), copies the inputs to `.panel-review/`, and launches the agents in parallel — each with its own ephemeral opencode server (fresh agent definitions; the long-running :4096 server is not involved and is never restarted). Models are zen free, baked in the repo's `.opencode/agents/spec-panel-*.md` (`mode: subagent`); per-agent timeout 25 min. The script prints one summary line per agent (rc / seconds / report path).
3. Fetch the reports: `docker cp opencode:/root/workspace/panel-out/<run-id> /tmp/panel-out-<run-id>` → read the `<agent>.md` files (per-agent stderr sits next to them).
4. Aggregation: dedupe identical findings → rank **BLOCKER > MAJOR > MINOR** → one consolidated report to the user for the fix decision. Before trusting a finding, verify it against the code — the panelists read the clean clone and err in paths (the #287 lesson).
5. Availability policy: a summary line `rc!=0` (124 = timeout, rate limit) or an empty report → **one** rerun of that agent alone (same script, only that agent as the argument); second failure → mark it `skipped` in the consolidated report, verdict on the rest. If the same model keeps failing, the `zen-model-watch` skill (`.zcode/skills/zen-model-watch/`) probes that single model and proposes a replacement — the swap itself lands only after the user's OK.
6. best-practices returned `Verdict: FAILED` (web research unavailable) → note it in the report and exclude it from the verdict — that is its designed refusal, not a crash.
7. The panel sees the repo at origin/main only (the script syncs the clean clone); uncommitted host-side state is invisible to it — keep the spec self-contained (§3).
8. Fallback: container unreachable → dispatch the 7 host agents `.zcode/agents/spec-panel-*.md` the pre-D-flow way; aggregation unchanged.
9. A killed panel run leaves an empty `/root/workspace/panel.lock` behind (the lock file survives the kill) — before a re-run, verify the file (content + mtime) and remove it.

## 5. Gate C — plan review (container runner)

Dispatch `plan-reviewer` through the same panel runner (§4): stage the plan + the spec it expands into an input dir (`plan.md`, `spec.md`), docker cp, then `docker exec opencode bash /root/workspace/memo/.opencode/scripts/panel_review.sh <run-id> /root/workspace/panel-in/<run-id> plan-reviewer`; fetch the report from `/root/workspace/panel-out/<run-id>/plan-reviewer.md`. Model: zen free big-pickle (baked in `.opencode/agents/plan-reviewer.md`). No spec-changing findings → Gate C auto-OK: fold the fixes into the plan text, commit + push, board → `Ready to IMPL` — no user stop. The closing report lists the plan's tasks, one line each, plus the spec/plan paths. Findings that change the spec (from the reviewer or from writing the plan itself) → STOP: `gate N plan`; what was found, why the spec changes, the proposed fix — the user decides; this is the last point where the discussion can still return to Gate A.

## 6. DESIGN session DoD (the seam contract)

- Only **git and the board** cross the seam. The session does NOT end holding local commits: every passed gate = commit + push to origin/main.
- **No closing keywords in direct-to-main commits.** Spec/plan/harness commit messages must NOT contain `Closes/Fixes/Resolves #N` — GitHub auto-closes the issue the moment the commit lands, though no IMPL has started (2026-09-14: #261 closed by a "Closes #261 on merge" phrase; #48 the same way). Write "to be closed by the IMPL PR" instead. The closing keyword belongs only in the IMPL PR description.
- **Issue bodies declare hard dependencies as a `depends-on: #N, #M` line** — empty for independent tasks; examples only inline in backticks, because any line-start `depends-on:` is parsed as a real declaration (`gh_board.py` `_open_deps`, both harness copies) and the auto-impl pipeline skips the card while a referenced issue is OPEN. The stub ships in the issue template `.github/ISSUE_TEMPLATE/issue.md`.
- **New issues are born attributed and placed**: add the `app:admin|app:web|app:ai` label (attribution for cross-app analysis); an issue belonging to a direction surface (web/ai) is attached as a GitHub sub-issue of its direction/epic umbrella issue (`gh api repos/{owner}/{repo}/issues/<parent>/sub_issues -F sub_issue_id=<db-id>`). Umbrella wrappers never enter the project — the board stays a pure execution queue. Release scope is a milestone; membership changes no board statuses.
- **All decisions are folded into the artifact texts**: review amendments, constraints like "#NNN strictly after #NNN — shared file" go into the spec/plan, not the chat. Git and the board carry no session context across the seam. This is the DESIGN DoD under Scratchpad Discipline v2: DESIGN writes zero scratchpad state, so the pushed spec/plan are the ONLY carrier — fold every decision and dependency in **before the phase closes**.
- After Gate C tell the user: «скажи менеджеру в opencode: продолжаем траекторию #NNN». The container needs nothing else.
- Does NOT cross the seam: `.opencode/scratchpad.md` (the container seeds its section at IMPL start — DESIGN itself writes nothing, v2), worktrees, env. The host **never writes or reads** the scratchpad — there are no container operations during the DESIGN phase at all.

## 7. Board — the design session's operations

Board mechanics are canonical in the **github-board skill** (`.zcode/skills/github-board/SKILL.md`): field semantics (Status / Priority / host / gate), the command list, script-only interaction, the user-only option-mutation rule, who-flips-what, the mirror rule. This session obeys it and keeps only its own duties:

- Claim: `status N "In Design" imac` (third arg = the host field value — the design runs on the iMac host).
- Stops and answers: `gate N concept|spec|plan` / `gate N none` (§2).
- The only design flip: `status N "Ready to IMPL"` at Gate C — fast-track goes straight to `In IMPL` instead (§2 fast-track exception).

## 8. Rules

- One issue = one phase at a time; the board is the guard. DESIGN on X + IMPL on Y in parallel — allowed.
- One DESIGN session = one issue.
- Parallel DESIGN sessions (different issues, different host sessions): simultaneous push → `git pull --rebase`. Shared-working-tree recipes (branch check before a commit, stash of a foreign dirty file, rescuing a misplaced commit) live in the repo `AGENTS.md`, section Harness seam.
- Flaky-test issue: before designing, run `git log --since=<issue creation date> -- <files>` — the closing fix may have merged the same evening.
- Ambiguous scope wording in an issue is resolved at Gate A as an explicit fork; never bake one's own reading in silently.
- Numbers quoted in a spec or plan are recounted by grep / `wc`, never copied by eye.
- Return from IMPL: the card goes to `In Design` + an issue comment — a broken spec restarts the design, a broken plan additionally sets `gate N plan` (decision needed); that is a new DESIGN session's starting point (§1.1).
- DESIGN-phase agents and skills live **in this repo**: `.zcode/agents/` + `.zcode/skills/` — `design-phase` (the phase protocol) and `brainstorming` (standalone explicit-invocation dialogue — «побрейнштормим»; since the 2026-09-18 gate restructure no design gate routes through it) (git = source of truth for the memo port). Superagents canon: bodies — `~/dev/superagents/.opencode/agents/`, reference seed of host ports — `~/dev/superagents/.zcode/agents/`; a canon change is ported by editing the files in `.zcode/agents/` (the port is marked in each file's header). Canon v3.4 (2026-09-06): panel `spec-review-*` → `spec-panel-*`; `spec-reviewer` split into `plan-reviewer` (G2, host) + `code-compliance-reviewer` (G5, container-only). Models: host agents point at the z.ai coding-plan account; container panel + plan-reviewer agents ride the built-in opencode zen provider (free tier — never part of the removed omniroute gateway), the rest of the container agents at `zai` (the omniroute gateway was removed for good, 2026-10-08).
