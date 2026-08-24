---
description: Run a named routine — a saved sequence of steps from the menu in this file.
argument-hint: "(a routine name, e.g. end-of-shift | morning-orient | nightly | full-check)"
allowed-tools: Read, Bash, Grep, Glob, Task
---
A **routine** is a human-curated macro: a named step list in the menu below. It is a menu only — **no hook or config reads it**, so a typo here can never break enforcement (the deterministic seams — handoff-on-winddown, the Stop budget backstop, the milestone gate — are hooks, not routines).

1. Match `$ARGUMENTS` against the menu below. Empty or no match → list the menu, then stop.
2. Execute the named routine's steps **in order**. A step may be a slash command, a shell line, or a plain instruction. Run each as written; stop early only on a genuine blocker or an irreversible action.
3. When the steps complete, log the run: `node .claude/hooks/loop-state.mjs --log-routine <name>` (appends a `routine_run` event to the ledger — the audit trail that this routine ran).

## Menu (edit this file to add your own)
- `end-of-shift` — `/handoff` (run before leaving; `/dream` is on-demand only — add it here yourself if you want the xhigh retro every shift)
- `morning-orient` — `/status` → read the handoff it points at (`.claude/.runtime/handoff/<operator>.md`) in full (incoming-operator digest)
- `nightly` — `/loop continue` → `/handoff` (headless; the budget backstop bounds it)
- `full-check` — `bash .claude/scripts/run-tests.sh` → `bash .claude/scripts/check.sh` → `bash .claude/scripts/check-gate.sh` (full sweep)
