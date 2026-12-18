---
name: auto-design
description: Manually start one Memo DESIGN cycle from a selected GitHub issue or the next eligible board card. This is an interactive Codex skill; it does not create or run a schedule.
---

# Manual DESIGN kickoff

Use this skill only when the user asks to start the next design cycle or gives an issue to design. It replaces the old scheduled watcher entry point; no automation is created, edited, or invoked.

1. If the user gave an issue number, use that issue. Otherwise run `python3 .zcode/scripts/gh_board.py pick-next-design` and report the reason if it returns `NONE`. Do not choose a different card when a design slot is already occupied.
2. Follow the pre-flight and board-claim steps in `$design-phase`. Claim the selected card as `In Design` with host `imac`.
3. Continue the issue through `$design-phase` until its next required user gate or the design handoff is ready.
4. Keep this to one issue per invocation. End at the normal design stop; implementation belongs in a separate Codex task using `$impl-phase`.
