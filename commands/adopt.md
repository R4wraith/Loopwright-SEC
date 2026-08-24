---
description: Add the Loopwright loop to an EXISTING repo (Path B) — additive install, CODEMAP derived from the code, conventions inherited, no keystone/D2 interview.
argument-hint: "(optional: repo root, default is the current directory)"
disable-model-invocation: true
allowed-tools: Read, Write, Edit, Bash(ls:*), Bash(find:*), Bash(cat:*), Bash(git:*), Bash(node:*), Bash(bash:*), Bash(grep:*), AskUserQuestion
---

# /loopwright:adopt — existing repo

Use this instead of `/loopwright:new` whenever the target already has code. Nothing here asks
what to build or what the keystone is: the repo already answered that. The harness arrives
additively (`new-harness.sh --merge`), the journal is seeded from the code and the backlog, and
the repo's own conventions win over the harness's.

Target: `$ARGUMENTS` if given, else the current directory.

## 1 — Detect (read, don't ask)
Read, in this order, and note what exists: `package.json` (+ `workspaces`, `pnpm-workspace.yaml`,
`turbo.json`, `nx.json`), `Cargo.toml`, `go.mod`, `pyproject.toml`; `.github/workflows/*`, `.gitlab-ci.yml`;
`CONTRIBUTING.md`, root `CLAUDE.md`, `.claude/` (settings.json, commands/, agents/), `.github/PULL_REQUEST_TEMPLATE.md`,
`.husky/` / `lefthook.yml`; the top-level source dirs. Stack, package manager, test runner, CI
provider, and default branch (`git symbolic-ref refs/remotes/origin/HEAD`) are facts — record them,
never confirm them. Ask exactly one thing if it is missing: **the backlog** — which items (issue
numbers, a milestone name, or 3–8 lines pasted) the loop should land first.

## 2 — Install additively
```
bash "${CLAUDE_PLUGIN_ROOT}/scripts/new-harness.sh" <repo> --merge --dry-run     # show the plan
bash "${CLAUDE_PLUGIN_ROOT}/scripts/new-harness.sh" <repo> --merge               # lite profile
```
Show the user the `--dry-run` plan (files to add, hooks to wire, anything outside `.claude/`) and
ask which footprint they want before writing:
- **lite (default)** — guard + secret-scan hooks, `githooks/pre-commit` (not wired), `/quick`,
  `reviewer` + `test-engineer`, `check.sh`/`run-tests.sh` with `loop-config.json` `commands.*`,
  `flaky-tests.txt`, a short README. Nothing outside `.claude/` except the CLAUDE.md section; no
  journals, no loop, no CI workflow. Steps 3–4 below shrink to "guard rules + verify green".
- **`--with loop,journal`** — the autonomous loop (`/start`, `/loop`, `/shift`, ledger, journals; adds the
  root `.gitignore` lines). **`--with githooks`** adds pre-push; **`--with ci`** adds
  `.github/workflows/loopwright-gate.yml` (only if absent). `--profile full` = all of them.
`--merge` (header of the script has the exact rules) deep-merges `settings.json` (your hooks kept and
first, only the profile's hooks appended; `permissions.deny` unioned; your `allow` untouched), never
overwrites an existing command/agent (ours lands as `loopwright-<name>.md`), and appends a short
`## Loopwright` section to the root `CLAUDE.md` instead of writing a second constitution. It also fills
`loop-config.json` `commands.*` from the toolchain and baselines the secret scan
(`hooks/secret-allowlist.txt`) so `.env`/fixtures don't trip it. It never sets `core.hooksPath`. Tell
the user what the script printed (kept / renamed / merged), then check `git status` — everything it
touched should be additive.

## 3 — Seed the journal from the repo (no keystone, no D2) — only with `--with journal`/`loop`
Lite install: skip to the **Guard rules** bullet at the end of this section.
- **`CODEMAP.md` Modules** — one row per real boundary from the code tree: workspace packages,
  top-level `src/*` / `apps/*` / `packages/*`, `go.mod` / `Cargo` workspace members. `responsibility`
  from the package README or the entry file's header; `depends on` from the manifest's internal deps.
  Key symbols stay empty (like FINDINGS). `Codemap-Scale: codemap-only`.
- **`DESIGN.md`** — architecture *as found* (3–10 lines: what runs where, the main data flow, the
  boundary that hurts most). Skip keystone and build order; put "later/backlog" only if the team said so.
- **`GOAL.md`** — mission: "Land the agreed backlog in <repo> without regressions." Success criteria:
  `backlog items <X..Y> merged with CI green` + `no new blocker/high in FINDINGS.md`. Non-goals: what
  the team said is out of scope (rewrites, upgrades not on the backlog).
- **`STATE.md`** — header `Milestone: M-adopt`; **Now:** `/start`; **Next:** the first backlog task;
  **Blockers:** none; `## Milestones`: `- [ ] M-adopt — backlog items <X..Y> merged with CI green`.
- **`TASKS.md`** — one queued row per backlog item, checkable outcome each; first row = smallest.
- **`DECISIONS.md`** — `D1 — Adopt: harness added additively to <repo>`; `D2 — Stack: <detected> (existing)`;
  drop the "confirm in iteration 1" wording. `D3` as shipped.
- **`PROGRESS.md`** first entry: "adopt — harness installed with --merge; nothing of the repo changed".
- **If `.claude/CLAUDE.md` was written** (no root constitution existed): fill `{{GIT_CONVENTIONS}}` from
  `CONTRIBUTING.md` / PR template (commit format, branch naming, squash vs merge, review rules — quote,
  don't invent); `{{LANGUAGE}}` = detected stack, rationale "existing"; `{{ROSTER_LIST}}` = one
  component-owner per CODEMAP module that has an obvious owner, else none. If the root `CLAUDE.md` got
  the appended section instead, there is nothing to fill — the repo's file already carries its conventions.
- `hooks/loop-config.json`: `delivery.mode` stays `pr`; set `delivery.base` if the default branch is not `main`.
- **Guard rules:** propose 1–3 `hooks/guard-rules.json` lines from the detected stack (`prisma migrate reset`,
  `npm publish`, `terraform destroy`, a prod deploy script) — show them, add only what the user accepts.

## 4 — Verify the install is inert and green
`node .claude/hooks/guard.mjs --selftest` · `bash .claude/scripts/check.sh --fast` (must be green
without touching product code — if the secret sweep hits, re-run `node .claude/hooks/secret-scan.mjs --baseline`)
· `grep -rn '{{' .claude` empty · `git status` shows only additions plus the CLAUDE.md/.gitignore appends.

## 5 — Hand off
Tell the user: commit the `.claude/` folder on a branch and open it as a PR like any change. Lite:
that's it — `/quick` for small changes, dispatch `reviewer`/`test-engineer` when a change warrants it,
`git config core.hooksPath .claude/githooks` (or chain from husky/lefthook) if they want the pre-commit
secret gate, and `new-harness.sh . --merge --with loop,ci --dry-run` when they want more. With the loop:
`/start` opens the run at `M-adopt` (no language stop) and `/loop` claims the first backlog task.
Outside a shift nothing changes for the team — only guard + secret-scan are on. Milestone = the
backlog PRs merged with CI green; a PR approval clears the gate.

---
`/loopwright:adopt` is the plugin's own command (Path B of `SKILL.md`); `/loopwright:new` is Path A
(greenfield). Both end at the project's un-namespaced `/start`.
