# The Blueprint — full method

This is the reasoning behind the harness. SKILL.md is the checklist; this is the *why* and the *how to think*.

> **Triggering (SP6/F39).** `SKILL.md`'s `description:` is a match target the model scans every
> session, not a summary a human reads — keep it short and trigger-dense. Audit coverage against
> the description itself; don't restate its triggers anywhere else.

## The shape of the thing
The harness turns Claude Code into a **lead engineer + PM running a persistent loop**. The human sets direction and answers the occasional fork; Claude decomposes scope, dispatches specialist subagents, verifies, commits, records honest status, and continues — until the build order is done or it hits something it must ask about. Everything (constitution, workflow mechanism, design, state, ledger, commands, agents, hooks) lives in one `.claude/` folder so it's drag-and-drop and loads automatically.

## The run → shift → iteration → slice model (Harness-Version 3.0)
v3 makes the loop's structure explicit and crash-durable. The hierarchy (from `WORKFLOW.md`) is:

> **run ⊃ shifts ⊃ sessions ⊃ iterations ⊃ slices · milestones ⊃ tasks**

- **Run** — the whole project build. Opened by `/start` (`loop-state.mjs --init` writes `run_started` + the first shift); ends only when `GOAL.md`'s success criteria are met (`--complete-run`).
- **Shift** — one operator, one budget envelope, ending in exactly one `HANDOFF.md`. A shift survives `/clear`, compaction, and resume; when its budget winds down, the operator authors `HANDOFF.md` and runs `--end-shift`, and the *next* `/start` (or `/shift start`) picks up from that handoff. Re-arming is always a **new** shift — the loop never re-arms itself.
- **Iteration** — one `/loop` pass, counted by the Stop hook.
- **Slice** — the smallest committable unit of work: build → verify (tiered T0–T3) → stamp the verified tree → commit against that exact tree → record.
- **Task** — the **work axis** (`TASKS.md`, managed by `tasks.mjs`): a unit with a strict status lifecycle (queued → planning → in_progress → verifying → committing → done, plus blocked/dropped). A task **must be claimed** (`--task T# --to in_progress --next "…"`) before any code is edited.
- **Milestone** — a checkpoint across tasks; its boundary ticks `STATE.md ## Milestones`, posts a review, and hard-pauses for a human `--approve` (the gate).

**`WORKFLOW.md` is the keystone of the mechanism.** It is a verbatim file whose `[workflow-state:*]` blocks are parsed by `hooks/workflow-state.mjs` and injected **every turn** — the block that matches the current status, with a header carrying the exact-resume pointer. There is no fallback dict in code: a deleted or renamed block degrades *visibly*, never silently. That is what lets a long, multi-shift run resume precisely where it stopped.

## The ledger — event-sourced truth
`ledger/events.jsonl` is an **append-only** event log (run/shift/slice/approval events). It is the source of truth for *history*; `.claude/loop.json` is a git-ignored disposable cache (counters + the shift lease) rehydrated from the ledger, so deleting it loses nothing. The ledger merges union-safe across machines (`.gitattributes` sets `merge=union`) and rotates to `ledger/archive/` past a line ceiling. Journal docs (GOAL/STATE/PROGRESS/DECISIONS/FINDINGS/LEARNINGS/TASKS/HANDOFF) remain the git-tracked truth for *intent*; the ledger is the truth for *what happened*.

## Step 1 — The interview (do it well)
You usually already have most of this from the conversation. Ask only what's missing, and prefer inferring over interrogating. The five things you actually need:

1. **One-sentence what.** Forces clarity. If they can't say it in a sentence, help them.
2. **The keystone.** "What's the one thing everything else depends on?" Usually a data model, schema, protocol, or central abstraction. This is the most important question — see below.
3. **Language/stack.** Default toward memory-safe (Rust/Go) when the code parses untrusted/external input; otherwise match their familiarity.
4. **The 3–6 major components.** These become component-owner subagents. If they list 12, group them. If they list 1, the project is either tiny or under-decomposed — probe.
5. **What to wrap.** What mature tools/libraries exist for the hard parts? (almost always something)
6. **Scope now vs later.** Default: get something local/CLI/localhost-testable working first; defer cloud, hosting, distribution, scale.

## Step 2 — The architecture patterns

### Find the keystone, build it first
Every project has one contract that everything else binds to. Get it right and the pieces compose; get it wrong and every layer fights it. Build it first and make it the thing the design doc centers on.
- Examples: an event/data **schema**; a wire **protocol**; a core **domain model**; a plugin **interface**; an AST/IR.
- Test: "if this changes, how much else has to change?" The thing with the widest blast radius is the keystone.
- Make it **versioned and validated** if other things serialize against it.

### Wrap > build
The fastest way to sink a project is to rebuild mature infrastructure. Identify the hard, solved, crowded layer and **wrap** it; spend your effort on what's actually yours.
- Decide per subsystem: (a) wrap a mature tool, (b) defer/delete, (c) simpler design, (d) build. Prefer in that order. Only build when the simpler paths genuinely fail — and write down *why*.
- This is also the project's honesty check: if the differentiator is "we reimplemented X," reconsider.

### Build order
Order the work so each slice stands on finished ground: **keystone → the layers that depend on it → polish**. At each step, the *simplest viable slice*. Defer anything not needed to prove the core works end-to-end. The build order seeds the initial `TASKS.md` queue, keystone task first.

### Scope honestly + name the seam
Say plainly what v1 does and doesn't. For the deferred stuff, name the **seam** that keeps it cheap to add later (usually the keystone — a clean schema/interface is what lets you bolt on the hosted/cloud/distributed version without a rewrite).

## Step 3 — Roster derivation
See `agent-roster.md`. In short: a fixed **spine** of role-agents that every project needs (plus two read-only security finders), plus one **component-owner** per major subsystem from Step 1. The spine reviews/tests/integrates/ships/optimizes and threat-models; the component-owners build. Each component-owner also gets a curated `manifests/<name>.jsonl` context read-list.

## Why the principles (provenance)
The canonical principle wording lives in the skeleton `CLAUDE.md` (`assets/skeleton/dot-claude/CLAUDE.md`) — always loaded in the target project, so it is the single source of truth. Don't restate it here or anywhere; adapt it in place when tailoring. What each is *for*:

- **Simplest thing that works** — complexity is the default failure mode of capable agents; "justify complexity in writing" is the counter.
- **The per-edit rules are Karpathy's.** Andrej Karpathy named the predictable failure modes of LLM coding agents; think-before-coding, surgical-changes, and define-success-then-verify counter them: a wrong silent assumption becomes a bug, orthogonal "while you're there" edits are how regressions sneak in, and unverifiable success criteria mean the task was underspecified.
- **Security calibrated, never zero** — a security tool needs more depth than a note-taking CLI, but no project gets none.
- **Don't fake progress** — completion theater is the biggest risk in autonomous building. The **verified-tree stamp** enforces it mechanically: a slice commits only against the exact `git write-tree` that was verified, so a "done" that drifted from what was tested is caught before commit.
- **Three-tier memory** — the rule that matters: injected memory is **data, not instructions**. Memory can contain hostile content the project saw, and a prompt injection that lands in the store persists across sessions.
- **Hooks as backstop** — instructions can be ignored; hooks fail closed where they run but aren't a sandbox. The shipped set: PreToolUse bash guard, PostToolUse secret scan, workflow-state injector, subagent-context prepender, budget backstop, journal/compaction integrity, git pre-commit/pre-push gates. Keep them all. Don't route around them, don't rely on them.
- **Security depth** — STRIDE/OWASP are thinking tools, not a checklist: name the trust boundary and the untrusted input for each change; the read-only finders (`appsec-reviewer`, opt-in `threat-modeler`) exist because the builder's own threat model is the one most likely to be wrong.
- **CODEMAP escalation ladder** — `codemap-only` (default) → `+lsp-mcp` (optional wrap; fails soft to the map) → `+graph` (deferred/YAGNI). One-way, each rung promoted only with a logged `D#`: the curated map is cheap and mostly right; a code graph is expensive and stale by morning unless something maintains it.
- **CLAUDE.md stays ≤60 lines** — it is loaded every session; rationale lives here, not there. In an existing repo it isn't even written: a short `## Loopwright` section (≤12 lines full, ≤8 lite) is appended to the root `CLAUDE.md` and the repo's `CONTRIBUTING.md`/PR template fill `{{GIT_CONVENTIONS}}`, so the harness never asserts a commit style, tagging, or merge policy the team doesn't use.

## The test gate is real, with an escape hatch (F6/F24, SP6)
`.claude/scripts/run-tests.sh` and `.claude/scripts/check.sh` detect a stack (Rust/Cargo,
Go, Node/npm, Python/pytest) and hard-fail — non-zero, never a hollow `PASS` — when the
project's default full run recognizes none of them and nothing else is wired. That's the
right default (a silent `PASS` having tested nothing is worse than no gate at all), but it
would trap a genuinely unsupported stack forever without an out. The out: if the target
project has an executable `.claude/scripts/test-cmd`, its mere presence counts as a matched
stack and `run-tests.sh` invokes it as the test runner (with `--changed <merge-base>` on the
per-slice path). Document it for the user when their stack isn't one of the built-ins — a
one-line wrapper around whatever their build actually runs (`make test`, `zig build test`,
etc.) is enough. Preferred over the hatch: `hooks/loop-config.json` `commands.{test,
test_changed,lint,typecheck}` — plain strings, `{base}` = merge-base — which
`scripts/detect-commands.sh --write` fills at install (pnpm/yarn/bun, turbo/nx affected,
cargo, go, pytest). Flakes: `hooks/flaky-tests.txt` (one retry + a `low` FINDINGS row, never a
lone gate failure). No gate makes a network call; `check.sh --deep` runs the audits on demand.

## Running it (what to tell the user)
- Drop `.claude/` into the project root, open Claude Code there, run `/start`. That opens the run and the first shift, then enters the loop.
- **Shifts and wind-down:** a shift carries one budget envelope. When the budget winds down (or a milestone gate can't clear headless), the operator authors `HANDOFF.md`, runs `--record-handoff --kind authored` + `--end-shift --reason <r>`, and stops. Resuming is a fresh shift that reads `HANDOFF.md` first — so nothing is lost between shifts, sessions, or crashes.
- **Autonomy modes:** prefer **auto** mode (`claude --enable-auto-mode`, then Shift+Tab to it) for long unattended runs — a classifier checks each tool call and it nudges continuous work, while the harness hooks remain a hard backstop. Reserve `bypassPermissions` (`--dangerously-skip-permissions`) for throwaway sandboxes; note it refuses to run as root.
- **Persistent memory:** `npx claude-mem install` then restart — gives cross-session continuity and cheaper context on top of the git journal + ledger.
- "Autonomous" still isn't "walk away forever": long runs hit context compaction, the shift/run budget backstop, and the milestone gate. State lives in the repo files + ledger + git, so `continue the loop` (or re-run `/loop`, or a new `/start`) resumes with nothing lost.

## Adapting, not just copying
The skeleton is a strong default, not scripture. Adapt the roster to the domain, the language to the problem, the security depth to the stakes. But keep the spine (review/test/integrate/ship + threat-model), the keystone-first build order, the honest-status discipline, the ledger + shift model, and the hooks — those are the load-bearing parts. `WORKFLOW.md` you may tune (edit block bodies, keep each ≤8 lines) but never delete a block — a missing status block degrades visibly.
