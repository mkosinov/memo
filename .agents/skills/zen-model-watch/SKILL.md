---
name: zen-model-watch
description: Manually inspect free OpenCode Zen models used by Memo's spec review panel and propose reviewer model changes. Use when asked to check a model, investigate an empty panel report, or update the panel mapping; this skill does not schedule checks.
---

# Free-model maintenance for the Memo review panel

The seven `spec-panel-*` roles and `plan-reviewer` run in the OpenCode container on the built-in Zen free tier. This skill maintains that panel while the host DESIGN and IMPL workflow runs in Codex.

## Probe tool and constraints

Use `~/dev/opencode/helpers/check-zen-models.py` from the host:

- Default mode enumerates free models, probes serially, and compares with `~/.zcode/state/zen-free-models.json`.
- `--model opencode/<id>` diagnoses one model without changing the catalog snapshot.
- `--no-probe` compares the catalog without making model calls.

The probe must run inside the Memo panel clone at `/root/workspace/panel-memo`; the container's default agent is `manager` and other working directories fail. Probes are serial because parallel bursts trigger free-tier limits. The minimal `model-probe` agent must retain its `model:` field; the command overrides it for each probe.

## Inspect and propose

Read the current reviewer-to-model mapping from `origin/main`, not from memory:

```bash
for a in plan-reviewer spec-panel-best-practices spec-panel-completeness spec-panel-consistency spec-panel-feasibility spec-panel-security spec-panel-simplicity spec-panel-test-design; do
  printf '%s: ' "$a"
  git -C ~/dev/memo show "origin/main:.opencode/agents/$a.md" | grep '^model:'
done
```

Only treat probe-verified live models as available. Keep a role's model unless it failed or the user asked for a change. Prefer distinct model families when the pool supports it; consider context limit, probe latency, family lineage, and the user's feedback. A model that returned empty or unusable reports twice is deprioritized.

Before editing anything, present a table in the user's language: role, current model and status, proposed model, and a concise reason. List spare models and explain that probes check availability, not review quality. Stop and wait for the user's explicit approval.

## Apply after approval

Update the matching `model:` lines in the canon under `~/dev/superagents/.opencode/agents/` when that canon exists, then update the corresponding files in this repo's `.opencode/agents/`. Do not modify the OpenCode global config or any implementation agents. Follow the repository's root `AGENTS.md` branch, PR, and green-CI rules; do not push a harness change directly to `main`.

## One failed reviewer during DESIGN

If a panel report is empty or unusable, follow the panel's one-retry policy first. Probe only the suspect model with `--model`. If it is alive, report a transient failure. If it is dead or fails, identify the affected roles and propose a mapping change as above; do not apply it without approval.
