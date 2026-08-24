# Agent roster — spine + component-owners

The roster has two parts: a fixed **spine** every project needs, and **component-owners** you generate one-per-subsystem.

## How to derive the roster
1. Keep the spine agents as-is (they're already in `assets/skeleton/dot-claude/agents/`).
2. For each major component from the interview (Step 1), create one component-owner agent from the template below, plus a matching `manifests/<name>.jsonl` context read-list.
3. Name them `<area>-engineer` or `<area>-architect` (use `-architect` for the keystone owner).
4. 3–6 component-owners is the sweet spot. Fewer → under-decomposed; more → group related ones.

## The spine (already shipped, generic — don't regenerate)
Four role-agents plus one read-only security finder — the default T2 verify tier is `reviewer` ∥ `test-engineer` (two sonnet dispatches, no Opus); T3 adds `appsec-reviewer`:
- **reviewer** — independent, **read-only** (no Edit/Write, so it can't "fix to pass"); reviews correctness + security; gives a go/no-go; runs **sonnet**. Separation of duties: the auditor isn't the author.
- **test-engineer** — unit/integration/e2e + fuzzing any parser of untrusted input; never weakens a test to pass.
- **integrator** — assembles the parts into the real artifact and runs end-to-end smoke tests; a slice isn't done until it works assembled.
- **release-manager** — git hygiene: feature branches, small Conventional Commits, commits the staged pathspec against the stamped verified tree, pushes the feature branch and opens/refreshes the draft PR; never merges, never destructive git.
- **appsec-reviewer** — read-only, opus, T3 only; an OWASP-category sweep over the trust boundaries (and adjudicates `threat-modeler` rows when that agent is enabled); files findings, never fixes.

**Opt-in (shipped in `agents/`, but `hooks/subagent-context.mjs` refuses to dispatch them — exit 2 — until `hooks/loop-config.json` `verify.extra_agents` names them):**
- **performance-engineer** — opus; budgets/benchmarks/profiles the hot path; keeps heavy work off it. Enable when the project has a real hot path.
- **threat-modeler** — read-only, opus; STRIDE on the change + explicit abuse/misuse cases; files findings, never fixes. Enable for a serious trust boundary (auth, payments, untrusted parsers).

The security finders hold **no edit tools** — separation of duties is enforced *mechanically*. Their findings become rows in `FINDINGS.md`, which the milestone gate checks.

## Finding lifecycle (canonical — each brief carries a one-line binding of this)
One finding = one `F#` row in `.claude/FINDINGS.md`; that file's header defines the severity vocabulary (`blocker | high | med | low | nit`), the statuses, and the milestone gate (no `blocker`/`high` in any status but `verified`/`closed`/`accepted`; `wontfix` never clears it). The choreography:
1. A **finder** (reviewer / appsec-reviewer / threat-modeler — all read-only) *reports* the row; the **PM** writes it and commits the journal at the loop's Record step.
2. A fix lands via the owning component-owner + **test-engineer**, with a regression/abuse test seen red pre-fix and green post-fix → status `fixed`.
3. Only an **independent re-verifier** (reviewer or appsec-reviewer) who did not author the fix reads it fresh and *authorizes* the `fixed → verified` flip; the PM records it. Only `blocker`/`high` arm this fix loop; `med`/`low`/`nit` ride along logged.

## Standalone rule (canonical — each brief carries a ≤4-line binding of this)
**Detect:** `test -f .claude/loop.json` fails → no live loop (lite install, or a full install outside `/start`); the ledger, `FINDINGS.md`, `loop-state.mjs` and `subagent-context.mjs` may all be absent — never fail on that, never fake the runtime. **Do instead:** finders (reviewer / appsec-reviewer / threat-modeler / performance-engineer / test-engineer) report every finding **inline in the reply** as the same `| F-<yyyymmdd>-<4hex> | sev | type | status | mitigation | verified | source |` row with the same `blocker | high | med | low | nit` vocabulary — mint the id yourself, no ledger row, no `FINDINGS.md` write; say the rows belong in the PR description. **release-manager:** no stamp check — commit the task's pathspec (`git add <paths>`, never `-A`), push the feature branch, `pr-evidence.sh --create` (prints the `gh pr create --draft` command when `gh` is missing); never merge. **integrator:** plain merge-of-branch check (`git merge --no-commit --no-ff <base>` on a scratch worktree, or `git merge-base --is-ancestor`) + the smoke run; no `--set-verified-tree`. Every script in `scripts/` + `githooks/` follows the same rule: a missing optional dependency prints one `SKIP:` line and continues; only a real problem fails.

## Context manifests
Every subagent type can carry a curated read-list at `manifests/<subagent_type>.jsonl` (named for the `subagent_type` the Task tool is invoked with). On each Task dispatch, `hooks/subagent-context.mjs` prepends the rows to the dispatch prompt as a **read list** — paths + reasons, never inlined content; the subagent holds Read and fetches the files itself. `file` may be a glob (`src/parser/*.ts`); rows whose path no longer exists are dropped with one stderr line, never a block; the list is capped at **12** rows. **Briefs name symbols, not paths:** in agent briefs, dispatch prompts, and TASKS `next step` cells refer to modules and symbols (`Parser.readFrame`, "the ingest normalizer") — paths go stale in a living repo; the manifest carries the paths. Good rows are the files that agent should **always** see regardless of the task — the keystone contract, the spec section it reviews against, the test-conventions file. The shipped seeds (`reviewer.jsonl`, `test-engineer.jsonl`, `integrator.jsonl`) carry one seed row each; add real rows when you tailor, and drop a `manifests/<name>.jsonl` next to them for each new component-owner.

## Component-owner template
Create `agents/<name>.md` for each component:

```markdown
---
name: {{COMPONENT_NAME}}
description: Owns {{WHAT_IT_OWNS}}. Use for {{WHEN_TO_USE}}.
tools: Read, Write, Edit, MultiEdit, Grep, Glob, Bash
model: sonnet
---
You own {{WHAT_IT_OWNS}}.
- {{KEY_RESPONSIBILITY_1}}
- {{KEY_RESPONSIBILITY_2}}
- {{KEY_RESPONSIBILITY_3}}
{{CONSTRAINTS — include "this parses untrusted input: validate, bound allocations, never panic on garbage" if it touches external input; note any contract it must honor with the keystone}}
Keep it as simple as it can be while doing its job. Report what you built and any impact on the keystone or other components.
```

Guidance for filling it:
- The **keystone owner** is special — mark it `-architect`, and its brief should stress: small, versioned, validated, codegen-friendly, the thing everything binds to.
- Give each component-owner a **clear boundary** so two agents don't fight over the same files. The PM claims the task (`--task T# --to in_progress`) before any owner is dispatched, and keeps the next-step cell execution-precise before every dispatch — that cell is the crash-resume pointer.
- **Validate inputs before dispatch.** Before spawning any owner, the PM confirms the task is claimed, the next-step cell says exactly what to do (by symbol/module, not path), and every file the dispatch names exists. A bad path, unclaimed task, or empty scope should fail here — at dispatch — not inside the subagent.
- If a component parses external/untrusted input, say so explicitly — it changes how it's written and tested.
- **Model routing:** the template default is `model: sonnet` — routine component-owners execute non-keystone code; risk is caught at verify (the opus `reviewer`), not by the owner's own model. Set `model: opus` on the keystone `-architect` owner (it owns the contract everything binds to) and on any owner of a component that parses untrusted input or holds a keystone-level contract. Don't set every component-owner to opus — that's the "Opus everywhere" posture this template deliberately avoids.
- **Codemap ownership (memory Tier 2):** each component-owner keeps `.claude/CODEMAP.md` current for the module(s) it owns — the scaffolder seeds the Modules table from `DESIGN.md`'s components at materialize time; the owner updates its rows (contracts, `depends on`/`callers` edges) at the loop's Record step whenever its module's boundary or public contract changes.

## Example (from the AgentBox project)
Spine (all five; `threat-modeler` opted in via `verify.extra_agents` for the untrusted-event parser) + four component-owners:
- `schema-architect` (keystone owner — the event schema)
- `sensor-integrator` (wraps Tetragon; builds the normalizer)
- `detection-engineer` (the detection multiplexer: regex/YARA/Sigma)
- `forensic-reviewer-engineer` (the periodic LLM review pass)

See `worked-example.md` for the full briefs.
