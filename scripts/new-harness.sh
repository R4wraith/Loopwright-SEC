#!/usr/bin/env bash
# Copy the harness skeleton into a target project's .claude/ folder.
#
# Usage: new-harness.sh <target-project-dir> [--backup|--force]
#
# Copies the whole tree under assets/skeleton/dot-claude — a recursive copy, so it always
# tracks the real skeleton (no hard-coded file list to drift out of sync).
#
# An empty or absent <target>/.claude/ just gets the skeleton copied in, no flag needed.
# If <target>/.claude/ already exists and is non-empty:
#   (no flag)  refuse and exit 1. Nothing is written.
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
#              need (a tailored CLAUDE.md, component-owner agents/ + manifests/), then
#              delete the backup yourself; this script never deletes it.
# Passing both --backup and --force is an error (they prescribe different restores).
#
# Safety: the skeleton source is verified to exist and be non-empty before anything is
# moved or written; if the skeleton copy fails after the existing .claude/ was moved
# aside, the backup is moved back automatically and the script exits non-zero.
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
    --backup|--force)
      m="${a#--}"
      if [ "$mode" != "default" ] && [ "$mode" != "$m" ]; then
        echo "conflicting flags: pass --backup or --force, not both" >&2; exit 1
      fi
      mode="$m"
      ;;
    -*) echo "unknown flag: $a" >&2; exit 1 ;;
    *) target="$a" ;;
  esac
done
target="${target:?usage: new-harness.sh <target-project-dir> [--backup|--force]}"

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

bak=""
if non_empty "$dest"; then
  case "$mode" in
    default)
      echo "refusing to overwrite non-empty $dest" >&2
      echo "existing entries:" >&2
      ls -A "$dest" | sed 's/^/  - /' >&2
      echo "re-run with --backup (move it aside, copy fresh) or --force (move it aside, copy fresh, restore ledger/ + journal files)." >&2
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
# hooks are Node (.mjs, invoked via `node`); scripts + githooks run directly and need the bit.
chmod +x "$dest/scripts/"*.sh "$dest/githooks/"* "$dest/hooks/"*.mjs 2>/dev/null || true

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

echo "Skeleton copied to $dest/"
echo "Next: fill the {{PLACEHOLDERS}} in CLAUDE.md, DESIGN.md, GOAL.md, STATE.md, PROGRESS.md, DECISIONS.md, TASKS.md, README.md,"
echo "and generate one agents/<name>.md (+ manifests/<name>.jsonl) per component-owner (see the skill's references/agent-roster.md)."
echo "Leave verbatim: WORKFLOW.md, settings.json, hooks/, scripts/, githooks/, manifests/ seeds, ledger/, and the spine agents."
echo "Check nothing was missed:  grep -rn '{{' \"$dest\""
