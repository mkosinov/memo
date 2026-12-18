# OpenCode reviewer panel

The Codex DESIGN task uses OpenCode only to run the existing free-model reviewer panel in the container. Do not start implementation agents or use the container's auto-IMPL watcher.

## Spec panel

1. Stage the reviewed documents on the host. For a first review, provide `spec.md`; for a revision, also provide `prev-spec.md`.

   ```bash
   mkdir -p /tmp/panel-<N>
   cp docs/specs/<spec-file>.md /tmp/panel-<N>/spec.md
   # For a revision, copy the previous approved spec to prev-spec.md.
   docker exec opencode mkdir -p /root/workspace/panel-in
   docker cp /tmp/panel-<N> opencode:/root/workspace/panel-in/<run-id>
   ```

2. Run the seven reviewers through the container runner:

   ```bash
   docker exec opencode bash /root/workspace/memo/.opencode/scripts/panel_review.sh <run-id> /root/workspace/panel-in/<run-id> spec-panel-completeness spec-panel-consistency spec-panel-feasibility spec-panel-simplicity spec-panel-best-practices spec-panel-security spec-panel-test-design
   ```

   The runner syncs a dedicated clean clone, copies only the staged input documents into its review directory, and launches the reviewer agents in parallel. Each agent has a hard timeout (default 25 minutes). Do not restart the long-running OpenCode web server.

3. Fetch and inspect the reports:

   ```bash
   docker cp opencode:/root/workspace/panel-out/<run-id> /tmp/panel-out-<run-id>
   ```

   Require a successful exit and a report of at least 300 bytes per reviewer. Rerun a failed or empty reviewer once, by itself. After a second failure, mark it skipped and disclose that in the consolidated result. The best-practices agent's `Verdict: FAILED` when web research is unavailable is an intentional refusal, not a crash; exclude it from the verdict.

4. Aggregate duplicate findings, rank `BLOCKER > MAJOR > MINOR`, and verify every finding against the live host checkout before editing the spec. The clean panel clone reflects `origin/main`; the staged inputs are the only review subjects, and unpushed code changes are not visible to reviewers.

## Plan review

Stage both `plan.md` and the approved `spec.md` in the input directory, then run:

```bash
docker exec opencode bash /root/workspace/memo/.opencode/scripts/panel_review.sh <run-id> /root/workspace/panel-in/<run-id> plan-reviewer
docker cp opencode:/root/workspace/panel-out/<run-id> /tmp/panel-out-<run-id>
```

Review `plan-reviewer.md` against the approved spec and live host checkout. If the container is unavailable or a reviewer fails twice, report the gap and stop at the current design gate. Do not fall back to the legacy ZCode panel agents or a different reviewer runtime.

A killed panel may leave an empty `/root/workspace/panel.lock`. Before retrying a run, inspect its contents and modification time; remove it only when no panel process is active and the lock is demonstrably stale.
