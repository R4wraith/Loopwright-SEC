#!/usr/bin/env bash
# Run the project's test suite. Default: full suite.
# --changed[=<base>] | --base <ref>: per-slice fast path (verify tiers T0-T2; the full,
#   unscoped run is reserved for milestone T3 — tiers defined in .claude/commands/loop.md
#   step 5). Base defaults to the merge-base with the base branch
#   (scripts/base-ref.sh: delivery.base in loop-config.json, else origin/HEAD, else main; HEAD~1 only
#   with a printed reason).
#
# Commands (G8): .claude/hooks/loop-config.json `commands.test` / `commands.test_changed`
# win when set (`scripts/detect-commands.sh --write` fills them at install). `{base}` in
# test_changed is replaced by the merge-base commit and the same value is exported as
# $LOOPWRIGHT_BASE — so `pnpm turbo run test --filter=...[{base}]` or
# `npx nx affected -t test --base={base}` scope to changed packages. Empty = auto-detect:
# cargo / go (changed packages only) / npm|pnpm|yarn|bun / pytest. HONEST SCOPING NOTE for
# auto mode: --changed gates per TOOLCHAIN — a toolchain none of whose files changed is
# skipped, one that did runs its FULL suite (only Go and a configured test_changed are
# truly scoped).
#
# Standalone (G18): an absent loop-config.json / node / flaky.mjs prints one `SKIP:` line and
# the run continues; only a red suite (or no runnable stack at all) fails.
#
# Escape hatch: an executable .claude/scripts/test-cmd counts as a matched stack and is run
# as the test runner; in --changed mode it receives `--changed <base>`.
#
# Flaky quarantine (G8): .claude/hooks/flaky-tests.txt lists test names. A red run whose
# failure output names a listed test is retried ONCE; green on retry, or red with ONLY
# listed tests failing, is reported `tests: PASS` plus a `low`/`flaky` FINDINGS row
# (hooks/flaky.mjs). Unlisted failures are never retried; unattributable output never
# passes. A quarantined test therefore cannot fail a gate by itself and is recorded, not
# looped on until green.
#
# Test discipline (binds to every green claim; see agents/test-engineer.md):
#   - Red before green: before trusting a new test's pass, run a command that can show it
#     fail (the single test file, pre-fix) — a test never seen red proves nothing.
#   - Never weaken or delete a test to go green (quarantine is a record, not a fix).
#   - No tautological assertions: expected values come from an independent source of truth.
root="${CLAUDE_PROJECT_DIR:-$(git rev-parse --show-toplevel 2>/dev/null || pwd)}"
cd "$root" || { echo "cannot resolve project root" >&2; exit 1; }
set -uo pipefail
mode="full"
base=""
while [ $# -gt 0 ]; do
  case "$1" in
    --changed) mode="changed"; shift ;;
    --changed=*) mode="changed"; base="${1#--changed=}"; shift ;;
    --base) mode="changed"; base="${2:-}"; shift 2 ;;
    *) shift ;;
  esac
done

# Configured commands (empty when node or the config is absent — auto-detect then).
cfg_test=""; cfg_changed=""
if ! command -v node >/dev/null 2>&1; then
  echo "SKIP: node not installed — commands.* in loop-config.json ignored, flaky quarantine off"
elif [ ! -f .claude/hooks/loop-config.json ]; then
  echo "SKIP: .claude/hooks/loop-config.json absent — auto-detecting the test command"
else
  cfg_test="$(node -e 'try{const c=JSON.parse(require("fs").readFileSync(".claude/hooks/loop-config.json","utf8")).commands||{};process.stdout.write(String(c.test||""))}catch{}' 2>/dev/null)"
  cfg_changed="$(node -e 'try{const c=JSON.parse(require("fs").readFileSync(".claude/hooks/loop-config.json","utf8")).commands||{};process.stdout.write(String(c.test_changed||""))}catch{}' 2>/dev/null)"
fi

# G19: the base branch comes from scripts/base-ref.sh (delivery.base / origin/HEAD), never a
# hardcoded origin/main; its HEAD~1 fallback prints the reason on stderr.
resolve_base() {
  if [ -f .claude/scripts/base-ref.sh ]; then bash .claude/scripts/base-ref.sh; return 0; fi
  echo "SKIP: .claude/scripts/base-ref.sh absent — base = origin/main|main, else HEAD~1" >&2
  git merge-base HEAD origin/main 2>/dev/null || git merge-base HEAD main 2>/dev/null || git rev-parse HEAD~1 2>/dev/null || echo ""
}
changed_files=""
if command -v git >/dev/null 2>&1 && git rev-parse --git-dir >/dev/null 2>&1; then
  if [ -z "$base" ]; then
    base="$(resolve_base)"
  fi
  if [ "$mode" = "changed" ]; then
    changed_files="$(
      { [ -n "$base" ] && git diff --name-only "$base" -- . 2>/dev/null
        git diff --name-only --cached -- . 2>/dev/null
        git diff --name-only -- . 2>/dev/null
      } | sort -u | sed '/^$/d'
    )"
  fi
fi
export LOOPWRIGHT_BASE="$base"

pm="npm"
[ -f pnpm-lock.yaml ] && pm="pnpm"
[ -f yarn.lock ] && pm="yarn"
{ [ -f bun.lockb ] || [ -f bun.lock ]; } && pm="bun"

# One attempt of the suite. Return code = suite status. Prints "nothing to test" cases.
run_suite() {
  local s=0 ran=0 matched=""
  if [ "$mode" = "changed" ]; then
    if [ -z "$changed_files" ]; then
      echo "run-tests.sh --changed: no changed files detected against base, nothing to test"; return 0
    fi
    if [ -n "$cfg_changed" ]; then
      local cmd="${cfg_changed//\{base\}/${base:-HEAD~1}}"
      echo "==> commands.test_changed: $cmd"; bash -c "$cmd" || s=1; return $s
    fi
    if [ -n "$cfg_test" ]; then
      echo "==> commands.test (full suite — no test_changed configured): $cfg_test"; bash -c "$cfg_test" || s=1; return $s
    fi
    if [ -f Cargo.toml ] && command -v cargo >/dev/null 2>&1 \
       && printf '%s\n' "$changed_files" | grep -qE '\.rs$|Cargo\.toml$'; then
      echo "==> cargo test (full suite — triggered by changed .rs/Cargo.toml)"; cargo test --all || s=1; ran=1
    fi
    if [ -f go.mod ] && command -v go >/dev/null 2>&1 \
       && printf '%s\n' "$changed_files" | grep -q '\.go$'; then
      local pkgs
      pkgs="$(printf '%s\n' "$changed_files" | grep '\.go$' | xargs -r -n1 dirname 2>/dev/null | sort -u | sed 's#^#./#')"
      if [ -n "$pkgs" ]; then
        echo "==> go test (changed packages)"; go test $pkgs || s=1; ran=1
      fi
    fi
    if [ -f package.json ] && command -v "$pm" >/dev/null 2>&1 \
       && printf '%s\n' "$changed_files" | grep -qE '\.(m|c)?[jt]sx?$'; then
      echo "==> $pm test (full suite — triggered by changed JS/TS; set commands.test_changed for turbo/nx scoping)"; "$pm" test --silent || s=1; ran=1
    fi
    if { [ -f pyproject.toml ] || [ -f setup.py ] || [ -f pytest.ini ] || [ -d tests ]; } \
       && command -v pytest >/dev/null 2>&1 \
       && printf '%s\n' "$changed_files" | grep -qE '\.py$'; then
      echo "==> pytest (full suite — triggered by changed .py)"; pytest || s=1; ran=1
    fi
    if [ "$ran" -eq 0 ] && [ -x .claude/scripts/test-cmd ]; then
      echo "==> .claude/scripts/test-cmd --changed ${base:-HEAD~1} (project override)"; .claude/scripts/test-cmd --changed "${base:-HEAD~1}" || s=1; ran=1
    fi
    [ "$ran" -eq 0 ] && echo "run-tests.sh --changed: no changed files map to a known test toolchain, nothing to test"
    return $s
  fi
  if [ -n "$cfg_test" ]; then
    echo "==> commands.test: $cfg_test"; bash -c "$cfg_test" || s=1; return $s
  fi
  [ -f Cargo.toml ]   && command -v cargo >/dev/null 2>&1 && { echo "==> cargo test"; cargo test --all || s=1; matched=1; }
  [ -f go.mod ]       && command -v go    >/dev/null 2>&1 && { echo "==> go test";    go test ./...   || s=1; matched=1; }
  [ -f package.json ] && command -v "$pm" >/dev/null 2>&1 && { echo "==> $pm test";   "$pm" test --silent || s=1; matched=1; }
  { [ -f pyproject.toml ] || [ -f setup.py ] || [ -f pytest.ini ] || [ -d tests ]; } \
    && command -v pytest >/dev/null 2>&1 && { echo "==> pytest"; pytest || s=1; matched=1; }
  [ -x .claude/scripts/test-cmd ] && { echo "==> .claude/scripts/test-cmd"; .claude/scripts/test-cmd || s=1; matched=1; }
  [ -z "$matched" ] && { echo "tests: FAIL — no recognized stack (cargo/go/npm/pytest), no commands.test in loop-config.json and no .claude/scripts/test-cmd override; nothing was tested"; s=1; }
  return $s
}

quarantine=".claude/hooks/flaky-tests.txt"
has_quarantine=0
if [ -f "$quarantine" ] && grep -qvE '^\s*(#|$)' "$quarantine"; then
  if command -v node >/dev/null 2>&1 && [ -f .claude/hooks/flaky.mjs ]; then has_quarantine=1
  else echo "SKIP: flaky quarantine listed in $quarantine but node/hooks/flaky.mjs absent — no retry"; fi
fi

out="$(mktemp 2>/dev/null || echo "${TMPDIR:-/tmp}/run-tests.$$")"
trap 'rm -f "$out"' EXIT
run_suite 2>&1 | tee "$out"; s=${PIPESTATUS[0]}

if [ "$s" -ne 0 ] && [ "$has_quarantine" -eq 1 ]; then
  verdict="$(node .claude/hooks/flaky.mjs --classify --quarantine "$quarantine" < "$out")"
  v="$(printf '%s\n' "$verdict" | head -n1)"
  names=()
  while IFS= read -r n; do [ -n "$n" ] && names+=("$n"); done < <(printf '%s\n' "$verdict" | tail -n +2)
  if [ "$v" = "only" ] || [ "$v" = "some" ]; then
    echo "==> quarantined test(s) in the failure output ($v): ${names[*]} — retrying once"
    run_suite 2>&1 | tee "$out"; s2=${PIPESTATUS[0]}
    if [ "$s2" -eq 0 ]; then
      node .claude/hooks/flaky.mjs --record "red then green on retry" "${names[@]}"
      s=0
    else
      v2="$(node .claude/hooks/flaky.mjs --classify --quarantine "$quarantine" < "$out" | head -n1)"
      if [ "$v2" = "only" ]; then
        node .claude/hooks/flaky.mjs --record "red on both runs, only quarantined tests failed" "${names[@]}"
        echo "==> only quarantined tests failed — not a gate failure (recorded in FINDINGS.md)"
        s=0
      fi
    fi
  fi
fi
[ "$s" -eq 0 ] && echo "tests: PASS" || echo "tests: FAIL"
exit $s
