---
description: Print an honest project status.
allowed-tools: Read, Bash(node .claude/hooks/loop-state.mjs:*), Bash(git log:*), Bash(git status:*)
---
Report where the run stands — read-only, edit nothing.

1. Run `node .claude/hooks/loop-state.mjs --status` — the machine truth: run id + totals (shifts/iterations/active-seconds) and run-ceiling headroom, the open shift (operator, mode) and its **`budget:` line** — iterations and dispatches used vs ceiling, dispatches by model tier, a rough `~---
description: Print an honest project status.
allowed-tools: Read, Bash(node .claude/hooks/loop-state.mjs:*), Bash(git log:*), Bash(git status:*)
---
Report where the run stands — read-only, edit nothing.

1. Run `node .claude/hooks/loop-state.mjs --status` — the machine truth: run id + totals (shifts/iterations/active-seconds) and run-ceiling headroom, the open shift (operator, mode) and its **`budget:` line** — iterations and dispatches used vs ceiling, dispatches by model tier, active seconds, parallel width, and cost: **metered tokens × `budget.price_per_mtok_usd` labeled "list-price estimate"** once the Stop hook has read the session transcript, else dispatches × `budget.cost_per_dispatch_usd` labeled "rough estimate — no transcript" (the next `usage:` line shows in/out/cache tokens per tier and the `max_tokens_per_shift` ceiling) — the milestone gate + any approval token, the cached PR review state with its age (`pr:` line, pr mode; `--status` itself never calls gh), the active task from the board, the latest handoff stamp + the per-operator handoff path (`.claude/.runtime/handoff/<operator>.md`), and doctor counters (orphan temp files, unparseable ledger lines).
2. Read `.claude/STATE.md` (current focus + milestone) and `.claude/TASKS.md` (the board), then give the honest line for the active task: works / stubbed / next.
3. List open blockers: any `blocker`/`high` rows in `.claude/FINDINGS.md`, plus any `blocked` task.
4. Show the last 5 commits: !`git log --oneline -5`.

If `--status` reports a thin (auto-checkpoint / crash-backfill) HANDOFF, orphan temp files, or unparseable ledger lines, suggest `node .claude/hooks/loop-state.mjs --doctor` (add `--repair` to complete forward-safe fixes). Don't edit anything.
