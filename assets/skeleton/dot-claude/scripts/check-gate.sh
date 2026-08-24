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
root="${CLAUDE_PROJECT_DIR:-$(git rev-parse --show-toplevel 2>/dev/null || pwd)}"
cd "$root" || { echo "cannot resolve project root" >&2; exit 1; }
set -uo pipefail
F="${1:-.claude/FINDINGS.md}"
[ -f "$F" ] || { echo "gate: no FINDINGS.md at $F"; exit 0; }
# Columns (positional, frozen): | ID | sev | type | status | mitigation | verified | source |
# IDs: legacy F12 or collision-free F-<yyyymmdd>-<4hex> (tasks.mjs idPattern — keep in sync).
bad="$(grep -E '^\|[[:space:]]*F(-[0-9]{8}-[0-9a-f]{4}|[0-9]+)[[:space:]]*\|' "$F" | awk -F'|' '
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
if [ -n "$bad" ]; then
  echo "gate FAIL: blocker/high findings unresolved or without receipts:" >&2
  echo "$bad" >&2
  exit 1
fi
echo "gate PASS: no unresolved blocker/high findings (receipts validated for format, not truth)"
exit 0
