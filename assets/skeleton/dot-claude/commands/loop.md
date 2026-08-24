---
description: Run development as an autonomous loop — orient, claim a task, build via subagents, verify, commit, record, repeat.
argument-hint: "(optional: a task/scope to start with, or 'continue')"
allowed-tools: Read, Write, Edit, MultiEdit, Bash, Grep, Glob, Task
---
**T0 quick — the escape hatch.** Diff describable in one sentence? Do NOT open a shift or run this loop (`/quick`): edit, run the changed tests + `bash .claude/scripts/check.sh --fast`, commit on the current branch. No claim, stamp, or journal. Without a live shift the hooks are inert; only guard + secret-scan stay on. Everything below applies only inside `/shift start`.

Loop until GOAL's success criteria hold or you hit a stop-and-ask. Each turn `workflow-state.mjs` injects the `[workflow-state:<status>]` block — **obey it** (contract: `WORKFLOW.md`). run ⊃ shift ⊃ session ⊃ iteration (one pass, counted at Stop) ⊃ slice. Per iteration:

1. **Orient** — handoff first (path from `--status`), then GOAL/STATE/TASKS, last 5 PROGRESS entries after the cursor, open FINDINGS, CODEMAP before any source. Detail: `WORKFLOW.md` § Loop detail.
2. **Pick + claim** — highest-leverage task per DESIGN build order (or `$ARGUMENTS`); `node .claude/hooks/loop-state.mjs --task T# --to in_progress --next "<first step>"` **before touching code** (`--task new --title … --milestone M#` if no row fits). Dream pilots: pick/defer/reject, never auto-promote.
3. **Approach + tier** — simplest thing that works; a real fork is a `D#`. Classify the slice T0–T3 now.
4. **Build** — dispatch `.claude/agents/*` via Task (`subagent_type` = agent name; the hook prepends the task header + read-list). Keep the `next step` cell execution-precise before every dispatch. Batch ≤ `budget.max_parallel_subagents` disjoint scopes; serialize shared files. Brief by symbol, not path. At `budget.max_dispatches_per_shift` the hook refuses dispatches (exit 2).
5. **Verify** (`--to verifying`), then the cheapest adequate tier:

   | Tier | When | Contract |
   |---|---|---|
   | **T0** | typo, comment, config, rename | self-review · changed tests · `check.sh --fast` |
   | **T1** | small glue, no untrusted input | `reviewer` · `run-tests.sh --changed` · `check.sh --fast` |
   | **T2** | a real component slice (default) | `reviewer` ∥ `test-engineer` (two Sonnet, no Opus) · `run-tests.sh --changed` · `check.sh --fast` |
   | **T3** | keystone / milestone close / security trip-wire (untrusted input, subprocess, deserialize, auth, crypto, secrets, network) | T2 + `appsec-reviewer` (the one Opus) + `verify.extra_agents` (opt-in) · `check-gate.sh` · full `run-tests.sh` + `check.sh` · `gui-smoke.sh` for GUI projects |

   A trip-wire hit makes the slice T3, never a bigger T2. In `delivery.mode=pr`, `gh pr checks --watch` green on the draft PR is an accepted T2/T3 receipt. Record every correctness/security issue as an `F#` row; fix what verify finds — **never weaken a test to go green**. Then stamp by pathspec: `node .claude/hooks/loop-state.mjs --set-verified-tree --task T# --tier T<n> --paths <files touched>` (never `git add -A`; foreign staged files are refused by name), then `--to committing`.
6. **Commit + deliver** — dispatch `release-manager`: `git write-tree` must equal the stamp (else re-verify); small Conventional Commit of the staged index on a feature branch; in `pr` mode push + draft PR via `bash .claude/scripts/pr-evidence.sh [--create]` — the PR is the unit of done, **never merge**. Then `--to done`.
7. **Record** — PROGRESS line (works/stubbed/next), STATE update, FINDINGS status flips, `D#`/`L#` if earned, CODEMAP only if a boundary/contract changed; commit the journal set incl. `ledger/` (satisfies journal-integrity). STATE tracks `Milestone: M<n>` only — counters live in `loop.json`. Pick the next task.
8. **Stop** — `budget-stop.mjs` meters budgets + the gate and may block; **obey its block**, never route around it.

## Milestone boundary
Run `bash .claude/scripts/check-gate.sh`. Open `blocker`/`high` `F#` rows → the **fix loop**: owner fixes (`open → planned → fixed`) + `test-engineer` regression test; an **independent** re-verify (`appsec-reviewer` for security rows, `reviewer` for correctness; required for blocker/high/med, self-resolved for low/nit) authorizes `fixed → verified`; re-run the gate. Hard cap **3 rounds per milestone**, then stop-and-ask. `accepted` with a rationale satisfies the gate; `wontfix` does not.

Gate green: tick the box in STATE `## Milestones`, post the digest to `## Milestone digests` (advance the PROGRESS cursor), append hard lessons to LEARNINGS, archive done rows. Ticking arms the gate — the next Stop hard-pauses (`gate_pending`): post the review (shipped · design choices · findings · remaining GOAL criteria · next plan) and **wait**. `pr` mode: `bash .claude/scripts/pr-evidence.sh` + `gh pr ready`; a **GitHub approval** clears the gate (checked only while pending; cached). Otherwise a human runs `node .claude/hooks/loop-state.mjs --approve --operator <name>`. Headless: handoff with End reason `milestone_gate` → `--record-handoff --kind authored` → `--end-shift --reason milestone_gate` → STOP.

**Finish line:** every GOAL success criterion objectively holds → final review, `node .claude/hooks/loop-state.mjs --complete-run`, stop. Else start the next milestone.

Stop and ask (one focused question) only for: irreversible actions, a real fork, a genuine blocker.

## Model routing + budget
Haiku for git (`release-manager`); Sonnet for owners, `reviewer`, `test-engineer`, `integrator`, digests; Opus only for the keystone `-architect` owner and `appsec-reviewer` (T3). Model is per-agent frontmatter — escalate by *which* agent you dispatch. Ceilings (`hooks/loop-config.json`): 12 iterations / 24 dispatches / 6h active / optional `budget.max_tokens_per_shift`, printed by `--start-shift`; `--status` shows used-vs-ceiling + cost (**metered tokens × list price**, or a labeled dispatch-count rough estimate). Wind-down, gate, stamp, journal-integrity, crash recovery: `WORKFLOW.md` § Bounded autonomy.
