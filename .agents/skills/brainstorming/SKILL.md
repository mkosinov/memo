---
name: brainstorming
description: Brainstorm an idea into an approved concept through clarification, divergent exploration, and comparison of approaches. Use only when the user explicitly asks to brainstorm; it does not design specs or implement code.
---

# Brainstorming: idea to concept

This is a dialogue skill. Phase orchestration, specs, reviewer panel, plans, board updates, and implementation belong to the separate `design-phase` and `impl-phase` skills.

## Contract

- Input: an idea or issue. Gather relevant files, docs, and recent changes compactly.
- Output: an approved concept describing what to build and what to leave out, plus 3–7 user scenarios that can map to E2E tests.
- Do not write a spec, plan, or implementation.
- Do not auto-trigger this skill from an ordinary task description; use it only when the user explicitly asks to brainstorm.

## Process

1. **Clarify the goal.** Ask one concise question per turn, preferably with a small set of choices. Establish purpose, constraints, and success criteria. If the idea includes independent subsystems, flag decomposition before interrogating details.
2. **Reframe.** Offer 2–3 alternative statements of the problem, including whether the stated problem is the one worth solving. Let the user choose.
3. **Sweep ideas without judging them.** Generate a broad set of directions for the chosen problem. Include one deliberately unconstrained idea. Park feasibility and YAGNI judgments until convergence.
4. **Converge.** Apply actual constraints, YAGNI, and reuse. Reduce the sweep to 2–3 workable approaches and say briefly what was discarded and why.
5. **Compare.** Present the approaches with trade-offs and a recommendation, based on the sweep.
6. **Present the concept.** Cover architecture, components, data flows, error handling, testing, scope boundaries, and 3–7 user scenarios. Keep detail proportional to the idea.
7. **Stop for explicit approval.** Once approved, stop. The user can hand the concept to `$design-phase` in a separate design task.

## Principles

- Defer criticism during the idea sweep; apply it fully during convergence.
- Let the obvious solution earn its place through comparison.
- Explore enough alternatives for the scope, but do not keep directions that lack a concrete need.
- Return to clarification when the concept or success criteria do not add up.
