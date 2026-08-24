#!/usr/bin/env bash
# base-ref.sh — the ONE place the base branch is resolved (G19). Every script that diffs
# "against the base" (check.sh, run-tests.sh, check-gate.sh --ci, CI) calls this instead of
# hardcoding origin/main, so master/develop/trunk repos test the right changed set.
#
#   bash .claude/scripts/base-ref.sh          -> merge-base commit of HEAD and the base (stdout)
#   bash .claude/scripts/base-ref.sh --name   -> the base branch NAME
#   bash .claude/scripts/base-ref.sh --ref    -> the ref used for the diff (origin/<base> or <base>)
#
# Name resolution, first hit wins:
#   1. $LOOPWRIGHT_BASE_BRANCH            (CI sets it from github.base_ref; ad-hoc override)
#   2. .claude/hooks/loop-config.json     delivery.base (written at install by detect-commands.sh --write)
#   3. git symbolic-ref refs/remotes/origin/HEAD   (the remote's default branch, if fetched)
#   4. main
# Merge-base: origin/<base>, else the local <base>; when neither exists the fallback is HEAD~1
# and the REASON is printed on stderr (never silently) — a shallow clone or a repo with no base
# branch checked out gets a one-commit diff, and says so.
root="${CLAUDE_PROJECT_DIR:-$(git rev-parse --show-toplevel 2>/dev/null || pwd)}"
cd "$root" || { echo "cannot resolve project root" >&2; exit 1; }
set -uo pipefail
what="sha"
for a in "$@"; do case "$a" in --name) what="name" ;; --ref) what="ref" ;; esac; done

name="${LOOPWRIGHT_BASE_BRANCH:-}"
src="env"
if [ -z "$name" ] && [ -f .claude/hooks/loop-config.json ]; then
  if command -v node >/dev/null 2>&1; then
    name="$(node -e 'try{const d=JSON.parse(require("fs").readFileSync(".claude/hooks/loop-config.json","utf8")).delivery||{};const b=String(d.base||"");process.stdout.write(/^[A-Za-z0-9._\/-]+$/.test(b)?b:"")}catch{}' 2>/dev/null)"
  else
    name="$(tr -d '\n' < .claude/hooks/loop-config.json | sed -n 's/.*"delivery"[^}]*"base"[[:space:]]*:[[:space:]]*"\([A-Za-z0-9._\/-]*\)".*/\1/p')"
  fi
  src="loop-config"
fi
if [ -z "$name" ]; then
  name="$(git symbolic-ref -q --short refs/remotes/origin/HEAD 2>/dev/null | sed 's#^origin/##')"
  src="origin/HEAD"
fi
[ -n "$name" ] || { name="main"; src="default"; }
[ "$what" = "name" ] && { printf '%s\n' "$name"; exit 0; }

ref=""
git rev-parse -q --verify "refs/remotes/origin/$name" >/dev/null 2>&1 && ref="origin/$name"
[ -z "$ref" ] && git rev-parse -q --verify "refs/heads/$name" >/dev/null 2>&1 && ref="$name"
if [ "$what" = "ref" ]; then
  [ -n "$ref" ] && { printf '%s\n' "$ref"; exit 0; }
  echo "base-ref: no ref named '$name' (from $src) — fetch it: git fetch origin $name" >&2; exit 1
fi
sha=""
[ -n "$ref" ] && sha="$(git merge-base HEAD "$ref" 2>/dev/null || true)"
if [ -z "$sha" ]; then
  sha="$(git rev-parse -q --verify HEAD~1 2>/dev/null || true)"
  if [ -n "$sha" ]; then
    echo "base-ref: base '$name' (from $src) has no local ref or no merge-base with HEAD — falling back to HEAD~1 (one-commit diff). Fix: git fetch origin $name, or set delivery.base in .claude/hooks/loop-config.json" >&2
  else
    echo "base-ref: no base '$name' and no HEAD~1 (single commit) — empty base, whole tree counts as changed" >&2
    exit 1
  fi
fi
printf '%s\n' "$sha"
