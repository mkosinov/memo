#!/usr/bin/env bash
# =============================================================================
# scripts/release.sh — release = deploy (GH #616 spec §4.1; GH #784 — the
# milestone became OPTIONAL).
# =============================================================================
#
# One command = release = deploy. Publishes `gh release create <tag>
# --target main` — whose `published` event is what triggers deploy.yml
# (spec §4.2).
#
# Milestone handling (GH #784):
#   - a milestone NAMED like the tag (or passed via --milestone) keeps the
#     wave semantics: verify fully closed (open issues → exit 3 unless
#     --force), close it, build the release notes from its issues ("#num
#     title" per line) — useful for MINOR/MAJOR waves (v1, v1.1);
#   - NO matching milestone → a milestoneless release: no gate, no
#     closure, notes built from the commit subjects since the previous
#     `v*` tag (squash-merge subjects carry their PR numbers) — the PATCH
#     path (v0.9.4): no empty milestone is created for the script's sake.
#   The old fallback «else the repo's single OPEN milestone» is GONE — it
#   was what forced the empty-milestone dance (see the v0.9.2/v0.9.3
#   runs).
#
# Usage:
#   scripts/release.sh <tag> [--milestone <number|title>] [--dry-run]
#                      [--force] [--repo <owner/repo>] [-h | --help]
#
#   <tag>                       release tag, e.g. v1.1 or v0.9.4
#   --milestone <number|title>  REQUIRED-mode selector: release THIS
#                               milestone (gate + closure + issue notes).
#                               Without the flag the milestone is looked
#                               up by title == <tag>; none found → the
#                               milestoneless release.
#   --dry-run                   print the full plan — milestone (or its
#                               absence), notes preview, tag, target
#                               commit (main HEAD sha), the exact commands
#                               a real run would execute — and exit 0.
#                               NOTHING is mutated (read-only gh queries).
#   --force                     milestone mode only: bypass the
#                               open-issues stop (conscious override; the
#                               check result is still printed).
#   --repo <owner/repo>         target repo (default: the repo of the CWD).
#
# Exit codes:
#   0  success — release published (or dry-run plan printed)
#   1  usage / preflight — bad flags, gh missing, repo or (explicit)
#      milestone not found, tag or release already exists
#   2  milestone closure failed (gh api PATCH …/milestones/N)
#   3  milestone mode: OPEN issues and no --force — release refused
#   4  release creation failed (gh release create)
#
# Notes sources: milestone issues (PRs excluded by `gh issue list`, sorted
# by number) in milestone mode; commit subjects since the previous `v*`
# tag (the tag list's creation order, `- subject` lines) otherwise.
# =============================================================================
# shellcheck disable=SC2016 # the --jq programs are intentionally single-quoted

set -euo pipefail

log() { printf 'release: %s\n' "$1"; }
warn() { printf 'release: WARNING: %s\n' "$1" >&2; }
die() { # die <exit-code> <message...>
  local code=$1
  shift
  printf 'release: ERROR: %s\n' "$*" >&2
  exit "$code"
}

usage() {
  cat <<'EOF'
scripts/release.sh — release = deploy (GH #616 spec §4.1; GH #784)

One command = release = deploy: gh release create <tag> --target main —
the `published` event triggers deploy.yml. The milestone is OPTIONAL:
a milestone named like the tag keeps the wave gate + issue notes
(minor/major); no such milestone → a milestoneless release with notes
from the commit subjects since the previous v* tag (patches).

Usage:
  scripts/release.sh <tag> [--milestone <number|title>] [--dry-run]
                     [--force] [--repo <owner/repo>]
  scripts/release.sh --help

Examples:
  scripts/release.sh v0.9.4 --dry-run   patch: milestoneless, notes from commits
  scripts/release.sh v0.9.4             patch release → deploy
  scripts/release.sh v1 --dry-run       wave: milestone "v1" gate + issue notes
  scripts/release.sh v1.1 --milestone 3 release milestone #3 as tag v1.1
  scripts/release.sh v1 --force         wave release despite open issues

Exit codes: 0 ok | 1 usage/preflight | 2 milestone closure failed |
3 open issues in milestone mode (no --force) | 4 release create failed.
EOF
}

# ── args ────────────────────────────────────────────────────────────────────
TAG=
MILESTONE_SEL=
DRY_RUN=0
FORCE=0
REPO=
while [ "$#" -gt 0 ]; do
  case "$1" in
    --dry-run) DRY_RUN=1 ;;
    --force) FORCE=1 ;;
    --milestone)
      [ "$#" -ge 2 ] || die 1 "--milestone needs a value (number or title)"
      MILESTONE_SEL=$2
      shift
      ;;
    --milestone=*) MILESTONE_SEL=${1#*=} ;;
    --repo)
      [ "$#" -ge 2 ] || die 1 "--repo needs a value (owner/repo)"
      REPO=$2
      shift
      ;;
    --repo=*) REPO=${1#*=} ;;
    -h | --help) usage; exit 0 ;;
    -*) die 1 "unknown option: $1 (see --help)" ;;
    *)
      [ -z "$TAG" ] || die 1 "unexpected second positional argument: $1 (tag only)"
      TAG=$1
      ;;
  esac
  shift
done
[ -n "$TAG" ] || { usage >&2; die 1 "tag is required, e.g.: scripts/release.sh v0.9.4 --dry-run"; }

# ── preflight ───────────────────────────────────────────────────────────────
command -v gh >/dev/null 2>&1 || die 1 "gh CLI not found (see https://cli.github.com/)"
if [ -z "$REPO" ]; then
  REPO=$(gh repo view --json nameWithOwner -q .nameWithOwner 2>/dev/null) ||
    die 1 "could not detect repo from CWD — run inside the repo or pass --repo owner/repo"
fi

# Milestone table: number <TAB> title <TAB> state (all states, one page;
# this repo's milestone count is two orders of magnitude below the cap).
MILESTONES_TSV=$(gh api "repos/$REPO/milestones?state=all&per_page=100" \
  --jq '.[] | [(.number | tostring), (.title // ""), (.state // "")] | @tsv')

ms_row_by_title() { # exact title match → "num<TAB>title<TAB>state" on stdout
  local want=$1 n t s
  while IFS=$'\t' read -r n t s; do
    [ -n "${n:-}" ] || continue
    if [ "$t" = "$want" ]; then
      printf '%s\t%s\t%s\n' "$n" "$t" "$s"
      return 0
    fi
  done <<<"$MILESTONES_TSV"
  return 1
}

# ── milestone resolution — OPTIONAL (GH #784) ───────────────────────────────
# Explicit --milestone, or a milestone named like the tag → milestone mode.
# Otherwise → milestoneless: no gate, no closure, notes from commits.
MS_MODE=1
MS_NUM=
MS_TITLE=
MS_STATE=
if [ -n "$MILESTONE_SEL" ]; then
  if ROW=$(ms_row_by_title "$MILESTONE_SEL"); then
    :
  elif [[ $MILESTONE_SEL =~ ^[0-9]+$ ]]; then
    ROW=$(gh api "repos/$REPO/milestones/$MILESTONE_SEL" \
      --jq '[(.number | tostring), (.title // ""), (.state // "")] | @tsv' 2>/dev/null) ||
      die 1 "milestone not found: #$MILESTONE_SEL (in $REPO)"
  else
    die 1 "milestone not found by title: \"$MILESTONE_SEL\" (in $REPO)"
  fi
  IFS=$'\t' read -r MS_NUM MS_TITLE MS_STATE <<<"$ROW"
  log "milestone: #$MS_NUM \"$MS_TITLE\" [$MS_STATE] (repo $REPO)"
  if [ "$MS_TITLE" != "$TAG" ]; then
    warn "tag \"$TAG\" != milestone title \"$MS_TITLE\" — naming the tag after the milestone keeps them paired"
  fi
elif ROW=$(ms_row_by_title "$TAG"); then
  IFS=$'\t' read -r MS_NUM MS_TITLE MS_STATE <<<"$ROW"
  log "milestone: #$MS_NUM \"$MS_TITLE\" [$MS_STATE] — resolved by the tag name (wave release)"
else
  MS_MODE=0
  log "no milestone named \"$TAG\" — milestoneless release (GH #784): notes from commits since the previous v* tag"
fi

# ── notes + gate data ───────────────────────────────────────────────────────
ISSUE_LINES=()
NOTES_LINES=()
OPEN_ISSUES=0
if [ "$MS_MODE" -eq 1 ]; then
  # Milestone mode: issues → plan lines + notes lines (PRs excluded by gh
  # issue list; "#num title" per line, sorted by number).
  ISSUES_TSV=$(gh issue list -R "$REPO" --milestone "$MS_NUM" --state all --limit 1000 \
    --json number,title,state \
    --jq 'sort_by(.number) | .[] | [(.state // "UNKNOWN"), (.number | tostring), (.title // "")] | @tsv')
  TOTAL=0
  while IFS=$'\t' read -r st num title; do
    [ -n "${num:-}" ] || continue
    TOTAL=$((TOTAL + 1))
    if [ "$st" = "OPEN" ]; then
      OPEN_ISSUES=$((OPEN_ISSUES + 1))
      ISSUE_LINES+=("  OPEN     #${num}  ${title}")
    else
      ISSUE_LINES+=("  closed   #${num}  ${title}")
    fi
    NOTES_LINES+=("#${num} ${title}")
  done <<<"$ISSUES_TSV"
  CLOSED_ISSUES=$((TOTAL - OPEN_ISSUES))
else
  # Milestoneless mode (GH #784): commit subjects since the previous v* tag.
  # The tags API lists most-recently-created first — the first v* entry IS
  # the previous release (release tags are created in order).
  PREV_TAG=$(gh api "repos/$REPO/tags?per_page=100" --jq '.[].name' 2>/dev/null |
    grep -E '^v[0-9]' | head -1 || true)
  if [ -n "$PREV_TAG" ]; then
    while IFS= read -r subject; do
      [ -n "${subject:-}" ] || continue
      NOTES_LINES+=("- ${subject}")
    done < <(gh api "repos/$REPO/compare/$PREV_TAG...main" \
      --jq '.commits | reverse | .[] | .commit.message | split("\n")[0]')
    log "commits since $PREV_TAG: ${#NOTES_LINES[@]}"
  else
    PREV_TAG="(no v* tags yet)"
    log "no previous v* tag found — the release notes will be empty"
  fi
fi

# ── target commit + existing tag/release probe ─────────────────────────────
TARGET_SHA=$(gh api "repos/$REPO/commits/main" --jq '.sha') ||
  die 1 "could not resolve main HEAD in $REPO (branch 'main' exists?)"
TAG_EXISTS=0
TAG_REF=$(printf '%s' "$TAG" | sed 's|/|%2F|g')
gh api "repos/$REPO/git/ref/tags/$TAG_REF" >/dev/null 2>&1 && TAG_EXISTS=1
RELEASE_EXISTS=0
gh release view "$TAG" -R "$REPO" >/dev/null 2>&1 && RELEASE_EXISTS=1

# ── dry run: print the plan, touch nothing ──────────────────────────────────
if [ "$DRY_RUN" -eq 1 ]; then
  printf 'release: DRY RUN — nothing will be executed (no milestone edits, no release)\n'
  printf '  repo:          %s\n' "$REPO"
  if [ "$MS_MODE" -eq 1 ]; then
    printf '  milestone:     #%s "%s" [%s] — %d closed / %d open issue(s)\n' \
      "$MS_NUM" "$MS_TITLE" "$MS_STATE" "$CLOSED_ISSUES" "$OPEN_ISSUES"
  else
    printf '  milestone:     (none) — milestoneless release; notes from commits since %s\n' "$PREV_TAG"
  fi
  printf '  tag:           %s\n' "$TAG"
  printf '  target:        main @ %s\n' "$TARGET_SHA"
  printf '  release title: %s\n' "$TAG"
  [ "$TAG_EXISTS" -eq 0 ] || printf '  NOTE: git tag %s already exists — gh would reuse it and IGNORE --target main\n' "$TAG"
  [ "$RELEASE_EXISTS" -eq 0 ] || printf '  NOTE: release %s already exists — a real run would fail (exit 1)\n' "$TAG"
  if [ "$MS_MODE" -eq 1 ]; then
    printf '  issues in milestone "%s" (%d):\n' "$MS_TITLE" "$TOTAL"
    if [ "$TOTAL" -gt 0 ]; then
      printf '%s\n' "${ISSUE_LINES[@]}"
    else
      printf '    (none)\n'
    fi
    if [ "$OPEN_ISSUES" -gt 0 ]; then
      printf '  check: %d OPEN issue(s) — real run would STOP here (exit 3); --force overrides\n' "$OPEN_ISSUES"
    else
      printf '  check: all issues closed — OK\n'
    fi
  else
    printf '  check: milestoneless — no open-issue gate (the wave gate lives in named milestones)\n'
  fi
  printf '  release notes preview (%d lines):\n' "${#NOTES_LINES[@]}"
  printf '  ---- notes begin ----\n'
  [ "${#NOTES_LINES[@]}" -gt 0 ] && printf '  %s\n' "${NOTES_LINES[@]}"
  printf '  ---- notes end ----\n'
  printf '  a real run would:\n'
  STEP=1
  if [ "$MS_MODE" -eq 1 ]; then
    if [ "$MS_STATE" = "open" ]; then
      printf '    %d. close milestone #%s "%s"\n' "$STEP" "$MS_NUM" "$MS_TITLE"
    else
      printf '    %d. (milestone #%s already closed — skip closure)\n' "$STEP" "$MS_NUM"
    fi
    STEP=$((STEP + 1))
  fi
  printf '    %d. gh release create %s --target main --title "%s" --notes-file <tmp> -R %s\n' "$STEP" "$TAG" "$TAG" "$REPO"
  printf '    %d. deploy.yml triggers on the release "published" event (spec §4.2)\n' "$((STEP + 1))"
  exit 0
fi

# ── real run ────────────────────────────────────────────────────────────────
[ "$RELEASE_EXISTS" -eq 0 ] || die 1 "release $TAG already exists in $REPO (gh release view $TAG)"
[ "$TAG_EXISTS" -eq 0 ] || die 1 "git tag $TAG already exists — gh would reuse it and ignore --target main; delete it first or pick another tag"

if [ "$MS_MODE" -eq 1 ]; then
  if [ "$OPEN_ISSUES" -gt 0 ] && [ "$FORCE" -eq 0 ]; then
    warn "milestone \"$MS_TITLE\" has $OPEN_ISSUES open issue(s):"
    printf '%s\n' "${ISSUE_LINES[@]}" | grep '  OPEN' >&2 || true
    die 3 "close them first, or rerun with --force to override"
  fi
  [ "$OPEN_ISSUES" -eq 0 ] || warn "--force: releasing with $OPEN_ISSUES open issue(s) — conscious override"

  if [ "$MS_STATE" = "open" ]; then
    log "closing milestone #$MS_NUM \"$MS_TITLE\"…"
    gh api -X PATCH "repos/$REPO/milestones/$MS_NUM" -f state=closed >/dev/null ||
      die 2 "failed to close milestone #$MS_NUM (gh api PATCH)"
  else
    log "milestone #$MS_NUM already closed — skipping closure"
  fi
fi

NOTES_FILE=$(mktemp)
trap 'rm -f "$NOTES_FILE"' EXIT
if [ "${#NOTES_LINES[@]}" -gt 0 ]; then
  printf '%s\n' "${NOTES_LINES[@]}" >"$NOTES_FILE"
else
  : >"$NOTES_FILE"
fi
log "creating release $TAG (target main @ $TARGET_SHA)…"
if ! gh release create "$TAG" --target main --title "$TAG" --notes-file "$NOTES_FILE" -R "$REPO"; then
  if [ "$MS_MODE" -eq 1 ]; then
    die 4 "gh release create failed — milestone #$MS_NUM is already closed; rerun the SAME command to retry the release"
  fi
  die 4 "gh release create failed — the tag was NOT created; rerun the SAME command to retry"
fi
log "release $TAG published — deploy.yml should be building & deploying (spec §4.2)"
