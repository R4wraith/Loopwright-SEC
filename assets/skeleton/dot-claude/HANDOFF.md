# HANDOFF (pointer — the live file is per operator)

_The handoff you read and write is **`.claude/.runtime/handoff/<operator>.md`** (git-ignored, one per
operator; `node .claude/hooks/loop-state.mjs --status` prints the exact path). This tracked file is only the
template + pointer and is never rewritten by the harness — four operators on four branches used to overwrite
one shared HANDOFF.md and conflict on every merge. `.runtime/` does not travel through git: to hand a shift
to a DIFFERENT operator or machine, paste your handoff body into the PR description or PROGRESS.md's tail._

> **How the live file is used.** One handoff per shift — the baton the next session of this operator reads
> FIRST at orient. Wind-down (WORKFLOW.md `[workflow-state:winddown]`) authors it in full using the template
> below, then runs `node .claude/hooks/loop-state.mjs --record-handoff --kind authored` followed by
> `--end-shift --reason <r>`. `--record-handoff` refuses if the file is missing. The header + stamp line
> grammar is parsed by `loop-state.mjs` (`parseHandoffStamp`) — keep it byte-exact. A mechanical
> auto-checkpoint / crash-backfill uses the same skeleton, so authored and mechanical handoffs read identically.

---

## Authoring template (write it to the live path, keep the headings)

`# HANDOFF — shift s-<branch>-NNN`
`_Written: {{ISO8601}} · operator: {{OPERATOR}} · kind: authored · shift-open: no_`
`**Run:** {{RUN_ID}} · **Shift:** s-<branch>-NNN ({{STARTED_ISO}} → {{ENDED_ISO}}) · **End reason:** {{budget_iterations|budget_time|run_budget|milestone_gate|manual}}`

## What shipped
- {{commit-sha}} — {{one-line subject}}  <!-- one bullet per slice_committed this shift; "(no commits recorded this shift)" if none -->

## In flight — exact next step
**Task:** {{T# (status) — next: <next-step cell>}} <!-- or "(none active)" -->
**Uncommitted:** clean <!-- or a short `git status --porcelain` digest so the next shift knows what is parked -->

## Open findings (blocker/high)
- {{F-id — one line}} <!-- from FINDINGS.md; "(none)" if clear -->

## Budget
- Shift: {{iter/max · active-sec/max}}
- Run: {{shifts · iterations · active-sec (run ceilings: …)}}

## Warnings / gotchas
- {{anything the next operator must not relearn the hard way}}

## Next-shift orders
1. Read the In-flight task and resume from its next-step cell.
2. Run `node .claude/hooks/loop-state.mjs --doctor` before new work.
3. {{highest-leverage next task per DESIGN build order — name the T# to claim first}}
