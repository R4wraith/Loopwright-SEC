#!/usr/bin/env bash
# Install the harness skeleton into a target project's .claude/ folder.
#
# Usage: new-harness.sh <target-project-dir> [--merge|--backup|--force]
#                       [--profile lite|full] [--with ci,githooks,journal,loop] [--dry-run]
#
# PROFILES (what lands — G17):
#   lite   DEFAULT for --merge (existing repo: what /loopwright:adopt runs). The minimal footprint,
#          listed in assets/skeleton/profiles/lite.txt: guard.mjs + secret-scan.mjs (+ their
#          rules/patterns/allowlist), settings.json wiring ONLY those two hooks (+ the deny list),
#          githooks/pre-commit (secret gate; NOT wired — core.hooksPath is never touched),
#          /quick, agents/reviewer.md + test-engineer.md, loop-config.json (commands.*),
#          flaky-tests.txt, scripts/run-tests.sh + check.sh + detect-commands.sh, a short README.
#          NO ledger, shifts, journals, loop hooks, CI workflow, pre-push, other commands.
#          Every lite file works with only lite files present (a missing FINDINGS.md / loop.json
#          is skipped and said so). Root CLAUDE.md gets a <=8-line "## Loopwright (lite)" section.
#   full   DEFAULT for a fresh install (greenfield). The whole skeleton tree (recursive copy —
#          no hard-coded list to drift) + the CI workflow + the root .gitignore lines. Equivalent
#          to lite --with ci,githooks,journal,loop.
#   --with <set,...>  opt-ins on top of lite:
#          journal   the journal/state .md files (GOAL/STATE/TASKS/FINDINGS/...), .gitignore, .gitattributes
#          loop      the loop runtime: remaining hooks (workflow-state, budget-stop, subagent-context,
#                    precompact, session-orient, loop-state, ledger...), their settings.json wiring,
#                    ledger/, manifests/, the other commands/agents, WORKFLOW.md, the full README. Implies journal.
#                    Also appends `.claude/loop.json` + `.claude/.runtime/` to the ROOT .gitignore.
#          githooks  githooks/pre-push (pre-commit is already in lite). Never wires core.hooksPath —
#                    the plan prints the one-line command; /start runs it only if unset and no husky/lefthook.
#          ci        .github/workflows/loopwright-gate.yml (only when no file of that name exists).
#   --dry-run  print the exact plan — files to add / left untouched / renamed, hooks that will be
#          wired, every path touched OUTSIDE .claude/, post-install steps — and write NOTHING.
#   --merge never touches .github/, the root .gitignore, or core.hooksPath unless --with (or
#          --profile full) says so.
#
# MODES (how an existing <target>/.claude/ is treated):
#   (no flag)  empty/absent .claude/ → copy the profile in; non-empty → refuse, exit 1, nothing written.
#   --merge    Additive only — nothing of the user's is deleted, overwritten, or reordered:
#                settings.json  deep-merged via scripts/merge-settings.mjs: the PROFILE's hook
#                               entries appended per event (deduped on the command string),
#                               permissions.deny unioned, the user's allow/defaultMode/etc kept.
#                commands/ agents/ manifests/  a file that already exists is never touched;
#                               the skeleton's copy lands as loopwright-<name>.md instead.
#                every other file  copied only when absent.
#                CLAUDE.md      if the repo has a root CLAUDE.md, .claude/CLAUDE.md is NOT
#                               written — a short "## Loopwright ..." section is appended to the
#                               root file instead (idempotent, marker-guarded), so the repo keeps
#                               one constitution and its own conventions win. Otherwise an existing
#                               .claude/CLAUDE.md gets the same section; only when neither exists
#                               does a CLAUDE.md arrive (full: the skeleton's; lite: the section alone).
#   --backup   move the existing folder to <target>/.claude.bak-<UTC-ts>/, then copy fresh.
#   --force    replace-with-backup: move aside, copy fresh (so no stale mechanism files survive),
#              then restore the project's build state from the backup by this rule:
#                ledger/   — the event-sourced run history
#                every top-level *.md that exists in BOTH the backup and the fresh copy and whose
#                fresh copy is NOT stamped `Harness-Version:` (the stamp marks verbatim mechanism
#                files — CLAUDE.md, WORKFLOW.md — which always arrive fresh; the unstamped ones
#                are the journal/state files by construction).
#              The old copies sit in the backup; this script never deletes it.
# The three mode flags are mutually exclusive.
#
# Safety: the skeleton source is verified before anything is moved or written; if the copy fails
# after the existing .claude/ was moved aside, the backup is moved back automatically.
set -euo pipefail

if [ -n "${CLAUDE_PLUGIN_ROOT:-}" ]; then
  here="$CLAUDE_PLUGIN_ROOT"
else
  here="$(cd "$(dirname "$0")/.." && pwd)"
fi
src="$here/assets/skeleton/dot-claude"
profiles="$here/assets/skeleton/profiles"
ci_src="$here/assets/skeleton/ci/loopwright-gate.yml"

usage="usage: new-harness.sh <target-project-dir> [--merge|--backup|--force] [--profile lite|full] [--with ci,githooks,journal,loop] [--dry-run]"
target=""; mode="default"; profile=""; with=""; dry=0
want_ci=0; want_githooks=0; want_journal=0; want_loop=0
args=("$@"); i=0
while [ $i -lt ${#args[@]} ]; do
  a="${args[$i]}"
  case "$a" in
    --backup|--force|--merge)
      m="${a#--}"
      if [ "$mode" != "default" ] && [ "$mode" != "$m" ]; then
        echo "conflicting flags: pass exactly one of --merge, --backup, --force" >&2; exit 1
      fi
      mode="$m" ;;
    --profile) i=$((i+1)); profile="${args[$i]:-}" ;;
    --profile=*) profile="${a#--profile=}" ;;
    --with) i=$((i+1)); with="$with,${args[$i]:-}" ;;
    --with=*) with="$with,${a#--with=}" ;;
    --dry-run) dry=1 ;;
    -*) echo "unknown flag: $a" >&2; echo "$usage" >&2; exit 1 ;;
    *) target="$a" ;;
  esac
  i=$((i+1))
done
target="${target:?$usage}"
if [ -z "$profile" ]; then
  if [ "$mode" = "merge" ]; then profile="lite"; else profile="full"; fi
fi
case "$profile" in
  lite) ;;
  full) want_ci=1; want_githooks=1; want_journal=1; want_loop=1 ;;
  *) echo "unknown profile: $profile (lite|full)" >&2; exit 1 ;;
esac
IFS=',' read -r -a with_list <<< "$with"
for w in "${with_list[@]}"; do
  case "$w" in
    "") ;;
    ci) want_ci=1 ;;
    githooks) want_githooks=1 ;;
    journal) want_journal=1 ;;
    loop) want_loop=1; want_journal=1 ;;
    *) echo "unknown --with set: $w (ci|githooks|journal|loop)" >&2; exit 1 ;;
  esac
done
sets=""
[ $want_journal -eq 1 ] && sets="$sets journal"
[ $want_loop -eq 1 ] && sets="$sets loop"
[ $want_githooks -eq 1 ] && sets="$sets githooks"
[ $want_ci -eq 1 ] && sets="$sets ci"

mkdir -p "$target"
target="$(cd "$target" && pwd)"
dest="$target/.claude"
non_empty() { [ -d "$1" ] && [ -n "$(ls -A "$1" 2>/dev/null)" ]; }

if ! non_empty "$src" || [ ! -f "$profiles/lite.txt" ]; then
  echo "skeleton source missing or incomplete: $src / $profiles/lite.txt" >&2
  echo "nothing was written; the target's .claude/ (if any) is untouched." >&2
  exit 1
fi

# ---- which skeleton files this install includes -------------------------------------------
lite_manifest="$(grep -vE '^[[:space:]]*(#|$)' "$profiles/lite.txt")"
in_lite() { printf '%s\n' "$lite_manifest" | grep -qxF "$1"; }
# Set of a skeleton path: lite | journal | githooks | loop.
set_of() {
  local rel="$1"
  if in_lite "$rel"; then echo lite; return; fi
  case "$rel" in
    githooks/*) echo githooks ;;
    .gitignore|.gitattributes) echo journal ;;
    */*) echo loop ;;
    CLAUDE.md|README.md|WORKFLOW.md) echo loop ;;
    *.md) echo journal ;;
    *) echo loop ;;
  esac
}
included() {
  case "$(set_of "$1")" in
    lite) return 0 ;;
    journal) [ $want_journal -eq 1 ] ;;
    githooks) [ $want_githooks -eq 1 ] ;;
    loop) [ $want_loop -eq 1 ] ;;
  esac
}
all_files="$(cd "$src" && find . -type f | sed 's|^\./||' | sort)"
files=""
while IFS= read -r rel; do
  if included "$rel"; then files="$files$rel"$'\n'; fi
done <<< "$all_files"
# README: without the loop the short lite README ships (the skeleton README describes the loop).
[ $want_loop -eq 0 ] && files="${files}README.md"$'\n'
# Hook basenames this profile wires in settings.json (full = every skeleton entry, no filter).
only=""
if [ $want_loop -eq 0 ]; then
  only="$(printf '%s' "$files" | grep -E '^hooks/.*\.mjs$' | grep -v '\.test\.mjs$' | sed 's|^hooks/||' | paste -sd, -)"
fi
src_of() {
  if [ "$1" = "README.md" ] && [ $want_loop -eq 0 ]; then echo "$profiles/lite-README.md"; else echo "$src/$1"; fi
}

# ---- CLAUDE.md sections ---------------------------------------------------------------------
# Marker-guarded ("## Loopwright"): re-running never appends twice; lite→full keeps the lite one.
section_marker="## Loopwright"
section_full() {
  cat <<'SECTION'

## Loopwright loop
`Harness-Version: 3.0` — harness files live in `.claude/` (mechanism: `.claude/WORKFLOW.md`; journal: `.claude/GOAL.md`, `STATE.md`, `TASKS.md`, `FINDINGS.md`).
- **Outside `/shift start` nothing changes** — work normally (`/quick` for a one-sentence change); only `.claude/hooks/guard.mjs` (destructive commands) and `secret-scan.mjs` stay on.
- **Inside a shift:** claim a task first (`node .claude/hooks/loop-state.mjs --task T# --to in_progress`), build small, verify the slice's tier, stage by pathspec (`--set-verified-tree --paths ...`, never `git add -A`), commit, record the journal.
- **Delivery:** feature branch + draft PR is the unit of done; the agent never merges (`.claude/hooks/loop-config.json` `delivery.mode`); a PR approval clears the milestone gate.
- **Conventions:** this file and `CONTRIBUTING.md` win over anything under `.claude/` (commit style, branch names, review rules).
- **Findings:** every security-relevant observation is an `F#` row in `.claude/FINDINGS.md`; an open `blocker`/`high` blocks the milestone gate.
- **Commands:** `/start` `/loop` `/status` `/shift` `/handoff` in `.claude/commands/` (a `loopwright-` prefix means the plain name was already taken).
SECTION
}
section_lite() {
  cat <<'SECTION'

## Loopwright (lite)
`.claude/` carries `hooks/guard.mjs` (destructive commands) + `hooks/secret-scan.mjs`, a pre-commit secret gate, `/quick`, and the `reviewer` / `test-engineer` agents — no loop, no journals, nothing runs per turn beyond those two hooks.
- **Small change:** `/quick <one sentence>` — edit, `bash .claude/scripts/run-tests.sh --changed`, `bash .claude/scripts/check.sh --fast`, commit by pathspec (never `git add -A`).
- **Delivery:** feature branch + PR; never push or merge to the base branch (`.claude/hooks/loop-config.json` `delivery`).
- **Conventions:** this file and `CONTRIBUTING.md` win over anything under `.claude/`.
- **Review:** dispatch `reviewer` (read-only) and `test-engineer` when a change warrants it; their findings go in the PR description (there is no `FINDINGS.md`).
- **More later:** `new-harness.sh . --merge --with loop,ci --dry-run` from the plugin shows what the autonomous loop would add.
SECTION
}
section_text() { if [ $want_loop -eq 1 ]; then section_full; else section_lite; fi; }
section_name() { if [ $want_loop -eq 1 ]; then echo "## Loopwright loop"; else echo "## Loopwright (lite)"; fi; }
append_section() {
  local f="$1"
  if [ -f "$f" ] && grep -q "^$section_marker" "$f"; then
    echo "CLAUDE.md: a '$section_marker' section is already present in $f — left as is"; return
  fi
  if [ -f "$f" ]; then
    [ -n "$(tail -c1 "$f")" ] && echo >> "$f"
  else
    mkdir -p "$(dirname "$f")"; : > "$f"
  fi
  section_text >> "$f"
  echo "CLAUDE.md: appended '$(section_name)' to $f (no second constitution written)"
}
claude_plan() {
  if [ -f "$target/CLAUDE.md" ]; then
    if grep -q "^$section_marker" "$target/CLAUDE.md"; then echo "root CLAUDE.md already has a '$section_marker' section — untouched"
    else echo "append '$(section_name)' to $target/CLAUDE.md (root constitution kept; no .claude/CLAUDE.md)"; fi
  elif [ "$mode" = "merge" ] && [ -f "$dest/CLAUDE.md" ]; then
    if grep -q "^$section_marker" "$dest/CLAUDE.md"; then echo ".claude/CLAUDE.md already has a '$section_marker' section — untouched"
    else echo "append '$(section_name)' to existing .claude/CLAUDE.md"; fi
  elif [ $want_loop -eq 1 ]; then echo "add .claude/CLAUDE.md (skeleton constitution, fill its placeholders)"
  else echo "add .claude/CLAUDE.md containing only the '$(section_name)' section"; fi
}

# ---- plan ------------------------------------------------------------------------------------
plan_add=""; plan_skip=""; plan_rename=""
if [ "$mode" = "merge" ]; then
  while IFS= read -r rel; do
    [ -z "$rel" ] && continue
    case "$rel" in settings.json|CLAUDE.md) continue ;; esac
    d="$dest/$rel"
    if [ ! -e "$d" ]; then plan_add="$plan_add$rel"$'\n'; continue; fi
    case "$rel" in
      commands/*|agents/*|manifests/*)
        if cmp -s "$(src_of "$rel")" "$d"; then plan_skip="$plan_skip$rel"$'\n'
        elif [ ! -e "$(dirname "$d")/loopwright-$(basename "$d")" ]; then plan_rename="$plan_rename$rel"$'\n'
        else plan_skip="$plan_skip$rel"$'\n'; fi ;;
      *) plan_skip="$plan_skip$rel"$'\n' ;;
    esac
  done <<< "$files"
  if [ -f "$dest/settings.json" ]; then settings_plan="merge into existing settings.json (yours kept first; deny unioned)"
  else settings_plan="add settings.json"; plan_add="${plan_add}settings.json"$'\n'; fi
else
  if non_empty "$dest" && [ "$mode" = "default" ]; then
    echo "refusing to overwrite non-empty $dest" >&2
    echo "existing entries:" >&2
    ls -A "$dest" | sed 's/^/  - /' >&2
    echo "re-run with --merge (existing repo: add the harness, keep everything of yours — lite profile by default), --backup (move it aside, copy fresh) or --force (move it aside, copy fresh, restore ledger/ + journal files)." >&2
    exit 1
  fi
  plan_add="$(printf '%s' "$files" | grep -v '^CLAUDE.md$' || true)"$'\n'
  settings_plan="add settings.json"
fi
count() { printf '%s' "$1" | grep -c . || true; }
hooks_wired() {
  local base="-"
  if [ "$mode" = "merge" ] && [ -f "$dest/settings.json" ]; then base="$dest/settings.json"; fi
  command -v node >/dev/null 2>&1 || { echo "(node missing — cannot compute)"; return; }
  node "$here/scripts/merge-settings.mjs" "$base" "$src/settings.json" ${only:+--only "$only"} 2>/dev/null \
    | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const j=JSON.parse(s);const out=[];for(const [ev,es] of Object.entries(j.hooks||{}))for(const e of es)for(const h of e.hooks||[]){const m=(h.command||"").match(/\.claude\/hooks\/([\w.-]+)/);if(m)out.push(`${ev}${e.matcher?"("+e.matcher+")":""} ${m[1]}`)}process.stdout.write(out.join(", ")||"(none)")})'
}
echo "plan: mode=$mode profile=$profile sets=[lite${sets}] target=$target"
echo "  .claude/ files to add ($(count "$plan_add")):"; printf '%s' "$plan_add" | sed 's/^/    + /'
if [ "$mode" = "merge" ]; then
  echo "  existing, left untouched ($(count "$plan_skip")):"; printf '%s' "$plan_skip" | sed 's/^/    = /'
  echo "  written beside yours as loopwright-<name> ($(count "$plan_rename")):"; printf '%s' "$plan_rename" | sed 's/^/    ~ /'
elif non_empty "$dest"; then
  echo "  existing .claude/ moved to .claude.bak-<UTC-ts>/ first ($mode)"
fi
echo "  settings.json: $settings_plan"
echo "  hooks wired in settings.json: $(hooks_wired)"
echo "  CLAUDE.md: $(claude_plan)"
echo "  outside .claude/:"
outside=0
if [ $want_loop -eq 1 ]; then echo "    ~ $target/.gitignore — append '.claude/loop.json' + '.claude/.runtime/' (idempotent)"; outside=1; fi
if [ $want_ci -eq 1 ]; then
  if [ -f "$target/.github/workflows/loopwright-gate.yml" ]; then echo "    = .github/workflows/loopwright-gate.yml exists — left untouched"
  else echo "    + .github/workflows/loopwright-gate.yml"; fi
  outside=1
fi
[ $outside -eq 0 ] && echo "    (none)"
echo "  git hooks: core.hooksPath NOT changed — wire yourself: git config core.hooksPath .claude/githooks (or chain from husky/lefthook)"
echo "  post-install: scripts/detect-commands.sh --write (fills loop-config.json commands.* + delivery.base: gh repo view, else origin/HEAD, else main); secret-scan.mjs --baseline (tracked files only)"
if [ $dry -eq 1 ]; then echo "dry-run: nothing written"; exit 0; fi

# ---- write -----------------------------------------------------------------------------------
copy_rel() { mkdir -p "$(dirname "$dest/$1")" && cp "$(src_of "$1")" "$dest/$1"; }
write_settings_fresh() {
  if [ -n "$only" ] && command -v node >/dev/null 2>&1; then
    node "$here/scripts/merge-settings.mjs" - "$src/settings.json" --only "$only" > "$dest/settings.json"
  else
    cp "$src/settings.json" "$dest/settings.json"
  fi
}
if [ "$mode" = "merge" ]; then
  mkdir -p "$dest"
  while IFS= read -r rel; do
    [ -z "$rel" ] && continue
    if [ "$rel" = "settings.json" ]; then write_settings_fresh; else copy_rel "$rel"; fi
  done <<< "$plan_add"
  while IFS= read -r rel; do
    [ -z "$rel" ] && continue
    alt="$dest/$(dirname "$rel")/loopwright-$(basename "$rel")"
    cp "$(src_of "$rel")" "$alt"; echo "kept yours: $rel — ours written as ${alt#"$dest"/}"
  done <<< "$plan_rename"
  if [ -f "$dest/settings.json" ] && ! printf '%s' "$plan_add" | grep -qx settings.json; then
    if command -v node >/dev/null 2>&1 && merged="$(node "$here/scripts/merge-settings.mjs" "$dest/settings.json" "$src/settings.json" ${only:+--only "$only"})"; then
      printf '%s\n' "$merged" > "$dest/settings.json"
      echo "settings.json: merged (your hooks/allow kept; profile hooks appended; deny unioned)"
    else
      cp "$src/settings.json" "$dest/loopwright-settings.json"
      echo "settings.json: could not merge (node missing or invalid JSON) — ours written as loopwright-settings.json; merge by hand" >&2
    fi
  fi
  if [ -f "$target/CLAUDE.md" ]; then append_section "$target/CLAUDE.md"
  elif [ -f "$dest/CLAUDE.md" ]; then append_section "$dest/CLAUDE.md"
  elif [ $want_loop -eq 1 ]; then cp "$src/CLAUDE.md" "$dest/CLAUDE.md"
  else append_section "$dest/CLAUDE.md"; fi
  echo "merge: $(count "$plan_add") file(s) added, $(count "$plan_skip") existing left untouched, $(count "$plan_rename") written under a loopwright- prefix"
else
  bak=""
  if non_empty "$dest"; then
    bak="${dest}.bak-$(date -u +%Y%m%dT%H%M%SZ)"
    [ -e "$bak" ] && bak="${bak}-$$"
    echo "backing up existing $dest -> $bak"
    mv "$dest" "$bak"
  fi
  ok=1
  mkdir -p "$dest" || ok=0
  if [ $ok -eq 1 ]; then
    while IFS= read -r rel; do
      [ -z "$rel" ] && continue
      if [ "$rel" = "settings.json" ]; then write_settings_fresh || { ok=0; break; }
      else copy_rel "$rel" || { ok=0; break; }; fi
    done <<< "$plan_add"
  fi
  if [ $ok -eq 0 ]; then
    echo "skeleton copy into $dest failed" >&2
    if [ -n "$bak" ]; then rm -rf "$dest"; mv "$bak" "$dest"; echo "rolled back: restored the original $dest from $bak" >&2; fi
    exit 1
  fi
  if [ "$mode" = "force" ] && [ -n "$bak" ]; then
    restored=""
    if [ -d "$bak/ledger" ] && [ -d "$dest/ledger" ]; then cp -r "$bak/ledger/." "$dest/ledger/"; restored="ledger/"; fi
    for f in "$dest"/*.md; do
      [ -f "$f" ] || continue
      name="$(basename "$f")"
      if [ -f "$bak/$name" ] && ! grep -q 'Harness-Version:' "$f"; then cp "$bak/$name" "$dest/$name"; restored="$restored $name"; fi
    done
    echo "restored from backup:${restored:+ }${restored:-nothing (backup had no state files)}"
    echo "everything else is a fresh copy; the old files remain in $bak"
  fi
  if [ -f "$target/CLAUDE.md" ]; then append_section "$target/CLAUDE.md"
  elif [ $want_loop -eq 1 ]; then cp "$src/CLAUDE.md" "$dest/CLAUDE.md"
  else append_section "$dest/CLAUDE.md"; fi
fi

chmod +x "$dest/scripts/"*.sh "$dest/githooks/"* "$dest/hooks/"*.mjs 2>/dev/null || true

if [ $want_loop -eq 1 ]; then
  root_ignore="$target/.gitignore"
  for line in ".claude/loop.json" ".claude/.runtime/"; do
    if ! { [ -f "$root_ignore" ] && grep -qxF "$line" "$root_ignore"; }; then
      { [ -f "$root_ignore" ] && [ -n "$(tail -c1 "$root_ignore")" ] && echo; echo "$line"; } >> "$root_ignore"
    fi
  done
  echo "root .gitignore: .claude/loop.json + .claude/.runtime/ ensured (per-machine state stays untracked)"
fi

CLAUDE_PROJECT_DIR="$target" bash "$dest/scripts/detect-commands.sh" --write 2>/dev/null || echo "detect-commands: skipped (node missing?) — set commands.* in $dest/hooks/loop-config.json by hand"

if command -v node >/dev/null 2>&1 && git -C "$target" rev-parse --git-dir >/dev/null 2>&1 \
   && [ -n "$(git -C "$target" ls-files -- . ':(exclude).claude' 2>/dev/null | head -n1)" ]; then
  (cd "$target" && node .claude/hooks/secret-scan.mjs --baseline) || true
  echo "secret baseline: review the '# baseline' block in $dest/hooks/secret-allowlist.txt — a real key belongs in a secret store, rotated"
fi

if [ $want_ci -eq 1 ] && [ -f "$ci_src" ]; then
  ci_dst="$target/.github/workflows/loopwright-gate.yml"
  if [ -f "$ci_dst" ]; then echo "CI: $ci_dst already exists — left untouched (diff against $ci_src if you want the current gate)"
  else mkdir -p "$(dirname "$ci_dst")" && cp "$ci_src" "$ci_dst" && echo "CI: installed .github/workflows/loopwright-gate.yml (PR gate: secret sweep, check --fast, tests; loop-only steps skip themselves when absent)"; fi
fi

echo "Installed profile '$profile' into $dest/"
if [ $want_loop -eq 0 ]; then
  echo "Next: read $dest/README.md; wire the pre-commit gate yourself (git config core.hooksPath .claude/githooks — or chain it from husky/lefthook);"
  echo "      try /quick. Add the loop later: new-harness.sh . --merge --with loop,ci --dry-run"
elif [ "$mode" = "merge" ]; then
  echo "Next (existing repo): fill the {{PLACEHOLDERS}} in the journal files that were added — GOAL.md (backlog-merged-with-CI-green criteria),"
  echo "STATE.md (Milestone: M-adopt), CODEMAP.md (from the code tree), TASKS.md (from the backlog); skip DESIGN.md's keystone/build-order and DECISIONS D2."
else
  echo "Next: fill the {{PLACEHOLDERS}} in CLAUDE.md, DESIGN.md, GOAL.md, STATE.md, PROGRESS.md, DECISIONS.md, TASKS.md, README.md,"
  echo "and generate one agents/<name>.md (+ manifests/<name>.jsonl) per component-owner (see the skill's references/agent-roster.md)."
fi
[ $want_loop -eq 1 ] && echo "Leave verbatim: WORKFLOW.md, settings.json, hooks/, scripts/, githooks/, manifests/ seeds, ledger/, and the spine agents."
echo "Check nothing was missed:  grep -rn '{{' \"$dest\""
