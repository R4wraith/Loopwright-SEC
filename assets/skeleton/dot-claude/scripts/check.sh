#!/usr/bin/env bash
# Lint + dependency audit + secret sweep.
#   default (full): milestone/pre-push (verify tier T3 — tiers are defined in
#     .claude/commands/loop.md step 5).
#   --fast: per-slice path (T0-T2) — skips network dependency audits and semgrep, and skips
#     a language's lint pass when no changed file touches that language.
#   --print-changed: debug — print the computed changed-file set (one per line) and exit,
#     without running any lint/audit. Works with or without --fast.
#
# --fast's changed-file set is computed the SAME way as run-tests.sh --changed: diff against
# `git merge-base HEAD origin/main`/`main` (falling back to HEAD~1), UNIONED with the working
# tree/index diff — so a slice that's already been COMMITTED (clean working tree) still gets
# linted, not silently skipped. The fallback keeps a base-less repo still resolving to the
# working-tree diff rather than an empty set.
#
# Secret sweep: runs in BOTH modes, over every tracked line outside .claude/hooks/ (the
# harness's own pattern file and test fixtures live there and are secret-shaped by design).
# Engine: `node hooks/secret-scan.mjs --stdin` — the same rules (secret-patterns.txt,
# 3-field NAME/FLAGS/JS-regex format) and `# pragma: allowlist secret` suppression as the
# pre-commit gate — with a pure-grep fallback when node is absent. A missing
# secret-patterns.txt FAILS the run (exit non-zero, explicit line) — never a silent no-op;
# outside a git repo an explicit SKIP line is printed (git grep needs tracked files).
#
# Unrecognized stack: a full run that detects no known stack (cargo/go/npm/python) and no
# .claude/scripts/test-cmd override exits non-zero rather than printing "check: PASS" having
# checked nothing. --fast stays scoped-only (its whole point is to skip work outside the
# touched slice) and does not hard-fail on "nothing in this diff maps to a toolchain" — see
# run-tests.sh's header for the same escape hatch documented once.
root="${CLAUDE_PROJECT_DIR:-$(git rev-parse --show-toplevel 2>/dev/null || pwd)}"
cd "$root" || { echo "cannot resolve project root" >&2; exit 1; }
set -uo pipefail
mode="full"
print_changed=0
for a in "$@"; do
  case "$a" in
    --fast) mode="fast" ;;
    --print-changed) print_changed=1 ;;
  esac
done
s=0; run(){ echo "--> $*"; "$@" || s=1; }

changed_files=""
if { [ "$mode" = "fast" ] || [ "$print_changed" -eq 1 ]; } && command -v git >/dev/null 2>&1 && git rev-parse --git-dir >/dev/null 2>&1; then
  base="$(git merge-base HEAD origin/main 2>/dev/null || git merge-base HEAD main 2>/dev/null || git rev-parse HEAD~1 2>/dev/null || echo "")"
  changed_files="$(
    { [ -n "$base" ] && git diff --name-only "$base" -- . 2>/dev/null
      git diff --name-only --cached -- . 2>/dev/null
      git diff --name-only -- . 2>/dev/null
    } | sort -u | sed '/^$/d'
  )"
fi
if [ "$print_changed" -eq 1 ]; then
  printf '%s\n' "$changed_files" | sed '/^$/d'
  exit 0
fi
touched(){ [ "$mode" = "full" ] || printf '%s\n' "$changed_files" | grep -qE "$1"; }

matched=""
if [ -f Cargo.toml ] && command -v cargo >/dev/null 2>&1; then
  matched=1
  if touched '\.rs$|Cargo\.toml$'; then
    run cargo fmt --all -- --check
    run cargo clippy --all-targets --all-features -- -D warnings
  fi
  if [ "$mode" = "full" ]; then
    command -v cargo-audit >/dev/null 2>&1 && run cargo audit || echo "    (cargo-audit not installed)"
  fi
fi
if [ -f go.mod ] && command -v go >/dev/null 2>&1; then
  matched=1
  touched '\.go$' && run go vet ./...
fi
if [ -f package.json ] && command -v npm >/dev/null 2>&1; then
  matched=1
  if [ "$mode" = "full" ]; then
    run npm audit --audit-level=high
  fi
fi
# Python: pyproject.toml/setup.py/pytest.ini/tests/ counts as a recognized stack;
# lint with ruff when available (cheap, no network).
if [ -f pyproject.toml ] || [ -f setup.py ] || [ -f pytest.ini ] || [ -d tests ]; then
  matched=1
  if command -v ruff >/dev/null 2>&1 && touched '\.py$'; then
    run ruff check .
  fi
fi
# Escape hatch: a project-registered override always counts as matched.
[ -x .claude/scripts/test-cmd ] && matched=1
if [ "$mode" = "full" ]; then
  if command -v semgrep >/dev/null 2>&1; then
    if [ -f .claude/semgrep.yml ]; then
      run semgrep --error --config .claude/semgrep.yml .
    else
      echo "    (skipping semgrep: .claude/semgrep.yml not found — restore it from the skeleton)"
    fi
  else
    echo "    (semgrep not installed — SAST skipped)"
  fi
fi
pat=".claude/hooks/secret-patterns.txt"
if [ ! -f "$pat" ]; then
  echo "FAIL: secret sweep cannot run — $pat missing (restore it from the skeleton)"
  s=1
elif command -v git >/dev/null 2>&1 && git rev-parse --git-dir >/dev/null 2>&1; then
  tracked="$(git grep -nI -e '' -- . ':(exclude).claude/hooks' 2>/dev/null)"
  if [ -n "$tracked" ]; then
    if command -v node >/dev/null 2>&1 && [ -f .claude/hooks/secret-scan.mjs ]; then
      printf '%s\n' "$tracked" | node .claude/hooks/secret-scan.mjs --stdin \
        || { echo "FAIL: secret-shaped string in tracked files (rule on stderr; locate via git grep)"; s=1; }
    else
      # Fallback: extract the regex field (3rd+) from the rule file; i-flagged rules run with -i.
      cs="$(awk '!/^[[:space:]]*#/ && NF>=3 && $2 !~ /i/ { sub(/^[^[:space:]]+[[:space:]]+[^[:space:]]+[[:space:]]+/, ""); print }' "$pat")"
      ci="$(awk '!/^[[:space:]]*#/ && NF>=3 && $2 ~ /i/ { sub(/^[^[:space:]]+[[:space:]]+[^[:space:]]+[[:space:]]+/, ""); print }' "$pat")"
      hit=0
      [ -n "$cs" ] && printf '%s\n' "$tracked" | grep -E -f <(printf '%s\n' "$cs") | grep -qv 'pragma: allowlist secret' && hit=1
      [ -n "$ci" ] && printf '%s\n' "$tracked" | grep -Ei -f <(printf '%s\n' "$ci") | grep -qv 'pragma: allowlist secret' && hit=1
      [ "$hit" -eq 1 ] && { echo "FAIL: secret-shaped string in tracked files (grep fallback — install node for rule names)"; s=1; }
    fi
  fi
else
  echo "    (secret sweep SKIPPED: not a git repo — git grep needs tracked files)"
fi
if [ "$mode" = "full" ] && [ -z "$matched" ]; then
  echo "check: FAIL — no recognized stack (cargo/go/npm/python) and no .claude/scripts/test-cmd override; nothing was checked beyond the secret sweep"
  s=1
fi
[ "$s" -eq 0 ] && echo "check: PASS" || echo "check: FAIL"
exit $s
