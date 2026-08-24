# {{PROJECT_NAME}} — Claude Code autonomous build (drop-in)

**Drag this `.claude/` folder into your project root, open Claude Code there, and run `/start`.** That's it.

Everything loads automatically because it's all in `.claude/`: the constitution (CLAUDE.md), the
workflow contract (WORKFLOW.md), the safety + orchestration hooks (settings.json), the per-agent
context manifests, and the build journal.

## Start
```
# from your project root, with the .claude/ folder dropped in:
claude
/start
```
`/start` runs `node .claude/hooks/loop-state.mjs --init` — it wires the optional git-layer safety
hooks, checks your environment, opens the first shift (`s-<branch>-001`), and begins the autonomous loop
(starting with the keystone). It pauses only for an irreversible action, a real fork, a genuine
blocker, or a milestone gate.

## The loop model (see WORKFLOW.md)
Hierarchy: **run ⊃ shifts ⊃ sessions ⊃ iterations ⊃ slices**. A **shift** is one operator + one budget
envelope and always ends with a handoff (`.runtime/handoff/<operator>.md`). Each **iteration** picks a task off `TASKS.md`, builds it
in small **slices**, verifies, commits, and records the journal. `WORKFLOW.md` is the per-turn
playbook: `workflow-state.mjs` injects the block matching your current task status every turn.

## Profiles
This is the **full** profile. An existing repo gets **lite** by default (`new-harness.sh --merge`:
guard + secret-scan, pre-commit gate, `/quick`, reviewer + test-engineer, `check.sh`/`run-tests.sh` — no
loop, journals, CI or git-hook wiring); `--with journal,loop,githooks,ci` adds the rest, `--dry-run` shows the plan.
**Standalone rule:** with no `.claude/loop.json` every agent brief and every script here still works — briefs report
`F#` rows inline in the reply (same severity vocabulary), release-manager commits by pathspec + draft PR with no stamp,
and `scripts/`/`githooks/` print one `SKIP:` line per absent optional piece instead of failing.

## Quick fixes (no shift)
Outside a live shift the harness is inert: `workflow-state.mjs` injects nothing, journal-integrity
does not check your commits, nothing is claimed or stamped. Just edit, test, commit. Starting a shift
moves the journal watermark to the current HEAD, so commits humans made in between are never nagged.

## Hook cost (what each event spawns)
Every hook is one `node` process (~50–100 ms). On an ordinary turn **no hook spawns a subprocess or touches the network**: the Stop hook reads HEAD from `.git/` directly and runs `git diff` only when HEAD moved; `gh pr view` runs only while a milestone gate is pending (cached in `loop.json` per `milestone.pr_check_ttl_sec`) and once at `--end-shift`. Guard resolves the branch (one `git symbolic-ref`) only for a command its delivery rules match.

| Event | Hook | Cost outside a shift | Cost inside a shift |
|---|---|---|---|
| UserPromptSubmit | `workflow-state.mjs` | 1 spawn, ≤4 file reads, prints nothing | same + injects the status block |
| PreToolUse(Bash) | `guard.mjs` | 1 spawn, reads `guard-rules.json` | same |
| PreToolUse(Task) | `subagent-context.mjs` | 1 spawn, config read, passthrough | 1 spawn + config/ledger/manifest read; **exit 2** past `budget.max_dispatches_per_shift` or for an unlisted opt-in agent |
| PostToolUse(Edit/Write) | `secret-scan.mjs` | 1 spawn, scans the written file | same |
| Stop | `budget-stop.mjs` (+ journal check + usage meter) | 1 spawn, allow | 1 spawn; reads the transcript tail into `loop.json` `budget.usage`; `git diff` only when HEAD moved; `gh` only at a pending gate (cached) |
| PreCompact / SessionStart(compact) | `precompact-anchor.mjs` / `session-orient.mjs` | 1 spawn each, rare | same |

**Kill switches.** `LOOPWRIGHT_HOOKS=0` in the environment silences every harness hook (workflow-state,
subagent-context, budget-stop, journal check, anchors) — `guard.mjs` and `secret-scan.mjs` deliberately
ignore it. `"disableAllHooks": true` in `.claude/settings.local.json` turns off everything, safety included.

## Gates: no network, no false positives, flakes recorded not looped
- **Secrets.** `secret-scan.mjs` (PostToolUse), `githooks/pre-commit`, `scripts/check.sh` and CI share one engine and
  scan only **added** lines (vs the merge-base with the base branch — `scripts/base-ref.sh`). Excluded by default: `.env*`, `*.example`,
  `fixtures/`, `__snapshots__/`; JWT + quoted-password rules are off in `*.test.*`/`*.spec.*`/`__tests__/`.
  `hooks/secret-allowlist.txt` lists whole files; `node hooks/secret-scan.mjs --baseline` fills it from an
  existing repo (`new-harness.sh` runs it) — so a brownfield repo is green on day one without touching code.
- **Guard rules.** `hooks/guard-rules.json`: `block` (exit 2) or `warn` (permission prompt) regex rules
  — `prisma migrate reset`, `npm publish`, `terraform destroy`, `docker -v /:`, `npx <arbitrary>`… One JSON
  object per rule; `guard.mjs --selftest` validates it; a malformed file denies everything (fail-closed).
- **Tests.** `hooks/loop-config.json` `commands.{test,test_changed,lint,typecheck}` (filled by
  `scripts/detect-commands.sh --write`) drive `run-tests.sh`/`check.sh`; `{base}` in `test_changed` is the
  merge-base (`turbo --filter=...[{base}]`, `nx affected --base={base}`); `.claude/scripts/test-cmd` gets
  `--changed <base>`. `hooks/flaky-tests.txt`: a listed test is retried once and recorded as a `low`/`flaky`
  FINDINGS row — it never fails a gate alone. `npm audit`/`cargo audit` run only under `check.sh --deep`;
  in `pr` mode `pre-push` runs `check.sh --fast` only (CI runs the suite).

## Delivery: the draft PR is the unit of done
`hooks/loop-config.json` `delivery.mode` — **`pr`** (default): every verified slice is committed on a feature
branch, pushed, and lands in a **draft PR** whose body `scripts/pr-evidence.sh` composes from the harness
(task row, verify tier + stamped tree, open findings, gate result, milestone review). CI (`ci/loopwright-gate.yml`
→ `.github/workflows/`) reruns the gate headlessly; a **GitHub approval on the PR clears the milestone gate**
(`budget-stop.mjs`) — no local `--approve` needed. The agent never merges: `guard.mjs` blocks `git push` to the
base branch, `git merge` while on it, and `gh pr merge` (also in `settings.json` deny). **`trunk`**: merge-when-green,
delivery rules off. **Base branch** (`delivery.base`): detected at install by `scripts/detect-commands.sh --write` (`gh repo view`, else
`origin/HEAD`, else `main`) and resolved everywhere through `scripts/base-ref.sh` (`--name` / merge-base; `$LOOPWRIGHT_BASE_BRANCH`
overrides; HEAD~1 only with a printed reason) — `check.sh`, `run-tests.sh`, `check-gate.sh --ci`, CI. **Rebase**: a plain,
non-interactive `git rebase <base>` / `origin/<base>` / `--continue|--abort|--skip` on a feature branch passes the guard in both
modes; `-i`, `--onto`, `--exec`, `--force-rebase`, a non-base upstream, or any rebase while on the base stay blocked. Staging is by pathspec (`loop-state.mjs --set-verified-tree --paths …`), never `git add -A`.

## CI (headless)
Copy `ci/loopwright-gate.yml` to `.github/workflows/` (`new-harness.sh --profile full` / `--with ci` does, only when absent). On every PR: hook self-test,
`check-gate.sh --ci`, added-lines secret sweep, `check.sh --fast`, tests, evidence print — 20-minute job timeout, `LOOPWRIGHT_BASE_BRANCH`
set from the PR's target. The findings gate **warns** by default (an open `high` from another branch never fails your PR);
`verify.ci_gate: "block"` in `loop-config.json` fails the PR only on rows this branch added to `FINDINGS.md`.
Optional read-only AI review job: set repo variable `LOOPWRIGHT_AI_REVIEW=true` + secret `ANTHROPIC_API_KEY`;
it runs with `--max-turns 5`, a scoped `--allowedTools`, a 10-minute timeout, never on drafts or forks.

## Multi-dev (branches, several machines)
- **One live shift per branch.** Shift ids are `s-<branch-slug>-NNN`; every ledger event carries `branch`.
  A teammate's open shift merged in from another branch is never adopted or closed by yours; `--doctor`
  lists it, and flags any shift id that was started twice (pre-3.1 ledgers).
- **Per-machine state is untracked** — `.claude/.gitignore` ships: `loop.json`, `.runtime/` (shift lease,
  the compaction anchor `anchor.md`, the per-operator handoff `handoff/<operator>.md`). `new-harness.sh`
  also appends both paths to the root `.gitignore` (full profile / `--with loop` only).
- **Append-only files merge by union** — `.claude/.gitattributes`: `ledger/events.jsonl`, `PROGRESS.md`,
  `LEARNINGS.md`, `FINDINGS.md`, `DECISIONS.md`. Their ids are minted collision-free
  (`loop-state.mjs --new-id F|L|D` → `F-<yyyymmdd>-<4hex>`), so two branches never clash on an id or a tail line.
- `TASKS.md` still merges textually (status cells are rewritten in place) — keep one branch per task row, or resolve by intent.

## Recommended (optional)
- Persistent memory across sessions: `npx claude-mem install`, then restart Claude Code.
- Hands-off runs: `claude --enable-auto-mode`, then Shift+Tab to **auto** — the budget backstop bounds it.

## Notes
- Greenfield: confirm the language in `DECISIONS.md` (D2) before the keystone is generated. Existing repo
  (installed with `new-harness.sh --merge` / `/loopwright:adopt`): no D2 stop, no keystone — `STATE.md` opens at
  `M-adopt`, `CODEMAP.md` is derived from the code tree, and your root `CLAUDE.md`/`CONTRIBUTING.md` conventions win.
- Task status cells change ONLY through `node .claude/hooks/loop-state.mjs --task <id> --to <status>`
  — hand-edits to `TASKS.md` are detected by `--doctor`, never silently reverted.
- `.claude/loop.json` is a git-ignored (`.claude/.gitignore`), disposable counter cache — losing it loses
  nothing (it rehydrates from `.claude/ledger/events.jsonl`). The git-tracked journal (STATE/PROGRESS/TASKS/
  DECISIONS/FINDINGS + the ledger) is the truth; the live handoff is per operator under `.runtime/handoff/`.
- The **product source code** you build lives at the **project root**; `.claude/` stays config + journal.

## What's inside
`CLAUDE.md` (how we work) · `WORKFLOW.md` (the run→shift→iteration→task contract) · `DESIGN.md` (what
we build) · `GOAL/STATE/PROGRESS/DECISIONS/FINDINGS/LEARNINGS/PERF/CODEMAP.md` · `TASKS.md` (the task
board) · `HANDOFF.md` (handoff template + pointer to `.runtime/handoff/<operator>.md`) · `manifests/`
(per-agent read-lists) · `hooks/` + `settings.json` · `ledger/` (append-only run history) · `scripts/` ·
`githooks/` · `.gitignore` + `.gitattributes` (multi-dev hygiene).
