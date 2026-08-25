<div align="center">

<img src="assets/loopwright.svg" alt="Loopwright — autonomous build harness for Claude Code" width="640">

### Turn an idea into a `.claude/` folder that builds it — task after task, hands-off.

[![plugin](https://img.shields.io/badge/plugin-v3.3.0-6366F1?style=flat-square)](CHANGELOG.md)
[![harness](https://img.shields.io/badge/Harness--Version-3.0-22D3EE?style=flat-square)](CHANGELOG.md#harness-version-compatibility)
[![tests](https://img.shields.io/badge/hook%20tests-662%20passing-34D399?style=flat-square)](#-verified--not-verified)
[![Claude Code](https://img.shields.io/badge/Claude%20Code-plugin%20%2B%20skill-D97757?style=flat-square)](https://claude.com/claude-code)
[![license](https://img.shields.io/badge/license-MIT-64748B?style=flat-square)](LICENSE)

**[Install](#-install) · [Quickstart](#-quickstart) · [Commands](#-commands) · [What you get](#-what-you-get) · [The loop](#-the-loop) · [Safety](#-safety-and-limits) · [Verified](#-verified--not-verified)**

</div>

---

Loopwright is a Claude Code plugin that scaffolds an autonomous build harness. Point it at a project
idea; it runs a short architecture interview and writes a tailored `.claude/` folder into your project.
From then on Claude Code works as a **lead engineer + PM**: it claims the highest-leverage task,
dispatches specialist subagents, reviews and tests its own work, commits against a verified tree,
records status to an event-sourced ledger, and repeats — pausing at milestones and real forks, and
winding each work shift down with a handoff document.

<table>
<tr>
<td width="33%" valign="top">

#### 🔁 A loop that survives
Event-sourced ledger, operator shifts, exact-resume pointers. `/clear`, compaction or a crash loses nothing.

</td>
<td width="33%" valign="top">

#### 🧭 Tailored, not templated
A short interview picks the keystone and build order, then generates the design doc and the
component-owner subagent roster **for your idea**.

</td>
<td width="33%" valign="top">

#### 🛡️ Deterministic gates
Node hooks — command guard, secret scan, budget backstop, verified-tree commit gate — each with its
own test suite. 662 tests, green.

</td>
</tr>
</table>

---

## 📦 Install

> **Requirements** — [Claude Code](https://claude.com/claude-code), `git`, `bash`, and `node` on
> `PATH` (Node 22 or 24; the hooks are plain `.mjs`). Without `node` the harness still installs and
> degrades to Claude Code's own permission floor, printing an explicit downgrade banner at `/start`.

<!-- Canonical install block. If the install story changes, change it here and nowhere else. -->

### Option A — as a plugin (recommended)

Versioned updates plus namespaced `/loopwright:*` commands. Run these **inside Claude Code**:

```
/plugin marketplace add R4wraith/Loopwright-SEC
/plugin install loopwright@loopwright-marketplace
```

Verify it landed — `/help` should now list `/loopwright:brainstorm`, `:enterprise`, `:new`,
`:adopt`, `:upgrade`:

```
/plugin
```

Update later with `/plugin marketplace update loopwright-marketplace`, remove with
`/plugin uninstall loopwright@loopwright-marketplace`.

### Option B — as a plain skill folder

Auto-triggered skill, but no `/loopwright:*` commands:

```bash
git clone https://github.com/R4wraith/Loopwright-SEC ~/.claude/skills/loopwright
```

`SKILL.md` must end up directly at `~/.claude/skills/loopwright/SKILL.md`. If you just created
`~/.claude/skills/`, restart Claude Code so it watches the new directory.

### Option C — from a local checkout (development)

```bash
git clone https://github.com/R4wraith/Loopwright-SEC && cd Loopwright-SEC
claude --plugin-dir .        # loads the plugin straight from the checkout
bash scripts/selftest.sh     # reproduces every claim in "Verified" below
```

---

## 🚀 Quickstart

### New project

```
/loopwright:brainstorm     # one-question-at-a-time interview → writes idea.md
/loopwright:enterprise     # optional: deepen idea.md into a detailed PRD (non-destructive)
/loopwright:new            # reads idea.md → writes the tailored .claude/ into your project
```

Then, in the project:

```bash
cd your-project
claude          # Shift+Tab to "auto" for hands-off runs
/start          # opens the run + first shift, runs the guard self-test, enters the loop
```

Already have an `idea.md`, or just want to describe the project out loud? `/loopwright:new` runs its
own shorter interview and scaffolds directly.

### Existing repo

```
/loopwright:adopt          # additive install — nothing of yours is overwritten
```

No keystone interview, no language stop. It runs `scripts/new-harness.sh <repo> --merge`, which is
**additive**: your `settings.json` hooks and `allow` list are kept (ours appended, `deny` unioned),
your commands and agents are never overwritten (ours land as `loopwright-<name>.md` on collision),
and a short `## Loopwright` section is appended to your root `CLAUDE.md` instead of a second
constitution.

`--merge` installs the **`lite`** profile by default:

|  | `lite` (default for `--merge`) | `full` (greenfield default) |
|---|---|---|
| **Footprint** | ~19 files, all under `.claude/` | the whole skeleton |
| **Hooks** | guard + secret-scan | + workflow-state, ledger, tasks, budget, journal integrity, usage |
| **Gates** | pre-commit secret gate (never wired for you) | + pre-push, `.github/` CI workflow |
| **Agents** | reviewer · test-engineer | + integrator · release-manager · appsec-reviewer · your component-owners |
| **Commands** | `/quick` | `/start /quick /goal /loop /status /shift /handoff /routine /dream` |
| **Journal + loop** | opt-in | included |
| **Touches outside `.claude/`** | one `CLAUDE.md` section | + root `.gitignore`, `.github/` |

Opt in per piece with `--with journal,loop,githooks,ci`, or take everything with `--profile full`.
`--dry-run` prints the exact plan and writes nothing. With the loop installed, adopt seeds
`CODEMAP.md` from the code tree, `GOAL.md` as *"backlog items X..Y merged with CI green"*, and
`STATE.md` at `M-adopt`.

### Upgrading an existing harness

`/loopwright:upgrade` refreshes mechanism files by `Harness-Version` stamp and never touches your
journal, ledger, task/handoff state, or tailored `CLAUDE.md` (it only prints an advisory diff for you
to hand-merge). Only `scripts/new-harness.sh --force` replaces `CLAUDE.md` — and it moves the old one
into a timestamped backup first.

---

## 🎛 Commands

**From the plugin** (namespaced, available everywhere):

| Command | What it does |
|---|---|
| `/loopwright:brainstorm` | Principled one-question-at-a-time interview → `idea.md` |
| `/loopwright:enterprise` | Deepen `idea.md` into a full PRD, additively (original preserved) |
| `/loopwright:new` | Scaffold the tailored `.claude/` into a target project |
| `/loopwright:adopt` | Path B: add the loop to an **existing** repo, additively |
| `/loopwright:upgrade` | Diff a deployed harness against the current skeleton, per file |

**Stamped into your project** by the scaffolder (un-namespaced, `full` profile):

| Command | What it does |
|---|---|
| `/start` | Open the run + first shift, self-test the guard, enter the loop |
| `/loop` | Run iterations until a stop condition |
| `/quick` | The T0 hatch — one small change, minimal ceremony (also in `lite`) |
| `/status` | Where the run is: shift, budget, board, findings |
| `/goal` | Restate or amend the mission |
| `/shift` · `/handoff` | Open/close a work shift; author the handoff |
| `/routine` · `/dream` | Scheduled maintenance; reflection pass |

---

## 🗂 What you get

One folder, loaded automatically by Claude Code every session:

```
your-project/.claude/
├── CLAUDE.md            constitution: principles, roster, definition of done (Harness-Version stamped)
├── WORKFLOW.md          the verbatim run → shift → iteration → slice mechanism; a hook parses its
│                        [workflow-state:*] blocks and injects the one matching the current status
│                        every turn, with an exact-resume pointer
├── DESIGN.md            your architecture: the keystone and the build order
├── GOAL / STATE / PROGRESS / DECISIONS   the git-tracked build journal (truth for intent)
├── TASKS.md             the work axis: strict status lifecycle; a task must be claimed before edits
├── HANDOFF.md           the shift handoff: read first at orient, authored at wind-down
├── FINDINGS.md          security/review findings; no blocker/high may sit unresolved at a milestone
├── LEARNINGS.md · CODEMAP.md · PERF.md   durable lessons; curated code map; performance budgets
├── ledger/events.jsonl  append-only event-sourced run history (truth for what happened);
│                        loop.json is a disposable cache rehydrated from it
├── manifests/           per-subagent curated read-lists, prepended to every Task dispatch
├── commands/            /start /quick /goal /loop /status /shift /handoff /routine /dream
│                        (in a repo that already had one of these names, ours is loopwright-<name>)
├── agents/              reviewer · test-engineer · integrator · release-manager ·
│                        appsec-reviewer (T3) · opt-in performance-engineer / threat-modeler (the security
│                        finders are read-only: they find, never fix) + your component-owners
├── hooks/ + settings.json   Node hooks: command guard + secret scan, workflow-state injector,
│                        subagent-context prepender, shift/run budget backstop, ledger + task
│                        engine, compaction recovery, journal integrity — each with a test suite
├── scripts/ + githooks/ run-tests · check · check-gate · gui-smoke; pre-commit + pre-push gates
└── semgrep.yml
```

Product code lives at the project root (`src/`, etc.); `.claude/` stays config + journal + ledger.
The reusable parts ship as-is; the tailored parts (keystone, build order, component-owner agents +
manifests, seeded decisions/code map/task queue) are generated for your idea.

---

## 🔁 The loop

```mermaid
flowchart LR
    A["🧭 orient<br/><sub>handoff · journal · ledger<br/>code map · claim a task</sub>"] --> B["🤔 check<br/><sub>simpler way?<br/>wrap, don't build</sub>"]
    B --> C["🔨 build<br/><sub>dispatch subagents<br/>tier-routed + manifests</sub>"]
    C --> D["✅ verify<br/><sub>read-only review + tests<br/>tiered by slice size</sub>"]
    D --> E["🔗 integrate"]
    E --> F["📦 commit<br/><sub>only if the tree still<br/>equals what was verified</sub>"]
    F --> G["📝 record<br/><sub>ledger append · findings<br/>works / stubbed / next</sub>"]
    G -.-> A
    D -. finding .-> C

    G --> H{{"milestone?"}}
    H -- yes --> P["⏸ hard pause<br/><sub>even in auto mode</sub>"]

    style A fill:#1e293b,stroke:#818CF8,color:#E6EDF3
    style D fill:#1e293b,stroke:#34D399,color:#E6EDF3
    style F fill:#1e293b,stroke:#22D3EE,color:#E6EDF3
    style P fill:#3f1d2e,stroke:#F472B6,color:#F2F6FC
```

Subagents are routed to a declared model tier — **Opus** for judgment, **Sonnet** for building,
**Haiku** for mechanical git work — each with its curated manifest. Verification is tiered by slice
size (T2 is two Sonnet dispatches; `appsec-reviewer` gates milestones).

The loop stops to ask only for an irreversible action, a real fork, a genuine blocker, or a
trust-boundary guess. A deterministic budget hook (active-time + iterations per shift, cumulative per
run) winds an unattended run down with a full `HANDOFF.md` before it can run away; because state is
event-sourced, a `/clear`, compaction, or crash loses nothing — the next shift replays the ledger and
resumes.

---

## 🛡 Safety and limits

> [!WARNING]
> The guard hooks are a best-effort backstop, **not a sandbox**. They block common destructive forms
> (`rm -rf` of protected paths, pipe-to-shell, force-push) and secret writes, and fail closed where
> they run — but a determined agent, `--no-verify`, or write-then-run indirection can get past them.
> **Run under version control.**

If `node` is not resolvable, the rich guard degrades to Claude Code's own permission-deny floor and
`/start` prints an explicit downgrade banner. The scanners log a secret's *location*, never the
secret itself.

---

## 🔬 Verified / not verified

Every line below is reproduced by one shipped script — **`bash scripts/selftest.sh`** — re-run against
this exact tree on 2026-08-25 (Node 24). Its output, verbatim:

```
== 1. hook tests
# tests 662
# pass 662
# fail 0
== 2. skeleton CLAUDE.md line count
CLAUDE.md: 53 lines
== 3. no {{placeholders}} outside the skeleton
none
== 4. --merge --profile full keeps everything of the user's
merge: user hook/command/agent/CLAUDE.md all preserved; harness added; idempotent
== 5. --merge default = lite profile
lite: 20 files, hooks wired: guard.mjs + secret-scan.mjs; nothing outside .claude/ but the CLAUDE.md section; check/tests/guard/pre-commit green
lite: commands.test honored without loop.json
== 6. --dry-run writes nothing
dry-run: plan printed (lite + full); working tree untouched
== 7. fresh install = full skeleton; --with loop upgrades lite additively
fresh: byte-identical to the skeleton; --with loop: loop runtime + hooks added, githooks/.github untouched, .gitignore appended
== 8. standalone: scripts + git hooks degrade with SKIP, never fail; briefs carry the rule
standalone: check/check-gate/pr-evidence/pre-commit/pre-push/run-tests all SKIP + exit 0; pattern file still fail-closed; 7 briefs carry the rule
== 9. G19: base branch detected + honored; plain rebase allowed; CI findings gate scoped to the branch
g19: base=master detected + honored (check/run-tests/guard/base-ref override); rebase onto base allowed, -i / non-base / on-base blocked; CI gate warn by default, block scoped to this branch's rows
== 10. G20/G21: commands <= 6KB; gh is spawned only from pr-approval.mjs; Stop hook meters usage
commands: all <= 6KB
gh: only pr-approval.mjs · usage metering: wired
== selftest OK
```

<details>
<summary><b>What each step actually asserts</b></summary>

- **Step 1** runs `node --test --test-reporter=tap assets/skeleton/dot-claude/hooks/*.test.mjs`
  (glob-expanded; directory mode is unreliable on some Node builds — and the reporter is pinned
  because Node's default changed between majors) and fails on any non-zero `# fail`.
- **Step 4** builds a temp repo that already has `.claude/settings.json` (a custom PreToolUse and
  PostToolUse hook, an `allow` entry, an unknown key), a custom `commands/status.md`, a custom
  `agents/reviewer.md`, and a root `CLAUDE.md`; runs `new-harness.sh --merge --profile full` twice; and
  asserts the user's hooks are still first, `allow` and the unknown key survive, `deny` is unioned without
  duplicates, the user's command/agent are byte-identical with ours beside them as
  `loopwright-status.md` / `loopwright-reviewer.md`, no `.claude/CLAUDE.md` was written, the appended
  section is ≤12 lines and present exactly once.
- **Step 5** builds a brownfield repo (a `.env`, a fixture with an AWS-shaped key, a secret-shaped
  `config.py`, its own `.gitignore`, `.github/workflows/ci.yml` and root `CLAUDE.md`), runs plain
  `new-harness.sh --merge`, and asserts the `.claude/` tree equals `assets/skeleton/profiles/lite.txt`
  (+ README) exactly, `settings.json` wires only `guard.mjs` + `secret-scan.mjs` with the deny list,
  `git status` shows only `CLAUDE.md` + `.claude/`, `.gitignore`/`.github/`/`core.hooksPath` are untouched,
  and — with only lite files present — `check.sh --fast`, `run-tests.sh --changed`, `guard --selftest`,
  the pre-commit gate and the push-to-main block all behave; `flaky.mjs` says `not recorded` without `FINDINGS.md`;
  a `commands.test` set in `loop-config.json` is what `run-tests.sh` runs, still with no `loop.json`.
- **Step 6** asserts `--dry-run` (lite and full) prints the plan — wired hooks and every path outside `.claude/` —
  and leaves the working tree clean.
- **Step 7** asserts a fresh install is byte-identical to the skeleton (incl. verbatim `settings.json`, the CI
  workflow and root `.gitignore` lines) and that `--merge --with loop` on the lite repo adds the loop runtime
  and its hooks, appends (not replaces) the root `.gitignore`, and leaves `githooks/pre-push` and `.github/` alone.
- **Step 8** (standalone) builds a repo whose `.claude/` has only `scripts/`, `githooks/` and
  `hooks/secret-patterns.txt` — no `loop.json`, `loop-config.json`, `secret-scan.mjs`, `flaky.mjs`, ledger or
  `FINDINGS.md` — and asserts `check.sh --fast`, `check-gate.sh`, `pr-evidence.sh --print`, `pre-commit`,
  `pre-push` and `run-tests.sh --changed` each exit 0 with an explicit `SKIP:` line (and `run-tests.sh` still
  runs the `test-cmd` hatch), that `pre-commit` still blocks without `secret-patterns.txt`, and that every
  `agents/*.md` carries exactly one ≤4-line `**Standalone rule**` block (canonical text:
  `references/agent-roster.md`).
- **Step 9** clones a bare repo whose default branch is `master`, runs a fresh install, and asserts
  `delivery.base=master` was written, `base-ref.sh --name` says `master` (`$LOOPWRIGHT_BASE_BRANCH` overrides), `check.sh
  --print-changed` lists every commit since the merge-base with `master` (not `HEAD~1`), the guard passes a plain
  `git rebase origin/master` / `--continue` on a feature branch and blocks `-i`, `origin/main`, `push origin master`, and any
  rebase while on `master`; a real `git rebase origin/master` runs; and with an open `high` row committed on `master` plus one
  on the branch, `check-gate.sh --ci` exits 0 with `::warning` annotations by default, `LOOPWRIGHT_CI_GATE=block` fails only
  on the branch's row and passes once that row is resolved, while the local (non-`--ci`) gate still fails.
- **Step 10** asserts every `commands/*.md` is ≤ 6KB, that `gh pr view` is spawned from
  `hooks/pr-approval.mjs` only (budget-stop consults it solely while a milestone gate is pending, cached in
  `loop.json` for `milestone.pr_check_ttl_sec`; `--end-shift` refreshes once; an ordinary Stop makes no
  network call — pinned by `budget-stop.test.mjs` with a counting fake `gh`), and that the Stop hook reads
  `transcript_path` into `loop.json` `budget.usage` with `budget.max_tokens_per_shift` as a ceiling
  (`usage.test.mjs` meters a fixture transcript; `--status` labels the figure "list-price estimate" or
  "rough estimate — no transcript").
- `claude plugin validate .` passes (manifest at `.claude-plugin/`).
- `--backup` / `--force` semantics (move aside; copy fresh; `--force` restores `ledger/` + the
  unstamped journal `.md`) are as the script header states; they are not exercised by `selftest.sh`.

</details>

**Not verified:** a marketplace install was not exercised end-to-end for this release; runtime
model-tier routing is declared per agent but not independently observed; the harness travels to
other `SKILL.md`-aware agents only in the sense that it is plain files — the hooks, routing, and
budget mechanics assume Claude Code.

---

## 🧩 Customizing

The skeleton is a default, not scripture: add component-owners in `agents/` (+ a
`manifests/<name>.jsonl` each), adjust each agent's declared model tier, tune secret patterns
and budget ceilings in `hooks/loop-config.json`, and edit `WORKFLOW.md`'s block bodies — but
**never delete a block**; a missing status degrades visibly. Keep the load-bearing parts: keystone
ordering, the ledger + gates, the shift/handoff model, and the hooks.

## 🔢 Versioning

`.claude-plugin/plugin.json` is the plugin version; the `Harness-Version` stamp in a generated
project's `CLAUDE.md`/`WORKFLOW.md` is the deployed contract `/loopwright:upgrade` keys on. The
mapping between the two lives in [CHANGELOG.md](CHANGELOG.md).

<details>
<summary><b>Repo layout</b></summary>

```
Loopwright-SEC/
├── .claude-plugin/        plugin manifest + marketplace entry
├── SKILL.md               the skill entry (the scaffolding process)
├── commands/              /loopwright:brainstorm · enterprise · new · adopt · upgrade
├── references/            the method, workflow, agent roster, conventions, worked example
├── assets/
│   ├── idea.template.md   the design template for the planning session
│   ├── skeleton/dot-claude/   the deployable harness (copied + tailored per project)
│   └── skeleton/ci/       the headless PR gate workflow
├── scripts/
│   ├── new-harness.sh     installs a profile (lite | full, --with opt-ins, --dry-run) into a target project
│   ├── merge-settings.mjs the settings.json deep-merge --merge uses
│   └── selftest.sh        reproduces the "Verified" section above
└── CHANGELOG.md
```

</details>

## 🙏 Acknowledgements

Andrej Karpathy (the coding-agent failure modes the rules counter), the practice of wrapping
mature tools rather than rebuilding them, and Anthropic's skill and plugin conventions.

## License

[MIT](LICENSE) © Ofek Moalem
