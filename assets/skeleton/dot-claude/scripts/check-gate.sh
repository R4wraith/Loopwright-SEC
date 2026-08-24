#!/usr/bin/env bash
# Milestone gate: fail if any blocker/high finding in FINDINGS.md is unresolved.
# Resolved = status in {verified, closed, accepted} — PLUS a receipt, validated here:
#   - a `verified`/`closed` blocker/high row must carry `<verifier> · <re-run command>` in its
#     `verified` column (who independently re-verified, and the command that reproduces the
#     red→green evidence — e.g. `appsec-reviewer · pytest tests/test_query.py::test_f1`);
#   - an `accepted` blocker/high row must carry a non-empty rationale in `mitigation`.
# Honesty note on the trust boundary: this script validates RECEIPT FORMAT, deterministically.
# It cannot prove the receipt is true — FINDINGS.md is hand-edited markdown, so an operator
# willing to forge a verifier name and a command can still slip a row past it. The real
# authority for a `fixed → verified` flip is the independent re-verifier's fresh read
# (agents/reviewer.md); this gate exists to make casual gaming loud, not to be tamper-proof.
#
# --ci (G19, the PR workflow): FINDINGS.md is shared by every branch, so an open high row from
# someone else's branch must not fail THIS PR. loop-config.json `verify.ci_gate` (or
# $LOOPWRIGHT_CI_GATE) picks the behaviour:
#   warn  (default) every unresolved row is a `::warning::` annotation; exit 0.
#   block only rows INTRODUCED on this branch (added lines of `git diff <merge-base> -- FINDINGS.md`,
#         merge-base from scripts/base-ref.sh) are `::error::` and exit 1; inherited rows warn.
#         No resolvable base ⇒ every row counts, and the reason is printed.
# Without --ci (the local milestone gate) every row counts, exit 1 — unchanged.
root="${CLAUDE_PROJECT_DIR:-$(git rev-parse --show-toplevel 2>/dev/null || pwd)}"
cd "$root" || { echo "cannot resolve project root" >&2; exit 1; }
set -uo pipefail
F=".claude/FINDINGS.md"; ci=0
for a in "$@"; do case "$a" in --ci) ci=1 ;; -*) echo "unknown flag: $a" >&2; exit 1 ;; *) F="$a" ;; esac; done
[ -f "$F" ] || { echo "SKIP: gate — no FINDINGS.md at $F (standalone: findings live in the PR description)"; exit 0; }
# Columns (positional, frozen): | ID | sev | type | status | mitigation | verified | source |
# IDs: legacy F12 or collision-free F-<yyyymmdd>-<4hex> (tasks.mjs idPattern — keep in sync).
id_re='F(-[0-9]{8}-[0-9a-f]{4}|[0-9]+)'
bad="$(grep -E "^\|[[:space:]]*${id_re}[[:space:]]*\|" "$F" | awk -F'|' '
  function trim(x) { gsub(/^[[:space:]]+|[[:space:]]+$/, "", x); return x }
  { sev=trim($3); st=trim($5); mit=trim($6); ver=trim($7);
    if (sev != "blocker" && sev != "high") next;
    if (st != "verified" && st != "closed" && st != "accepted") { print "unresolved: " $0; next }
    if (st == "accepted") {
      if (mit == "" || mit == "—" || mit == "-") print "accepted without a rationale in the mitigation column: " $0;
      next
    }
    if (ver !~ /^[A-Za-z][A-Za-z0-9_-]* · ./) print "missing receipt (`verifier · re-run command` in the verified column): " $0;
  }')"

annotate() { local kind="$1"; while IFS= read -r l; do [ -n "$l" ] && printf "::%s file=%s::%s
" "$kind" "$F" "$l"; done <<< "$2"; }
if [ "$ci" -eq 1 ]; then
  gate_mode="${LOOPWRIGHT_CI_GATE:-}"
  if [ -z "$gate_mode" ] && [ -f .claude/hooks/loop-config.json ] && command -v node >/dev/null 2>&1; then
    gate_mode="$(node -e 'try{const v=JSON.parse(require("fs").readFileSync(".claude/hooks/loop-config.json","utf8")).verify||{};process.stdout.write(v.ci_gate==="block"?"block":"warn")}catch{process.stdout.write("warn")}' 2>/dev/null)"
  fi
  [ "$gate_mode" = "block" ] || gate_mode="warn"
  [ -n "$bad" ] || { echo "gate PASS (ci, $gate_mode): no unresolved blocker/high findings"; exit 0; }
  if [ "$gate_mode" = "warn" ]; then
    echo "gate WARN (ci, verify.ci_gate=warn): unresolved blocker/high rows — not failing the PR (set verify.ci_gate=block to fail on rows this branch adds):"
    annotate warning "$bad"
    exit 0
  fi
  # block: only rows this branch introduced fail the PR.
  base=""
  if [ -f .claude/scripts/base-ref.sh ]; then base="$(bash .claude/scripts/base-ref.sh)"
  else echo "SKIP: .claude/scripts/base-ref.sh absent — cannot scope to this branch; every row counts" >&2; fi
  introduced=""
  [ -n "$base" ] && introduced="$(git diff "$base" -- "$F" 2>/dev/null | grep -E "^\+\|[[:space:]]*${id_re}[[:space:]]*\|" | awk -F'|' '{gsub(/^[[:space:]]+|[[:space:]]+$/, "", $2); print $2}')"
  mine=""; theirs=""
  while IFS= read -r line; do
    [ -n "$line" ] || continue
    id="$(printf '%s' "$line" | sed 's/^[^|]*|[[:space:]]*//; s/[[:space:]]*|.*$//')"
    if [ -z "$base" ] || printf '%s\n' "$introduced" | grep -qxF "$id"; then mine="$mine$line"$'\n'; else theirs="$theirs$line"$'\n'; fi
  done <<< "$bad"
  [ -n "$theirs" ] && { echo "inherited from the base branch (warn only):"; annotate warning "$theirs"; }
  if [ -n "$mine" ]; then
    [ -z "$base" ] && echo "gate: no merge-base with the base branch — every unresolved row counts" >&2
    echo "gate FAIL (ci, verify.ci_gate=block): blocker/high rows introduced on this branch are unresolved or lack receipts:" >&2
    annotate error "$mine" >&2
    exit 1
  fi
  echo "gate PASS (ci, block): no unresolved blocker/high row was introduced on this branch"
  exit 0
fi
if [ -n "$bad" ]; then
  echo "gate FAIL: blocker/high findings unresolved or without receipts:" >&2
  echo "$bad" >&2
  exit 1
fi
echo "gate PASS: no unresolved blocker/high findings (receipts validated for format, not truth)"
exit 0
