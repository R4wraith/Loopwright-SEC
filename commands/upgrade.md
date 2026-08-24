---
description: Diff a deployed .claude/ harness's mechanism files against the current plugin skeleton by Harness-Version, and let the user accept updates per file.
argument-hint: "(optional: target project directory, default is the current directory)"
disable-model-invocation: true
allowed-tools: Read, Bash(diff:*), Bash(grep:*), AskUserQuestion
---

# /loopwright:upgrade

Run this **inside a target project** that already has a deployed `.claude/` from an earlier
Loopwright scaffold. It closes audit finding **F26**: a deployed harness can (a) tell it's stale by
reading its own version stamp, and (b) get an explicit, reviewable upgrade path instead of silent
drift or a blind re-scaffold.

Target project directory: `$ARGUMENTS` if given, else the current working directory. Its
harness is expected at `<target>/.claude/`.

## Scope — mechanism files only

Only the **verbatim mechanism set** from `SKILL.md`'s Step 4 is ever diffed or offered for
whole-file update: `WORKFLOW.md`, `commands/`, the seven spine agents in `agents/` (`reviewer`,
`test-engineer`, `integrator`, `release-manager`, `performance-engineer`, `appsec-reviewer`,
`threat-modeler`), `hooks/`, `scripts/`, `githooks/`, and `settings.json`.

Everything else is tailored content or append-only project history and is **never diffed,
proposed, or written** — a fresh skeleton copy is never the right answer for it:

- the journal/ledger: `GOAL.md STATE.md PROGRESS.md DECISIONS.md FINDINGS.md LEARNINGS.md
  TASKS.md HANDOFF.md CODEMAP.md PERF.md ledger/` (`ledger/events.jsonl` is event-sourced run
  history; `TASKS.md`/`HANDOFF.md` are live intent state);
- `DESIGN.md`, `manifests/` (team-curated read-lists), component-owner agents (any
  `agents/<name>.md` outside the seven spine agents), and any file still carrying filled-in
  (non-`{{PLACEHOLDER}}`) project-specific content;
- **`CLAUDE.md`** — tailored by `/loopwright:new` (a skeleton copy would clobber the tailoring or
  reintroduce raw `{{...}}` tokens) and the carrier of the `Harness-Version:` stamp this command
  reads. The only operation ever performed on it is reading that line (step 1); constitution
  prose changes surface as an advisory note (step 4a), never a diff or an accept/reject — even if
  the user says "just update everything."

## Steps

1. **Read the target's stamp.** Extract the `Harness-Version:` line from
   `<target>/.claude/CLAUDE.md` (the version stamp) — or, for a `--merge`/`/loopwright:adopt` install
   that has no `.claude/CLAUDE.md`, from the `## Loopwright loop` section of the root `CLAUDE.md`. If the file or the line is missing, tell
   the user this doesn't look like a Loopwright-scaffolded `.claude/` and stop.
2. **Read the plugin's current stamp.** Extract the same line from
   `${CLAUDE_PLUGIN_ROOT}/assets/skeleton/dot-claude/CLAUDE.md` — what a fresh `/loopwright:new`
   would stamp today. (`WORKFLOW.md` carries the same stamp in its header and is diffed as a
   mechanism file in step 4, but the authoritative version compare is CLAUDE.md's.)
3. **Compare.**
   - **Equal** → report "up to date" (harness version matches the installed plugin's current
     skeleton contract) and stop. No files are touched.
   - **Target is behind** → continue to step 4.
4. **Diff, never overwrite.** For each mechanism file/dir that exists in both the target and the
   plugin skeleton, run something equivalent to:
   ```
   diff -u "<target>/.claude/<path>" "${CLAUDE_PLUGIN_ROOT}/assets/skeleton/dot-claude/<path>"
   ```
   Present each non-empty diff to the user. If the user tuned `WORKFLOW.md`'s
   `[workflow-state:*]` block bodies, this per-file diff is where they reconcile that against the
   new version.
4a. **`CLAUDE.md` advisory note.** If the skeleton `CLAUDE.md` prose changed between the target's
   stamped `Harness-Version` and the plugin's current one (per `CHANGELOG.md`), surface what
   changed as a plain-prose note for the user to hand-merge into their tailored `CLAUDE.md` at
   their own discretion.
5. **Ask, don't auto-apply.** For each mechanism file with a real diff, ask the user (via
   `AskUserQuestion` where available; otherwise in plain prose — same fallback note as
   `/loopwright:new`) whether to accept the plugin's current version for that file. Apply only the
   files the user explicitly accepts; never batch-apply without per-file confirmation, and never
   touch a file outside the mechanism set.
6. **Report.** Summarize what was updated and what was left as-is, and remind the user that
   `Harness-Version` reflects the *harness contract shape*, not this plugin's own release version —
   bumping one doesn't require bumping the other (see `CHANGELOG.md`'s compatibility table).

---
**Namespace note:** see `commands/new.md` for why this command's own namespacing
(`/loopwright:upgrade`) never collides with the target project's un-namespaced `/start`/`/goal`/
`/loop`/`/status`/`/shift`/`/handoff`/`/routine`/`/dream` commands, which are plain files in the *target*
project's `.claude/commands/`, not plugin components.
