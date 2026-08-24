---
description: Bounded reflective pass — retro the shift's failures into durable lessons, then self-set the next SOTA-grade direction as small piloted goals.
argument-hint: "(optional: a focus area for the brainstorm)"
allowed-tools: Read, Grep, Glob, Edit, Write, Bash(git log:*), Bash(git diff:*), Bash(git status:*), Bash(node .claude/hooks/loop-state.mjs:*)
---
Reasoning: **xhigh/max** — the one place we deliberately pay for depth. `/dream` is **one pass, Phases 0–4, no iteration**: a retro-and-ambition pass over the existing journal, written back through the same schemas (no new subsystem, no `DREAMLOG.md`).

## Triggers
Human- or seam-initiated single shots only: **on demand** (`/dream`), **end of shift** (before `/handoff`, if the operator asks), or a **milestone boundary** (before the review, so the next-milestone plan is dream-informed). **Never auto-fired** by `/loop`, the Stop hook, or any default routine. The loop's own per-milestone learnings flush is the lightweight complement; dream's Phase 1 is the deep one.

## Phase 0 — Freshness + budget gate
1. Watermark = the `head: <sha>` of the latest `dream` entry in `.claude/PROGRESS.md` (none → no prior dream).
2. Delta since it: `git log <sha>..HEAD`, newly `fixed`/`verified`/recurring rows in `.claude/FINDINGS.md`, new `stubbed:`/dated PROGRESS lines. **Empty delta → report "nothing new since <sha>" and exit** without Phases 1–4.
3. `node .claude/hooks/loop-state.mjs --status`: shift near its iteration/time/token ceiling, or no run headroom → defer, say so, exit. Dream shares the shift envelope (no sub-budget) and caps itself to **one** retro + one brainstorm + one queue-write (+ at most one small capped fan-out when Phase 2 warrants it).

## Phase 1 — Retro (failures → durable lessons)
Inputs: the delta, FINDINGS (hard-won, reopened, recurred), PROGRESS's honest works/stubbed/next lines, existing LEARNINGS (dedupe). For each failure ask **what generalizable rule would have prevented this class of mistake** — not "what did we fix". Append each as an `L#` row (`node .claude/hooks/loop-state.mjs --new-id L`): `L-id · date · lesson · (provenance: F-id/commit)`.
**HONESTY RAIL — provenance or drop.** Every `L#` cites a real `F#` or commit sha (may predate the watermark for a recurring root cause). No traceable origin = fabrication = do not write. Skip anything an existing `L#` already covers.

## Phase 2 — Brainstorm (SOTA ambition)
Inputs: GOAL + DESIGN (stay grounded in the mission), STATE, the fresh `L#`s. Ask *what would the best-in-class version of this project do next?* (use the `brainstorming` discipline). **Default: one xhigh pass.** Escalate to a 2–3 candidate parallel exploration + adversarial self-judge **only for a milestone-scale fork** that would reshape the build order or commit real budget. Output: a shortlist of candidate next milestones/features, one-line rationale each.

## Phase 3 — Queue (small pilots, never a commitment)
Each direction becomes a **bounded pilot slice** ("prove X with the cheapest adequate spike"), never a pre-committed milestone:
- near-term pilots → `.claude/STATE.md` `## Speculative (dream)`, each line tagged `[dream/speculative]` (promotion to a `T#` is the loop's call at orient, not dream's);
- larger architectural directions → `.claude/DESIGN.md` backlog, tagged `[dream/speculative]`;
- any forced decision with a live alternative → a `D#` in `.claude/DECISIONS.md`, never silently adopted.
The loop proposes-vs-disposes at orient (pick / defer / reject). Nothing dream writes jumps the milestone gate.

## Phase 4 — Record + close
Append one dated PROGRESS entry that labels the output as reflection, not shipped work: `<date> — dream. head: <HEAD sha>. reviewed: <what>. lessons: L#, L#. queued (speculative): <n> in STATE/<n> in DESIGN. next: <one line>.` The `head:` sha is dream's only state.

## HONESTY RAILS (all phases)
- **Never writes a `works:` claim** — dream built and verified nothing.
- **Never flips a FINDINGS status** — the loop's fix cycle does.
- **Never touches product code**; writes only STATE / DESIGN / PROGRESS / DECISIONS / LEARNINGS — never TASKS.md, `loop.json`, or the ledger.
- **Never pre-commits a milestone** — everything queued is `[dream/speculative]` and small-piloted.
- **Runs once and stops.**

`allowed-tools` removes free-form Bash (only `git log/diff/status` + `loop-state.mjs`), but Claude Code cannot path-scope `Edit`/`Write`: "never touches product code" is a **prose rail you self-enforce**, not a mechanical one. Don't overclaim.

$ARGUMENTS
