---
description: Small change, no ceremony — edit, run the changed tests + check --fast, commit. No shift, claim, stamp, or journal.
argument-hint: "<one sentence describing the diff>"
allowed-tools: Read, Write, Edit, MultiEdit, Bash, Grep, Glob, Task
---
Do `$ARGUMENTS` as a T0 quick change. If you cannot describe the diff in one sentence, stop and say so (it wants `/loop` inside a shift, if the loop is installed).

1. Edit only what the sentence needs.
2. `bash .claude/scripts/run-tests.sh --changed` then `bash .claude/scripts/check.sh --fast` (secret sweep included; no network). Missing script → run the repo's native test/lint command and say so.
3. Commit on the current branch with the repo's own commit style, staging by path (never `git add -A`). Don't push to the base branch — open a PR.

Nothing else: no task claim, no `--set-verified-tree`, no journal or PROGRESS line. `guard.mjs` and `secret-scan.mjs` stay on; every other hook is inert outside a shift.
