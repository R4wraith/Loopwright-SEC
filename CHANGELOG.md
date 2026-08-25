# Changelog

Notable changes to the **Loopwright plugin**, per [Semantic Versioning](https://semver.org).

**Version convention:** `.claude-plugin/plugin.json`'s `version` is the source of truth for the
plugin build; the newest entry here and `.claude-plugin/marketplace.json` must always carry the
same number. It is deliberately decoupled from **Harness-Version** — the stamp in every
*generated* project's `.claude/CLAUDE.md` and `WORKFLOW.md` that names the contract shape the
deployed harness conforms to, travels with the project's own git history, and anchors
`/loopwright:upgrade`. A plugin bump (e.g. a docs fix) need not move the Harness-Version; the
table below maps the two.

## Harness-Version compatibility

| Harness-Version | First shipped in plugin | Notes |
|---|---|---|
| 2.0 | 2.0.0 | Journal ledger (GOAL/STATE/PROGRESS/DECISIONS/FINDINGS/LEARNINGS/CODEMAP/PERF) + the three constitution pillars (assumption policy, security-by-design, proactive posture) + the `Harness-Version` stamp itself. |
| 3.0 | 3.0.0 | Event-sourced run ledger (`ledger/events.jsonl`) + operator **shifts** with `HANDOFF.md` continuity + the `WORKFLOW.md` run→shift→iteration→slice mechanism with the every-turn `workflow-state` injector + the `TASKS.md` work-axis + curated `manifests/` subagent context + the verified-tree commit gate + the shift/run budget model. Adds hooks `ledger.mjs` / `tasks.mjs` / `workflow-state.mjs` / `subagent-context.mjs`; adds the `/shift`, `/handoff`, `/routine` commands. |

## [3.3.0] — 2026-08-25

Existing-repo adoption (Path B), install profiles, and standalone degradation.
**Harness-Version stays `3.0`.**

### Added
- **Path B — existing repos.** `/loopwright:adopt` (`commands/adopt.md`): no keystone/D2 interview,
  `CODEMAP.md` derived from the code tree, `GOAL.md` = "backlog items X..Y merged with CI green",
  `STATE.md` opens at `M-adopt`, `{{GIT_CONVENTIONS}}` filled from `CONTRIBUTING.md` / root
  `CLAUDE.md` / PR template. `SKILL.md`'s description now triggers on "add a harness/loop to my repo".
- `scripts/new-harness.sh --merge` (+ `scripts/merge-settings.mjs`): additive install — settings.json
  deep-merged (hooks appended, deny unioned, allow kept), existing commands/agents never overwritten
  (`loopwright-<name>.md` on collision), a ≤12-line `## Loopwright loop` section appended to an existing
  root `CLAUDE.md` instead of a second constitution. Documented as the mode for any existing repo.
- `scripts/selftest.sh` reproduces every README "Verified" claim (real test count, CLAUDE.md ≤60
  lines, no placeholder leak, the `--merge` preservation proof).
- Install profiles (`new-harness.sh --profile lite|full`, `--with ci,githooks,journal,loop`, `--dry-run`):
  `--merge` and `/loopwright:adopt` now land the **lite** footprint by default (`assets/skeleton/profiles/lite.txt`
  — guard + secret-scan hooks, pre-commit secret gate, `/quick`, reviewer + test-engineer, configurable
  `check.sh`/`run-tests.sh`, flaky quarantine; ~19 files, nothing under `.github/`, no root `.gitignore`
  edit, no `core.hooksPath`); journals, the loop runtime, pre-push and the CI workflow are opt-ins.
  `--dry-run` prints the exact plan. New skeleton command `/quick` (the T0 hatch). `selftest.sh` exercises
  lite, full, dry-run and the `--with loop` upgrade.
- **Standalone rule (G18, checklist #22).** Every agent brief carries a ≤4-line `**Standalone rule**` block
  (canonical in `references/agent-roster.md`): `test -f .claude/loop.json` fails → findings inline in the reply
  (same `F#` row + severity vocabulary, no ledger), release-manager commits the pathspec + pushes + draft PR
  with no stamp, integrator does a plain merge-of-branch check. `check.sh`, `check-gate.sh`, `run-tests.sh`,
  `pr-evidence.sh`, `pre-commit`, `pre-push` print one `SKIP:` line per absent optional dependency and exit 0;
  a missing `secret-patterns.txt` still fails closed. `selftest.sh` step 8 probes all of it.

### Changed
- Skeleton `CLAUDE.md`: `{{GIT_CONVENTIONS}}` replaces the hard-coded commit/tag/merge style; the D2
  "confirm language" stop applies to greenfield only (`/start`, `STATE.md`, `DECISIONS.md`); principle
  rationale moved to `references/blueprint.md`.
- Repository moved to [`R4wraith/Loopwright-SEC`](https://github.com/R4wraith/Loopwright-SEC);
  `plugin.json` `homepage`/`repository` and every install command in the README now point there.
- README redesigned: hero + badges, requirements block, three explicit install paths with a
  post-install verification step, a lite-vs-full profile table, a command reference, a mermaid
  diagram of the loop, and the dense verification detail folded into `<details>`.

### Fixed
- README test count (claimed 386; 617 run), `guard.mjs` header cited a design doc not in the repo,
  `commands/new.md` cited a "design spec §7" that does not ship.
- `scripts/selftest.sh` step 1 pinned `--test-reporter=tap`: Node's default reporter changed
  to `spec` in a later major, which emptied the `^# fail 0$` grep and reported a fully green
  662-test run as `FAIL: hook tests failed`.

## [3.2.0] — 2026-08-24

Packaging and scaffolder fixes; **Harness-Version stays `3.0`** (no generated file changes).

### Fixed
- The plugin manifest directory is now `.claude-plugin/` (was `claude-plugin/`, which Claude
  Code does not discover — `claude plugin validate .` failed against 3.1.0 and passes now).
- `plugin.json` / `marketplace.json` had never been bumped past `2.0.0`; both now track this
  file per the convention above.
- `scripts/new-harness.sh --force` no longer merges over an existing `.claude/` (which left
  stale old-version files in place). It now moves the existing folder to
  `.claude.bak-<UTC-ts>/`, copies the skeleton fresh, and restores build state from the backup:
  `ledger/` plus DESIGN/GOAL/STATE/PROGRESS/DECISIONS/FINDINGS/LEARNINGS/CODEMAP/PERF/TASKS/
  HANDOFF `.md`. Everything else arrives fresh; the backup is never deleted by the script.
- README's install command pointed at a misspelled GitHub handle (`R4Warith`); the repo is
  `R4Wraith/loopwright`.

### Changed
- README rewritten: install first, one statement per feature, no marketing claims; adds a
  "verified / not verified" section. Internal ticket IDs removed from user-facing comments.

## [3.1.0] — 2026-07-05

Plugin-only feature; **Harness-Version stays `3.0`** (operates on `idea.md` before any scaffold).

### Added
- **`/loopwright:enterprise`** — deepens an existing `idea.md` into an enterprise-grade PRD. It
  walks every `##` section and `Mx` milestone in order, fans out one questionnaire-author worker
  per unit, interviews the user unit-by-unit, and installs the answers **non-destructively**
  (snapshot to `idea.md.bak`; insert-only). Sits between `/loopwright:brainstorm` and
  `/loopwright:new`; optional.
- Pipeline references updated across `SKILL.md` and `README.md`:
  `/loopwright:brainstorm` → `/loopwright:enterprise` *(optional)* → `/loopwright:new` → `/start`.

## [3.0.0] — 2026-07-04

The scaffolding tool and the shipped harness both move to `Harness-Version: 3.0`. Where v2 kept
loop state as journal docs + a single loop-state counter, v3 makes the loop's structure explicit,
event-sourced, and crash-durable.

### Added
- **Event-sourced run ledger.** `ledger/events.jsonl` is the append-only source of truth for
  *history* (run/shift/slice/approval events), rotated to `ledger/archive/`. The former
  `loop.json` becomes a disposable cache rehydrated from the ledger. New hook `hooks/ledger.mjs`.
- **Operator shifts + `HANDOFF.md`.** A shift is one operator + one budget envelope, ending in
  exactly one authored `HANDOFF.md`; it survives `/clear`, compaction, and crashes, and the next
  shift reads the handoff first. New commands `/shift` and `/handoff`.
- **`WORKFLOW.md` — the verbatim run→shift→iteration→slice mechanism.** New hook
  `hooks/workflow-state.mjs` parses its `[workflow-state:*]` blocks and injects the one matching
  the current status every turn, with an exact-resume pointer; no fallback dict in code, so a
  deleted block degrades *visibly*. `WORKFLOW.md` carries the `Harness-Version` stamp.
- **`TASKS.md` work-axis.** New hook `hooks/tasks.mjs` — strict lifecycle (queued → planning →
  in_progress → verifying → committing → done, + blocked/dropped); a task must be *claimed*
  before any code is edited. The scaffolder seeds the first milestone's queue.
- **Curated subagent context (`manifests/`).** New hook `hooks/subagent-context.mjs` prepends a
  per-`subagent_type` read-list (paths + reasons, never inlined content) to every Task dispatch.
  Ships seeds for `reviewer` / `test-engineer` / `integrator`.
- **Verified-tree commit gate.** A slice is committed only against a stamped `git write-tree`;
  a tree that drifted since verify is refused and re-verified.
- **Shift + run budget model.** `hooks/loop-config.json` carries per-shift ceilings (active-time,
  idle-capped, + iterations) and cumulative per-run ceilings, plus milestone-gate TTL for clean
  headless convergence; `budget-stop.mjs` meters both scopes and posts the wind-down.
- `/loopwright:upgrade` diffs `WORKFLOW.md` as a mechanism file and excludes tailored/append-only
  state (`TASKS.md`, `HANDOFF.md`, `ledger/`, `manifests/`) from any diff or overwrite.

### Changed
- `SKILL.md`, `README.md`, and `references/` describe the v3 run/shift/iteration/slice model.
- `scripts/new-harness.sh` recursively copies the whole skeleton tree and chmods `scripts/`,
  `githooks/`, and the `.mjs` hooks.
- Generated command set: `/start` · `/goal` · `/loop` · `/status` · `/shift` · `/handoff` ·
  `/routine` · `/dream`.

## [2.0.0] — 2026-07-01

Initial release of Loopwright v2 as a versioned Claude Code plugin, packaging the v2 build
(journal ledger + versioning, portable hooks, AppSec agents, loop efficiency, bounded autonomy,
dream/reflection, hardening/idempotency, three-tier memory).

### Added
- `.claude-plugin/plugin.json` — the plugin manifest, decoupled from but cross-referenced
  against `Harness-Version: 2.0`.
- `commands/new.md` and `commands/upgrade.md` at the plugin root — `/loopwright:new` and
  `/loopwright:upgrade` (distinct from the un-namespaced commands the skill stamps into a
  *target* project's `.claude/commands/`).
- `/loopwright:upgrade` — a `Harness-Version`-keyed diff/upgrade path: reads a deployed
  harness's stamp, diffs only mechanism files, never touches journal/ledger files, `DESIGN.md`,
  or component-owner agents.
- `scripts/new-harness.sh` resolves the skeleton via `${CLAUDE_PLUGIN_ROOT}` when running from
  the installed plugin cache, with relative-path fallback for dev checkouts.
- `.claude-plugin/marketplace.json` — a self-hosted marketplace entry (`source: "."`).
