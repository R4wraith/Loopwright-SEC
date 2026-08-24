#!/usr/bin/env bash
# Copy the harness skeleton into a target project's .claude/ folder.
#
# Usage: new-harness.sh <target-project-dir> [--merge|--backup|--force]
#
# Copies the whole tree under assets/skeleton/dot-claude — a recursive copy, so it always
# tracks the real skeleton (no hard-coded file list to drift out of sync).
#
# An empty or absent <target>/.claude/ just gets the skeleton copied in, no flag needed.
# If <target>/.claude/ already exists and is non-empty:
#   (no flag)  refuse and exit 1. Nothing is written.
#   --merge    THE DEFAULT FOR AN EXISTING REPO (what /loopwright:adopt runs). Additive only —
#              nothing of the user's is deleted, overwritten, or reordered:
#                settings.json  deep-merged via scripts/merge-settings.mjs: skeleton hook
#                               entries appended per event (deduped on the command string),
#                               permissions.deny unioned, the user's allow/defaultMode/etc kept.
#                commands/ agents/ manifests/  a file that already exists is never touched;
#                               the skeleton's copy lands as loopwright-<name>.md instead.
#                every other file  copied only when absent (hooks/, scripts/, githooks/,
#                               ledger/, journal .md, .gitignore, .gitattributes).
#                CLAUDE.md      if the repo has a root CLAUDE.md, .claude/CLAUDE.md is NOT
#                               written — a <=12-line "## Loopwright loop" section is appended
#                               to the root file instead (idempotent, marker-guarded), so the
#                               repo keeps one constitution and its own conventions win.
#                               Otherwise an existing .claude/CLAUDE.md gets the same section;
#                               only when neither exists does the skeleton CLAUDE.md arrive.
#   --backup   move the existing folder to <target>/.claude.bak-<UTC-ts>/, then copy the
#              skeleton in fresh. Nothing is merged or restored back.
#   --force    replace-with-backup: move the existing folder to <target>/.claude.bak-<UTC-ts>/,
#              copy the skeleton in fresh (so no stale mechanism files survive), then restore
#              the project's build state from the backup by this rule (no hard-coded file
#              list to drift out of sync):
#                ledger/   — the event-sourced run history
#                every top-level *.md that exists in BOTH the backup and the fresh skeleton
#                and whose skeleton copy is NOT stamped `Harness-Version:` — the stamp marks
#                verbatim mechanism files (CLAUDE.md, WORKFLOW.md), which always arrive
#                fresh; the unstamped ones are the journal/state files (DESIGN.md, GOAL.md,
#                STATE.md, ..., plus the tailored README.md) by construction.
#              Everything else (CLAUDE.md, WORKFLOW.md, hooks/, commands/, agents/,
#              manifests/, scripts/, githooks/, settings.json) arrives fresh from the
#              skeleton. The old copies sit in the backup — copy back anything you still
#              need, then delete the backup yourself; this script never deletes it.
# The three flags are mutually exclusive.
#
# Safety: the skeleton source is verified to exist and be non-empty before anything is
# moved or written; if the skeleton copy fails after the existing .claude/ was moved
# aside, the backup is moved back automatically and the script exits non-zero.
#
# Multi-dev hygiene: the skeleton ships .claude/.gitignore (loop.json, .runtime/) and
# .claude/.gitattributes (merge=union for the ledger + append-only journals). This script
# ALSO appends the two ignore lines to the repo-root .gitignore (idempotent) so a repo whose
# tooling flattens nested ignore files still never commits per-machine state.
set -euo pipefail

# Skeleton source: when running as an installed plugin, Claude Code sets ${CLAUDE_PLUGIN_ROOT}
# to the plugin's copy in the versioned plugin cache — prefer it. Otherwise resolve relative
# to this script (via $0, not cwd): a dev checkout, `--plugin-dir`, or a manual skill install.
if [ -n "${CLAUDE_PLUGIN_ROOT:-}" ]; then
  here="$CLAUDE_PLUGIN_ROOT"
else
  here="$(cd "$(dirname "$0")/.." && pwd)"
fi
src="$here/assets/skeleton/dot-claude"

target=""
mode="default"
for a in "$@"; do
  case "$a" in
    --backup|--force|--merge)
      m="${a#--}"
      if [ "$mode" != "default" ] && [ "$mode" != "$m" ]; then
        echo "conflicting flags: pass exactly one of --merge, --backup, --force" >&2; exit 1
      fi
      mode="$m"
      ;;
    -*) echo "unknown flag: $a" >&2; exit 1 ;;
    *) target="$a" ;;
  esac
done
target="${target:?usage: new-harness.sh <target-project-dir> [--merge|--backup|--force]}"

# Resolve target to an absolute path up front so nothing below depends on the caller's cwd.
mkdir -p "$target"
target="$(cd "$target" && pwd)"

dest="$target/.claude"
non_empty() { [ -d "$1" ] && [ -n "$(ls -A "$1" 2>/dev/null)" ]; }

# Verify the skeleton source BEFORE touching the target's .claude/ — never move the
# user's live folder aside only to discover there is nothing to copy in.
if ! non_empty "$src"; then
  echo "skeleton source missing or empty: $src" >&2
  echo "nothing was written; the target's .claude/ (if any) is untouched." >&2
  exit 1
fi

# The <=12-line section --merge appends to an existing constitution instead of shipping a
# second one. Marker-guarded: re-running --merge never appends it twice.
loop_section_marker="## Loopwright loop"
append_loop_section() {
  local f="$1"
  if grep -qF "$loop_section_marker" "$f"; then
    echo "CLAUDE.md: '$loop_section_marker' section already present in $f — left as is"; return
  fi
  [ -n "$(tail -c1 "$f")" ] && echo >> "$f"
  cat >> "$f" <<'SECTION'

## Loopwright loop
`Harness-Version: 3.0` — harness files live in `.claude/` (mechanism: `.claude/WORKFLOW.md`; journal: `.claude/GOAL.md`, `STATE.md`, `TASKS.md`, `FINDINGS.md`).
- **Outside `/shift start` nothing changes** — work normally; only `.claude/hooks/guard.mjs` (destructive commands) and `secret-scan.mjs` stay on.
- **Inside a shift:** claim a task first (`node .claude/hooks/loop-state.mjs --task T# --to in_progress`), build small, verify the slice's tier, stage by pathspec (`--set-verified-tree --paths ...`, never `git add -A`), commit, record the journal.
- **Delivery:** feature branch + draft PR is the unit of done; the agent never merges (`.claude/hooks/loop-config.json` `delivery.mode`); a PR approval clears the milestone gate.
- **Conventions:** this file and `CONTRIBUTING.md` win over anything under `.claude/` (commit style, branch names, review rules).
- **Findings:** every security-relevant observation is an `F#` row in `.claude/FINDINGS.md`; an open `blocker`/`high` blocks the milestone gate.
- **Commands:** `/start` `/loop` `/status` `/shift` `/handoff` in `.claude/commands/` (a `loopwright-` prefix means the plain name was already taken).
SECTION
  echo "CLAUDE.md: appended the '$loop_section_marker' section to $f (no second constitution written)"
}

if [ "$mode" = "merge" ]; then
  mkdir -p "$dest"
  added=0; skipped=0; renamed=0
  # Walk the skeleton; copy what's absent, rename on collision in the user-owned dirs.
  while IFS= read -r rel; do
    s="$src/$rel"; d="$dest/$rel"
    case "$rel" in
      settings.json|CLAUDE.md) continue ;;   # handled below
    esac
    if [ ! -e "$d" ]; then
      mkdir -p "$(dirname "$d")" && cp "$s" "$d"; added=$((added+1)); continue
    fi
    case "$rel" in
      commands/*|agents/*|manifests/*)
        if cmp -s "$s" "$d"; then skipped=$((skipped+1)); continue; fi
        alt="$(dirname "$d")/loopwright-$(basename "$d")"
        if [ ! -e "$alt" ]; then
          cp "$s" "$alt"; renamed=$((renamed+1)); echo "kept yours: $rel — ours written as ${alt#"$dest"/}"
        else
          skipped=$((skipped+1))
        fi
        ;;
      *) skipped=$((skipped+1)) ;;   # mechanism/journal file already present: never overwritten
    esac
  done < <(cd "$src" && find . -type f | sed 's|^\./||' | sort)
  # settings.json: deep-merge (hooks appended per event, deny unioned, everything else yours).
  if [ -f "$dest/settings.json" ]; then
    if command -v node >/dev/null 2>&1 && merged="$(node "$here/scripts/merge-settings.mjs" "$dest/settings.json" "$src/settings.json")"; then
      printf '%s\n' "$merged" > "$dest/settings.json"
      echo "settings.json: merged (your hooks/allow kept; harness hooks appended; deny unioned)"
    else
      cp "$src/settings.json" "$dest/loopwright-settings.json"
      echo "settings.json: could not merge (node missing or invalid JSON) — ours written as loopwright-settings.json; merge by hand" >&2
    fi
  else
    cp "$src/settings.json" "$dest/settings.json"; added=$((added+1))
  fi
  # Constitution: one per repo.
  if [ -f "$target/CLAUDE.md" ]; then
    append_loop_section "$target/CLAUDE.md"
  elif [ -f "$dest/CLAUDE.md" ]; then
    append_loop_section "$dest/CLAUDE.md"
  else
    cp "$src/CLAUDE.md" "$dest/CLAUDE.md"; added=$((added+1))
  fi
  echo "merge: $added file(s) added, $skipped existing left untouched, $renamed written under a loopwright- prefix"
else
  bak=""
  if non_empty "$dest"; then
    case "$mode" in
      default)
        echo "refusing to overwrite non-empty $dest" >&2
        echo "existing entries:" >&2
        ls -A "$dest" | sed 's/^/  - /' >&2
        echo "re-run with --merge (existing repo: add the harness, keep everything of yours), --backup (move it aside, copy fresh) or --force (move it aside, copy fresh, restore ledger/ + journal files)." >&2
        exit 1
        ;;
      backup|force)
        bak="${dest}.bak-$(date -u +%Y%m%dT%H%M%SZ)"
        [ -e "$bak" ] && bak="${bak}-$$"
        echo "backing up existing $dest -> $bak"
        mv "$dest" "$bak"
        ;;
    esac
  fi

  # Copy the skeleton in; if this fails after the mv above, roll the backup back so the
  # project is never left without a .claude/.
  if ! { mkdir -p "$dest" && cp -r "$src/." "$dest/"; }; then
    echo "skeleton copy into $dest failed" >&2
    if [ -n "$bak" ]; then
      rm -rf "$dest"
      mv "$bak" "$dest"
      echo "rolled back: restored the original $dest from $bak" >&2
    fi
    exit 1
  fi

  if [ "$mode" = "force" ] && [ -n "$bak" ]; then
    restored=""
    if [ -d "$bak/ledger" ]; then
      cp -r "$bak/ledger/." "$dest/ledger/"
      restored="ledger/"
    fi
    # Journal/state files by construction (see header): top-level *.md present in both the
    # fresh skeleton ($dest, just copied) and the backup, minus the `Harness-Version:`-stamped
    # mechanism files, which stay fresh.
    for f in "$dest"/*.md; do
      [ -f "$f" ] || continue
      name="$(basename "$f")"
      if [ -f "$bak/$name" ] && ! grep -q 'Harness-Version:' "$f"; then
        cp "$bak/$name" "$dest/$name"
        restored="$restored $name"
      fi
    done
    echo "restored from backup:${restored:+ }${restored:-nothing (backup had no state files)}"
    echo "everything else is a fresh skeleton copy; the old files remain in $bak"
    echo "(copy back a tailored CLAUDE.md / component-owner agents from there if you need them)"
  fi
  # A fresh copy into a repo that already has a root CLAUDE.md would load two constitutions:
  # keep one — append the loop section to the root file and drop the skeleton copy.
  if [ -f "$target/CLAUDE.md" ] && [ -f "$dest/CLAUDE.md" ]; then
    rm "$dest/CLAUDE.md"
    append_loop_section "$target/CLAUDE.md"
  fi
fi

# hooks are Node (.mjs, invoked via `node`); scripts + githooks run directly and need the bit.
chmod +x "$dest/scripts/"*.sh "$dest/githooks/"* "$dest/hooks/"*.mjs 2>/dev/null || true

# Root .gitignore: append the per-machine paths once (idempotent — grep before append).
root_ignore="$target/.gitignore"
for line in ".claude/loop.json" ".claude/.runtime/"; do
  if ! { [ -f "$root_ignore" ] && grep -qxF "$line" "$root_ignore"; }; then
    { [ -f "$root_ignore" ] && [ -n "$(tail -c1 "$root_ignore")" ] && echo; echo "$line"; } >> "$root_ignore"
  fi
done
echo "root .gitignore: .claude/loop.json + .claude/.runtime/ ensured (per-machine state stays untracked)"

# Fill loop-config.json commands.* from the target's toolchain (pnpm/yarn/turbo/nx/cargo/go/pytest).
bash "$dest/scripts/detect-commands.sh" --write 2>/dev/null || echo "detect-commands: skipped (node missing?) — set commands.* in $dest/hooks/loop-config.json by hand"

# Brownfield secret baseline — an existing repo's tracked files that already trip the
# secret rules are allowlisted at install (file paths only, never the values), so the very
# first check.sh / pre-commit / PostToolUse scan is green without touching product code.
if command -v node >/dev/null 2>&1 && git -C "$target" rev-parse --git-dir >/dev/null 2>&1 \
   && [ -n "$(git -C "$target" ls-files -- . ':(exclude).claude' 2>/dev/null | head -n1)" ]; then
  (cd "$target" && node .claude/hooks/secret-scan.mjs --baseline) || true
  echo "secret baseline: review the '# baseline' block in $dest/hooks/secret-allowlist.txt — a real key belongs in a secret store, rotated"
fi

# The headless CI gate (delivery.mode=pr). Installed only when no file of that name exists;
# an existing one is the repo's business — say so and print the copy command instead.
ci_src="$here/assets/skeleton/ci/loopwright-gate.yml"
ci_dst="$target/.github/workflows/loopwright-gate.yml"
if [ -f "$ci_src" ]; then
  if [ -f "$ci_dst" ]; then
    echo "CI: $ci_dst already exists — left untouched (diff against $ci_src if you want the current gate)"
  else
    mkdir -p "$(dirname "$ci_dst")" && cp "$ci_src" "$ci_dst" && echo "CI: installed .github/workflows/loopwright-gate.yml (PR gate: hooks self-test, check-gate, secret sweep, check --fast, tests)"
  fi
fi

echo "Skeleton copied to $dest/"
if [ "$mode" = "merge" ]; then
  echo "Next (existing repo): fill the {{PLACEHOLDERS}} in the journal files that were added — GOAL.md (backlog-merged-with-CI-green criteria),"
  echo "STATE.md (Milestone: M-adopt), CODEMAP.md (from the code tree), TASKS.md (from the backlog); skip DESIGN.md's keystone/build-order and DECISIONS D2."
else
  echo "Next: fill the {{PLACEHOLDERS}} in CLAUDE.md, DESIGN.md, GOAL.md, STATE.md, PROGRESS.md, DECISIONS.md, TASKS.md, README.md,"
  echo "and generate one agents/<name>.md (+ manifests/<name>.jsonl) per component-owner (see the skill's references/agent-roster.md)."
fi
echo "Leave verbatim: WORKFLOW.md, settings.json, hooks/, scripts/, githooks/, manifests/ seeds, ledger/, and the spine agents."
echo "Check nothing was missed:  grep -rn '{{' \"$dest\""
