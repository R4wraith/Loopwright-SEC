#!/usr/bin/env bash
# Lint + typecheck + secret sweep. NO NETWORK in any gate mode (G8).
#   --fast: per-slice path (T0-T2) — skips semgrep, and skips a language's lint pass when no
#     changed file touches that language.
#   default (full): milestone (T3) — every lint pass + semgrep (local SAST).
#   --deep: full + the NETWORK dependency audits (npm audit / cargo audit). Never part of a
#     gate (pre-push, CI, T3 run the default); run it on demand or in a scheduled job, and
#     record a triaged advisory as an `accepted` F# row rather than re-failing on it.
#   --print-changed: debug — print the computed changed-file set and exit.
#
# Commands (G8): loop-config.json `commands.lint` / `commands.typecheck`, when set, run in
# every mode instead of the auto-detected linters (`scripts/detect-commands.sh --write`
# fills them). Empty = auto: cargo fmt/clippy, go vet, ruff.
#
# The changed-file set is computed the SAME way as run-tests.sh --changed: diff against
# the merge-base with the base branch (`scripts/base-ref.sh`: `delivery.base` in loop-config.json, else origin/HEAD, else main; HEAD~1 only with a printed reason), UNIONED with the working
# tree/index diff — so a slice that's already been COMMITTED still gets linted.
#
# Secret sweep (G6): runs in every mode over the lines ADDED since that same merge-base
# (committed + staged + working tree), never over every tracked line — a brownfield repo's
# pre-existing secret-shaped strings are the baseline's business (`secret-scan.mjs
# --baseline`), not this gate's. Engine: `node hooks/secret-scan.mjs --diff` — the same
# rules, default exclusions (.env*, *.example, fixtures/, __snapshots__/, JWT/password rules
# off in test files), secret-allowlist.txt and `# pragma: allowlist secret` as the
# pre-commit gate and CI — with a pure-grep fallback (no per-file exclusions) when node is
# absent. A missing secret-patterns.txt FAILS the run; outside a git repo it is SKIPPED loudly.
#
# Standalone (G18): every optional dependency that is absent (loop-config.json, node, semgrep,
# the toolchains) prints one `SKIP:` line and the run continues; only a real problem fails.
# `.claude/hooks/` is excluded (pattern file + test fixtures are secret-shaped by design).
#
# Unrecognized stack: a full run that detects no known stack (cargo/go/npm/python), no
# commands.* and no .claude/scripts/test-cmd override exits non-zero rather than printing
# "check: PASS" having checked nothing. --fast stays scoped-only.
root="${CLAUDE_PROJECT_DIR:-$(git rev-parse --show-toplevel 2>/dev/null || pwd)}"
cd "$root" || { echo "cannot resolve project root" >&2; exit 1; }
set -uo pipefail
mode="full"
deep=0
print_changed=0
for a in "$@"; do
  case "$a" in
    --fast) mode="fast" ;;
    --deep) deep=1 ;;
    --print-changed) print_changed=1 ;;
  esac
done
s=0; run(){ echo "--> $*"; "$@" || s=1; }
runsh(){ echo "--> $1"; bash -c "$1" || s=1; }

# G19: the base branch comes from scripts/base-ref.sh (delivery.base / origin/HEAD), never a
# hardcoded origin/main; its HEAD~1 fallback prints the reason on stderr.
resolve_base() {
  if [ -f .claude/scripts/base-ref.sh ]; then bash .claude/scripts/base-ref.sh; return 0; fi
  echo "SKIP: .claude/scripts/base-ref.sh absent — base = origin/main|main, else HEAD~1" >&2
  git merge-base HEAD origin/main 2>/dev/null || git merge-base HEAD main 2>/dev/null || git rev-parse HEAD~1 2>/dev/null || echo ""
}
in_git=0
command -v git >/dev/null 2>&1 && git rev-parse --git-dir >/dev/null 2>&1 && in_git=1
base=""
changed_files=""
if [ "$in_git" -eq 1 ]; then
  base="$(resolve_base)"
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

cfg_lint=""; cfg_type=""
if ! command -v node >/dev/null 2>&1; then
  echo "SKIP: node not installed — commands.* in loop-config.json ignored, secret sweep uses the grep fallback"
elif [ ! -f .claude/hooks/loop-config.json ]; then
  echo "SKIP: .claude/hooks/loop-config.json absent — auto-detecting lint/typecheck"
else
  cfg_lint="$(node -e 'try{const c=JSON.parse(require("fs").readFileSync(".claude/hooks/loop-config.json","utf8")).commands||{};process.stdout.write(String(c.lint||""))}catch{}' 2>/dev/null)"
  cfg_type="$(node -e 'try{const c=JSON.parse(require("fs").readFileSync(".claude/hooks/loop-config.json","utf8")).commands||{};process.stdout.write(String(c.typecheck||""))}catch{}' 2>/dev/null)"
fi

matched=""
[ -n "$cfg_lint" ] && { matched=1; runsh "$cfg_lint"; }
[ -n "$cfg_type" ] && { matched=1; runsh "$cfg_type"; }
if [ -f Cargo.toml ] && command -v cargo >/dev/null 2>&1; then
  matched=1
  if [ -z "$cfg_lint" ] && touched '\.rs$|Cargo\.toml$'; then
    run cargo fmt --all -- --check
    run cargo clippy --all-targets --all-features -- -D warnings
  fi
  if [ "$deep" -eq 1 ]; then
    command -v cargo-audit >/dev/null 2>&1 && run cargo audit || echo "    (cargo-audit not installed)"
  fi
fi
if [ -f go.mod ] && command -v go >/dev/null 2>&1; then
  matched=1
  [ -z "$cfg_lint" ] && touched '\.go$' && run go vet ./...
fi
if [ -f package.json ]; then
  matched=1
  if [ "$deep" -eq 1 ] && command -v npm >/dev/null 2>&1; then
    run npm audit --audit-level=high
  fi
fi
# Python: pyproject.toml/setup.py/pytest.ini/tests/ counts as a recognized stack;
# lint with ruff when available (cheap, no network).
if [ -f pyproject.toml ] || [ -f setup.py ] || [ -f pytest.ini ] || [ -d tests ]; then
  matched=1
  if [ -z "$cfg_lint" ] && command -v ruff >/dev/null 2>&1 && touched '\.py$'; then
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
      echo "SKIP: semgrep — .claude/semgrep.yml not found (restore it from the skeleton)"
    fi
  else
    echo "SKIP: semgrep not installed (SAST)"
  fi
fi
[ "$deep" -eq 0 ] && echo "SKIP: dependency audits skipped — network; run check.sh --deep on demand"

pat=".claude/hooks/secret-patterns.txt"
if [ ! -f "$pat" ]; then
  echo "FAIL: secret sweep cannot run — $pat missing (restore it from the skeleton)"
  s=1
elif [ "$in_git" -eq 1 ]; then
  # Added lines since the merge-base: committed on this branch + staged + working tree.
  # No base (single-commit repo): diff against the empty tree, i.e. everything is "added".
  from="${base:-4b825dc642cb6eb9a060e54bf8d69288fbee4904}"
  added="$(
    { git diff -U0 --no-color "$from" -- . ':(exclude).claude/hooks' 2>/dev/null
      git diff -U0 --no-color --cached -- . ':(exclude).claude/hooks' 2>/dev/null
      git diff -U0 --no-color -- . ':(exclude).claude/hooks' 2>/dev/null
    }
  )"
  echo "--> secret sweep (lines added since ${base:+merge-base }${base:-the empty tree})"
  if [ -n "$added" ]; then
    if command -v node >/dev/null 2>&1 && [ -f .claude/hooks/secret-scan.mjs ]; then
      printf '%s\n' "$added" | node .claude/hooks/secret-scan.mjs --diff \
        || { echo "FAIL: secret-shaped string in added lines (rule on stderr)"; s=1; }
    else
      # Fallback: regex field (3rd+) from the rule file over the added lines; i-flagged rules -i.
      cs="$(awk '!/^[[:space:]]*#/ && NF>=3 && $2 !~ /i/ { sub(/^[^[:space:]]+[[:space:]]+[^[:space:]]+[[:space:]]+/, ""); print }' "$pat")"
      ci="$(awk '!/^[[:space:]]*#/ && NF>=3 && $2 ~ /i/ { sub(/^[^[:space:]]+[[:space:]]+[^[:space:]]+[[:space:]]+/, ""); print }' "$pat")"
      scan="$(printf '%s\n' "$added" | grep -E '^\+' | grep -Ev '^\+\+\+ ' | sed 's/^+//' | grep -Eiv '#[[:space:]]*pragma:[[:space:]]*allowlist secret')"
      hit=0
      [ -n "$cs" ] && printf '%s\n' "$scan" | grep -E -f <(printf '%s\n' "$cs") >/dev/null && hit=1
      [ -n "$ci" ] && printf '%s\n' "$scan" | grep -Ei -f <(printf '%s\n' "$ci") >/dev/null && hit=1
      [ "$hit" -eq 1 ] && { echo "FAIL: secret-shaped string in added lines (grep fallback — install node for rule names + exclusions)"; s=1; }
    fi
  fi
else
  echo "SKIP: secret sweep — not a git repo (the sweep is diff-based)"
fi
if [ "$mode" = "full" ] && [ -z "$matched" ]; then
  echo "check: FAIL — no recognized stack (cargo/go/npm/python), no commands.* in loop-config.json and no .claude/scripts/test-cmd override; nothing was checked beyond the secret sweep"
  s=1
fi
[ "$s" -eq 0 ] && echo "check: PASS" || echo "check: FAIL"
exit $s
