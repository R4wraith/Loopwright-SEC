# FINDINGS (active security & review findings)

The tracked findings ledger — security findings, review findings, threat-model/abuse cases.
Each row is one finding; the `status` column is what the milestone gate reads. The 7-column layout is
POSITIONAL and frozen — `loop-state.mjs`/`precompact-anchor.mjs` extract open blocker/high rows by
column position (`| F# | sev | type | status | … |`), so do not reorder or rename columns.
- **ID:** mint with `node .claude/hooks/loop-state.mjs --new-id F` → `F-<yyyymmdd>-<4hex>` (e.g. `F-20260824-a3f9`).
  Collision-free across branches, so this file merges by union (`.claude/.gitattributes`) with no ID clash;
  legacy sequential `F12` ids still parse. `F#` below is shorthand for "one finding id".

- **sev:** blocker | high | med | low | nit
- **status:** open → planned → fixed → verified → closed  (plus: accepted [needs a rationale] | wontfix)
- **GATE (checked at every milestone boundary by `.claude/scripts/check-gate.sh`):** no `blocker` or
  `high` row may be in any status other than `verified`, `closed`, or `accepted` — and the gate also
  validates receipts: a `verified`/`closed` blocker/high row must carry `<verifier> · <re-run command>`
  in its `verified` column (the independent re-verifier plus the command reproducing the red→green
  evidence); an `accepted` one must carry its rationale in `mitigation`. The gate checks receipt
  FORMAT, not truth — the re-verifier's fresh read is the real authority (see `agents/reviewer.md`).
  `wontfix` does NOT satisfy the gate for a `blocker`/`high` — to leave one unresolved you must
  consciously mark it `accepted` with a rationale.
- **type (free-form; suggested AppSec vocabulary):** the `type` column stays free-form — the gate only
  reads `sev`+`status`, so adding a type never needs a schema/script change. Suggested set for AppSec
  rows: `threat`, `abuse-case`, `misuse-case`, `injection`, `authz`, `crypto`, `deserialize`, `ssrf`,
  `path-traversal`, `secret`, `dos`.
- **`type: performance` is first-class (perf gate).** A budget breach is filed as an ordinary `F#` row
  with `type: performance` (`sev: high` if it blocks the milestone, `med`/`low` otherwise) — no separate
  perf gate script exists: `.claude/scripts/check-gate.sh` already fails the milestone boundary on any
  unresolved `blocker`/`high` row regardless of `type`. The `measured`/`budget` numbers a perf row
  references live in `.claude/PERF.md`, not in this table.

Example row (delete once real findings exist):
`| F-20260824-a3f9 | high | injection | verified | parametrize the query | appsec-reviewer · pytest tests/test_query.py::test_f1 | reviewer |`

| ID | sev | type | status | mitigation | verified | source |
|----|-----|------|--------|------------|----------|--------|
