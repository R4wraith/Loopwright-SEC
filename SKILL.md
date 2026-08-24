---
name: loopwright
description: >-
  Scaffold a drop-in `.claude/` harness that makes Claude Code build a project autonomously. Use
  when the user wants autonomous/agentic development set up, a self-driving build loop, a
  multi-agent or PM-orchestrated Claude Code setup, or says things like "set this up so Claude
  builds it itself", "drop-in .claude folder", "blueprint", "harness", "scaffold", or "recreate
  the same setup for a different idea" — including when they just describe a new project and ask
  for it to be built autonomously without naming Loopwright. Also use for an EXISTING repo: "add a
  harness / autonomous loop / Claude Code loop to my repo", "adopt", "make Claude work through our
  backlog" (Path B, additive install). Supersedes trellis; if both are installed, use loopwright.
---

# Loopwright

Turn any project idea into a **drop-in `.claude/` folder** that makes Claude Code build it autonomously, task after task, as a lead-engineer/PM that dispatches specialist subagents through a persistent loop — with an event-sourced run ledger, operator shifts, safety hooks, git discipline, and an honest build journal baked in.

The value of this skill is the **tailoring**, not the file copy. Most of the harness is reusable as-is; the win is doing the architecture thinking for *this* idea and generating the right design doc + subagent roster. Don't skip the thinking steps.

## What it produces
A single `.claude/` folder the user drops into their project root and runs `/start`:
- `CLAUDE.md` — the constitution (how the agent works, ≤60 lines; rationale lives in `references/blueprint.md`) — auto-loaded by Claude Code from `.claude/`. A repo that already has a root `CLAUDE.md` gets a short `## Loopwright` section appended there instead (≤12 lines full, ≤8 lite) (one constitution per repo; its conventions win).
- `WORKFLOW.md` — the **verbatim** run → shift → iteration → slice mechanism (`Harness-Version: 3.0`). `hooks/workflow-state.mjs` parses its `[workflow-state:*]` blocks and injects the one matching the current status **every turn**, with an exact-resume pointer.
- `DESIGN.md` — what's being built (architecture, keystone, build order).
- `GOAL.md` / `STATE.md` / `PROGRESS.md` / `DECISIONS.md` / `FINDINGS.md` / `LEARNINGS.md` — pre-seeded mission, state, honest log, decisions, the security/review findings ledger, and durable lessons.
- `TASKS.md` — the **work axis**: tasks with a strict status lifecycle (queued → planning → in_progress → verifying → committing → done, plus blocked/dropped). A task must be *claimed* before any code is edited.
- `HANDOFF.md` — the **shift handoff** template + pointer; the live, per-operator handoff is the git-ignored `.claude/.runtime/handoff/<operator>.md` (`.gitignore`/`.gitattributes` ship in the skeleton): read first at orient, authored at wind-down so a fresh operator (or the same one after `/clear`, compaction, or a crash) resumes cleanly.
- `PERF.md` — the performance-budget companion ledger (component/metric/budget/measured/status); a budget breach also files an `F#` row in `FINDINGS.md` with `type: performance`, riding the same milestone gate as any other finding.
- `CODEMAP.md` — the Tier 2 code-structure map (modules + key symbols/contracts/edges), seeded from `DESIGN.md` and kept current by component-owners.
- `ledger/events.jsonl` — the **append-only, event-sourced spine** (run/shift/slice/approval events). It is the truth for history; `.claude/loop.json` is a git-ignored disposable cache rehydrated from it. Merges union-safe; rotates to `ledger/archive/`.
- `manifests/` — per-subagent **curated context read-lists** (`manifests/<subagent_type>.jsonl`); `hooks/subagent-context.mjs` prepends them to every Task dispatch as a read list (paths + reasons, never inlined content).
- `commands/` — `/start`, `/goal` (lock the mission), `/loop`, `/status`, `/shift` (open/close an operator shift), `/handoff` (author the shift handoff + wind-down), `/routine` (the curated multi-step menu), `/dream` (bounded reflective retro + ambition pass, on-demand).
- `agents/` — the spine (reviewer, test-engineer, integrator, release-manager, appsec-reviewer) + the opt-in verify agents (performance-engineer, threat-modeler — enabled via `hooks/loop-config.json` `verify.extra_agents`) + project-specific component-owners.
- `hooks/` + `settings.json` — deterministic guards (block destructive commands, scan for secrets), the workflow-state injector, the subagent-context prepender, the shift/run budget backstop, the event ledger + task engine (`ledger.mjs`, `tasks.mjs`, `loop-state.mjs`), and journal/compaction integrity.
- `scripts/` (run-tests, check, check-gate, detect-commands, gui-smoke, pr-evidence) and `githooks/` (pre-commit added-lines secret scan; pre-push = `check.sh --fast` in `pr` mode). Gates never touch the network (`check.sh --deep` is the on-demand audit); `hooks/loop-config.json` `commands.*` make test/lint/typecheck per-repo (turbo/nx `{base}` scoping); `hooks/flaky-tests.txt` quarantines flakes; `hooks/guard-rules.json` adds block/warn rules per stack; `hooks/secret-allowlist.txt` + `secret-scan.mjs --baseline` keep an existing repo's `.env`/fixtures from tripping the scan.
- **Delivery** — `hooks/loop-config.json` `delivery.mode: pr` (default): pathspec staging, feature branch, **draft PR as the unit of done**, guard blocks push/merge to the base branch (`delivery.base` detected at install, resolved by `scripts/base-ref.sh`; plain `git rebase origin/<base>` allowed), a PR approval clears the milestone gate; `check-gate.sh --ci` warns by default and blocks only on this branch's FINDINGS rows when `verify.ci_gate=block`; `assets/skeleton/ci/loopwright-gate.yml` runs the gate headlessly in GitHub Actions (`--max-turns`, scoped `--allowedTools`, job timeout). `trunk` = merge-when-green.

## Recommended workflow (idea → production)
Loopwright is built for **long, multi-feature sessions** that take a project from zero to shippable — the full cycle: explore → design → plan → implement, milestone after milestone, across as many **shifts** as it takes. Best-practice flow:
1. **Plan** on a clean session with the strongest model (e.g. Opus 4.8) — no code yet.
2. **Write `idea.md`** — a high-level design (what it does, features, output, how it works, the feel, milestones). Template: `assets/idea.template.md`. `/loopwright:brainstorm` is the principled way to produce a strong `idea.md`: a one-question-at-a-time interview grounded in the CLAUDE.md principles (keystone-first, wrap > build, memory-safe, simplest-thing) that also researches and records the relevant Skills/MCP servers. It's optional — you can still hand-write `idea.md` — but it's the recommended path.
3. **Scaffold** — hand `idea.md` to Claude Code + Loopwright; it writes the tailored `.claude/` into the project folder.
4. **Build** — open a fresh session in that folder and run `/start`. That opens the run (and the first shift) and enters the loop.

The full pipeline: **`/loopwright:brainstorm` (craft `idea.md`) → `/loopwright:enterprise` (optional — deepen `idea.md` into an enterprise-grade PRD) → `/loopwright:new` (scaffold) → `/start` (build)**.

The division of labour: the **human owns the seams** (the `idea.md` design, the milestone reviews, the shift boundaries, the occasional fork); the **loop owns the implementation cycle**. Full detail in `references/workflow.md`.

## Two paths — pick first
- **Path A — greenfield** (empty folder, an idea or `idea.md`): Steps 1–5 below.
- **Path B — existing repo** (there is already code, CI, maybe a `.claude/` and a root `CLAUDE.md`): run
  `commands/adopt.md` (`/loopwright:adopt`). It skips the keystone/build-order interview and the D2 language stop,
  installs with `scripts/new-harness.sh --merge` (additive: your settings/commands/agents/CLAUDE.md are never
  overwritten — a short loop section is appended to the root `CLAUDE.md` instead of a second constitution).
  **Default profile is `lite`** (`assets/skeleton/profiles/lite.txt`: guard + secret-scan hooks, pre-commit
  secret gate, `/quick`, reviewer + test-engineer, configurable `check.sh`/`run-tests.sh` — no journals, loop,
  CI workflow, git-hook wiring, or root `.gitignore` edit); `--with journal,loop,githooks,ci` or `--profile full`
  opt into the rest, and `--dry-run` prints the exact plan first. Only with the loop installed does adopt
  derive `CODEMAP.md` from the code tree, seeds `GOAL.md` success criteria as "backlog items X..Y merged with
  CI green", opens `STATE.md` at `M-adopt`, and fills `{{GIT_CONVENTIONS}}` from `CONTRIBUTING.md` / root
  `CLAUDE.md` / PR template. Ask only for the backlog.

## Path A — follow in order

### Step 1 — Understand the idea
**First, check for `idea.md`.** If the target project folder already contains an `idea.md` (a high-level design, typically from a planning session), read it first — it answers most of the questions below; only ask about genuine gaps. If there's no `idea.md`, pull what you can from the conversation and ask only what you can't infer (keep it to a few questions):
1. What are you building, in one sentence?
2. **What is the one core thing everything else depends on** — the central data model, schema, protocol, or abstraction? (this is the *keystone*; it gets built first)
3. Language / stack? (lean memory-safe where the code parses untrusted input)
4. What are the **3–6 major components/subsystems**? (each becomes a specialist subagent)
5. Any **mature tools/libraries to wrap** instead of build?
6. What's in scope for v1 vs later? (default: local/CLI/localhost-testable first; defer cloud/hosted/distributed)

Read `references/blueprint.md` for how to run this interview well and what good answers look like.

### Step 2 — Architecture pass (the thinking)
Apply these patterns (full detail + rationale in `references/blueprint.md`):
- **Find the keystone** and build it first — the one contract everything binds to. Get it right or nothing composes.
- **Wrap > build.** Reuse mature tools for the hard infrastructure; the project's value is what sits *above* them, not reinventing them.
- **Define the build order** — keystone first, then each layer that depends on it, simplest viable slice at each step.
- **Scope honestly** — defer the genuinely-later stuff and name the *seam* (usually the keystone) that keeps it cheap to add.
Capture the load-bearing calls as decisions (at minimum D1 wrap-vs-build, D2 language).

### Step 3 — Derive the subagent roster
- **Spine (always present, generic):** `reviewer` (read-only, sonnet — finds problems, never fixes), `test-engineer`, `integrator`, `release-manager`, and the read-only security finder `appsec-reviewer` (opus, T3 only). Default T2 verify = `reviewer` ∥ `test-engineer`, two sonnet dispatches, no Opus.
- **Opt-in (shipped, refused by the dispatch hook until enabled):** `performance-engineer` and `threat-modeler` — list them in `hooks/loop-config.json` `verify.extra_agents` when the project has a real hot path or a serious trust boundary. Cost ceilings live next to that key: `budget.max_dispatches_per_shift` (24), `shift.max_iterations` (12).
- **Component-owners (one per major component from Step 1):** e.g. for a data pipeline you might add `ingest-engineer`, `transform-engineer`, `store-engineer`.
See `references/agent-roster.md` for the spine definitions and the component-owner template. Each new component-owner also gets a `manifests/<name>.jsonl` context read-list next to the shipped seeds. Write every generated `description` to `references/conventions.md` and check it against that file's done-when list.

### Step 4 — Materialize the `.claude/` folder
1. Copy `assets/skeleton/dot-claude/` into the target project root as `.claude/` (helper: `bash scripts/new-harness.sh <target-project-dir>` — refuses a non-empty existing `.claude/`; **`--merge` is the mode for any existing repo** (additive: deep-merges `settings.json`, never overwrites commands/agents — `loopwright-<name>.md` on collision — and appends a loop section to an existing root `CLAUDE.md`; it defaults to `--profile lite`, so Path A's full tree needs `--profile full` or `--with loop,ci`; `--dry-run` shows the plan); `--backup` moves it aside; `--force` backs it up, copies fresh, and restores `ledger/` + the journal/state files; the flags are mutually exclusive; exact semantics in the script header). The script also runs `scripts/detect-commands.sh --write` (fills `commands.*` in `loop-config.json`) and, when the target already has tracked files, `secret-scan.mjs --baseline`. A fresh copy into a repo that has a root `CLAUDE.md` also takes the append path — one constitution per repo.
2. Fill every `{{PLACEHOLDER}}` in `CLAUDE.md`, `DESIGN.md`, `GOAL.md`, `STATE.md`, `PROGRESS.md`, `DECISIONS.md`, `LEARNINGS.md`, `CODEMAP.md`, `TASKS.md`, `README.md` using Steps 1–3. `{{GIT_CONVENTIONS}}` in `CLAUDE.md` is the repo's own commit/branch/merge style: greenfield default "feature branch per scope; small Conventional Commits; tag milestones."; existing repo — quote `CONTRIBUTING.md` / root `CLAUDE.md` / PR template, never invent. Seed `CODEMAP.md`'s **Modules** table from `DESIGN.md`'s components (module/path/responsibility/depends-on); leave **Key symbols** empty (header + table only, like `FINDINGS.md`) until the build populates real symbols. Seed `TASKS.md` with the first milestone's tasks (queued), keystone task first, one checkable outcome each. Leave `FINDINGS.md` and `PERF.md` empty (header + table only — both fill during the build), and leave `HANDOFF.md` as its shipped empty template (the first shift authors it at wind-down). Confirm `CLAUDE.md` carries `Harness-Version: 3.0` and leave `WORKFLOW.md` **verbatim** (it is a mechanism file — never tailor it). For `GOAL.md`, seed the **immutable** `## Success criteria` (the project-level finish line the run terminates against — `--complete-run`) from `idea.md`'s v1-scope / milestone "done-when" criteria — make each objectively checkable — and `## Non-goals` from `idea.md`'s non-goals; if there's no `idea.md`, derive both from the Step 1 interview (the scope-now-vs-later answer feeds Non-goals).
3. Generate one `agents/<name>.md` per component-owner from the template in `references/agent-roster.md`, and a matching `manifests/<name>.jsonl` seed read-list; descriptions must pass `references/conventions.md`'s done-when list.
4. Leave the verbatim files unchanged: `WORKFLOW.md`, `settings.json`, `hooks/`, `scripts/`, `githooks/`, `commands/`, `manifests/` seed rows, `ledger/`, and the spine + security agents.
5. Sanity-check: no `{{` left anywhere (`grep -rn '{{' <target>/.claude` should be empty).

### Step 5 — Hand off
Tell the user: drop `.claude/` into the project root, open Claude Code there, run `/start`. `/start` opens the run and the first shift, then the loop builds milestone by milestone and **checks in at each milestone boundary** for a quick design review (their main steering point), staying autonomous in between. A shift winds down cleanly at its budget with a `HANDOFF.md`, so the next `/start` (or `/shift start`) resumes exactly where it stopped. Remind them (greenfield only) to confirm the language in `DECISIONS.md` (D2) before any keystone code is generated. Optional: `npx claude-mem install` (persistent memory) and `claude --enable-auto-mode` (hands-off runs).

## Principles baked into the harness
The canonical principle set (simplest-thing, Karpathy's per-edit rules, verify-don't-vibe, security-by-design, don't-fake-progress, event-sourced three-tier memory, hooks-as-backstop) lives in the skeleton `CLAUDE.md` — the single source of truth; this file and `references/blueprint.md` deliberately don't restate it. Keep every principle when tailoring; adapt wording in place. Read `references/blueprint.md` ("Why the principles") before stripping or rewording any.

## Reference files (read X when Y)
- `references/blueprint.md` — read before Steps 1–2: the interview, the architecture patterns, the run/shift/iteration/slice model, principle rationale.
- `references/agent-roster.md` — read at Step 3: spine definitions + the component-owner template.
- `references/conventions.md` — read before writing any agent/command `description`; each must pass its done-when checklist.
- `references/worked-example.md` — read when unsure what a good filled result looks like: one complete idea → architecture → roster → files run (AgentBox).
- `references/workflow.md` — read when explaining to the user how to *run* the harness (planning handoff, shifts, milestone reviews, unattended operation), not needed for scaffolding.
