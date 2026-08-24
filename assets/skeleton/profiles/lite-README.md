# Loopwright — lite install

This `.claude/` carries the minimal, portable part of the Loopwright harness. No loop runtime,
no journals, no shifts: Claude Code works exactly as before, with these on:

- `hooks/guard.mjs` (PreToolUse Bash) — blocks destructive commands; rules in `hooks/guard-rules.json`
  (one JSON line per rule). `delivery.mode=pr` in `hooks/loop-config.json` also blocks push/merge to the base branch.
- `hooks/secret-scan.mjs` (PostToolUse Edit/Write) — secret patterns in `hooks/secret-patterns.txt`;
  allowlist (paths only, baselined at install) in `hooks/secret-allowlist.txt`.
- `githooks/pre-commit` — the same secret gate on staged added lines. Not wired: run
  `git config core.hooksPath .claude/githooks` yourself (skip if you use husky/lefthook — chain it instead).
- `/quick` — the small-change routine: edit, `bash .claude/scripts/run-tests.sh --changed`,
  `bash .claude/scripts/check.sh --fast`, commit. No ceremony.
- `agents/reviewer.md` + `agents/test-engineer.md` — read-only review and test ownership, dispatchable
  from any prompt. Without `FINDINGS.md` their findings stay in the reply / PR description.
- `scripts/run-tests.sh` / `check.sh` — honor `commands.*` in `hooks/loop-config.json`
  (filled by `scripts/detect-commands.sh --write`); `--changed <base>` scopes to changed packages;
  `hooks/flaky-tests.txt` quarantines a flaky test (one retry, never a gate failure). No network in any gate.

Add more later, from the plugin checkout: `bash scripts/new-harness.sh . --merge --with journal,loop`
(the autonomous loop: `/start`, `/loop`, `/shift`, journals, ledger), `--with githooks` (pre-push),
`--with ci` (`.github/workflows/loopwright-gate.yml`). `--dry-run` prints the plan first.
