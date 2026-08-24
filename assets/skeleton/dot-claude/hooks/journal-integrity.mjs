#!/usr/bin/env node
// v3 journal-integrity.mjs — the "don't fake progress" check (v2 F9 logic carried
// verbatim, plus the v3 ledger duties).
//
// G4/G10 (real-world fitness): this check now runs ONCE PER TURN inside the Stop
// hook (budget-stop.mjs calls `checkJournal`) instead of shelling to git after every
// Bash call, and it is INERT unless a shift is live. Commits made by a human
// outside a shift are never the harness's business: `--start-shift`/`--init` move
// the `last_commit_sha` watermark to HEAD, so only commits landed while the shift
// is open are ever diffed. Standalone `node journal-integrity.mjs` still works (the
// tests drive it that way) and applies the same live-shift gate.
//
// When a NEW commit landed (HEAD advanced past loop.json's last_commit_sha) and it
// touched no journal file, emit a "don't fake progress" advisory — `decision:"block"`
// surfaces the reason to Claude, nudging a journal update rather than hard-failing.
// `last_commit_sha` is intentionally NOT advanced past a dirty commit — the advisory
// re-fires on the next Stop until a later commit's diff range includes a journal
// touch, at which point the whole range is considered caught up and the watermark
// jumps to the new HEAD. `stop_hook_active` (the re-invocation after a block) is a
// one-shot: the advisory never blocks the same turn twice.
//
// v3 changes (§8/WP2):
//   - The journal set is {STATE.md, PROGRESS.md, TASKS.md, HANDOFF.md, anything
//     under ledger/} — committing the ledger at Record satisfies the check.
//   - New-HEAD detection appends `slice_committed{sha, journal_touched}` to the run
//     ledger ONCE per new HEAD (deduped against the ledger before writing; union
//     merges stay idempotent). The event lands BEFORE the loop.json watermark write.
//   - Watermark bootstrap consults the ledger's last `slice_committed` / the last
//     `shift_started.head` BEFORE forgiving: a null/invalid watermark prefers the
//     ledger value over HEAD, so deleting loop.json no longer forgives an
//     un-journaled commit (§2.3.5).
//
// Fail-safe: not a git repo, git not on PATH, or any internal error => log to stderr
// and no-op. LOOPWRIGHT_HOOKS=0 disables it (exit 0 + stderr).

import { readFileSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

import { readState, writeState } from './loop-state.mjs';
import { appendEvent, readLedger } from './ledger.mjs';

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

const JOURNAL_FILES = ['STATE.md', 'PROGRESS.md', 'TASKS.md', 'HANDOFF.md'];

/** True if `sha` looks like a real (abbreviated or full) git commit hash: lowercase hex,
 * 7-40 chars. `last_commit_sha` comes from loop.json — machine-only state, but state a
 * SIGKILL, manual edit, or a bug elsewhere could leave in an attacker-influenced shape
 * (e.g. `--upload-pack=/bin/sh`, an option-injection attempt). Validating BEFORE it is
 * ever interpolated into a git argv means an option-shaped value never reaches git at
 * all, rather than relying on git itself to reject it as an unrecognized flag. */
export function isValidSha(sha) {
  return typeof sha === 'string' && /^[0-9a-f]{7,40}$/.test(sha);
}

/** True if any of `paths` (git-relative, forward or back slashes) names a journal file
 * (matched by suffix, so `.claude/STATE.md` and bare `STATE.md` both hit) or lives
 * under a `ledger/` directory (`.claude/ledger/events.jsonl`, `ledger/archive/…`). */
export function changedPathsTouchJournal(paths) {
  if (!paths || !paths.length) return false;
  return paths.some((p) => {
    const norm = String(p).replace(/\\/g, '/');
    if (JOURNAL_FILES.some((j) => norm === j || norm.endsWith(`/${j}`))) return true;
    return norm.startsWith('ledger/') || norm.includes('/ledger/');
  });
}

/** A shift is live when loop.json names one that has not ended (same predicate as
 * workflow-state.shiftLive / loop-state's openLive). Outside a live shift the
 * journal check is inert — human commits are not the harness's business. */
export function shiftLive(state) {
  return !!state && typeof state === 'object' && !!state.shift_id && state.shift_ended !== true;
}

/** Last commit watermark recorded in the ledger, or null: the newest of
 * `slice_committed.sha`, `shift_started.head` (the G4 shift-start bootstrap) and a
 * rotation genesis (`ledger_rotated.carried.last_commit_sha`). */
export function lastLedgerCommitSha(events) {
  let sha = null;
  for (const ev of events) {
    const d = ev.data || {};
    if (ev.event === 'slice_committed' && d.sha) sha = d.sha;
    else if (ev.event === 'shift_started' && d.head) sha = d.head;
    else if (ev.event === 'ledger_rotated' && d.carried && d.carried.last_commit_sha) sha = d.carried.last_commit_sha;
  }
  return sha;
}

// ---------------------------------------------------------------------------
// Paths / git plumbing
// ---------------------------------------------------------------------------

function here() {
  return path.dirname(fileURLToPath(import.meta.url));
}

function claudeDir() {
  return path.dirname(here());
}

function loopJsonPath() {
  return process.env.LOOPWRIGHT_LOOP_JSON || path.join(claudeDir(), 'loop.json');
}

function ledgerPath() {
  return process.env.LOOPWRIGHT_LEDGER || path.join(claudeDir(), 'ledger', 'events.jsonl');
}

export function projectDir() {
  return process.env.LOOPWRIGHT_PROJECT_DIR || process.env.CLAUDE_PROJECT_DIR || process.cwd();
}

function gitIn(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
}

/** G20: resolve HEAD's sha by reading .git/ directly — no subprocess on the per-turn
 * path. Handles a `.git` file (worktrees/submodules: `gitdir: <path>`), a symbolic
 * HEAD via loose refs or packed-refs, and a detached HEAD. Returns null when it
 * cannot be sure (the caller then falls back to one `git rev-parse HEAD`). */
export function readHeadSha(cwd) {
  try {
    let gitDir = path.join(cwd, '.git');
    let st = statSync(gitDir);
    if (st.isFile()) {
      const m = /^gitdir:\s*(.+)$/m.exec(readFileSync(gitDir, 'utf8'));
      if (!m) return null;
      gitDir = path.resolve(cwd, m[1].trim());
      st = statSync(gitDir);
    }
    if (!st.isDirectory()) return null;
    const head = readFileSync(path.join(gitDir, 'HEAD'), 'utf8').trim();
    if (isValidSha(head)) return head;
    const ref = /^ref:\s*(\S+)$/.exec(head);
    if (!ref) return null;
    const refName = ref[1];
    // Loose ref first (it beats packed-refs when both exist). A worktree's gitDir has
    // `commondir` pointing at the shared refs.
    let common = gitDir;
    try {
      const cd = readFileSync(path.join(gitDir, 'commondir'), 'utf8').trim();
      if (cd) common = path.resolve(gitDir, cd);
    } catch {
      /* not a linked worktree */
    }
    for (const base of [gitDir, common]) {
      try {
        const v = readFileSync(path.join(base, refName), 'utf8').trim();
        if (isValidSha(v)) return v;
      } catch {
        /* try next */
      }
    }
    try {
      for (const line of readFileSync(path.join(common, 'packed-refs'), 'utf8').split('\n')) {
        if (!line || line[0] === '#' || line[0] === '^') continue;
        const sp = line.indexOf(' ');
        if (sp > 0 && line.slice(sp + 1).trim() === refName && isValidSha(line.slice(0, sp))) return line.slice(0, sp);
      }
    } catch {
      /* no packed-refs */
    }
    return null; // unborn branch or something exotic — let git decide
  } catch {
    return null;
  }
}

function readStdinSync() {
  try {
    return readFileSync(0, 'utf8');
  } catch {
    return '';
  }
}

function block(reason) {
  process.stdout.write(JSON.stringify({ decision: 'block', reason }) + '\n');
  process.exit(0);
}

// ---------------------------------------------------------------------------
// The check — pure over (state, git, ledger); the caller persists `state`.
// ---------------------------------------------------------------------------

/**
 * checkJournal({ state, ledger, sid, cwd }) → { state, advisory, changed }
 *   state    — loop.json state (from readState); returned possibly updated
 *   ledger   — ledger path (slice_committed appends + watermark bootstrap)
 *   sid      — session id for ledger attribution
 *   cwd      — git working directory (default projectDir())
 * `advisory` is the block reason (string) or null. `changed` says whether the
 * returned state differs from the input and needs a writeState. Never throws:
 * not-a-repo / git missing / any error ⇒ {state, advisory:null, changed:false}
 * with a greppable stderr line. HEAD is read from .git/ without a spawn (readHeadSha);
 * git runs (diff --name-only, rev-parse ^{tree}) only when HEAD moved.
 */
export function checkJournal({ state, ledger, sid = 'cli', cwd = projectDir() }) {
  const noop = { state, advisory: null, changed: false };
  let currentHead;
  try {
    // G20: zero spawns on the ordinary turn — .git/ is read directly; git itself only
    // when that is inconclusive (unborn branch, exotic layout).
    currentHead = readHeadSha(cwd) || gitIn(cwd, ['rev-parse', 'HEAD']);
  } catch (e) {
    process.stderr.write(`journal-integrity: not a git repo (or git unavailable), no-op: ${e.message}\n`);
    return noop;
  }
  try {
    const envelope = { run: state.run_id, shift: state.shift_id, session: sid, actor: 'hook:journal-integrity', branch: state.branch ?? null };
    if (state.last_commit_sha === currentHead) return noop; // no new commit since last check

    let st = state;
    if (!st.last_commit_sha || !isValidSha(st.last_commit_sha)) {
      if (st.last_commit_sha && !isValidSha(st.last_commit_sha)) {
        process.stderr.write(`journal-integrity: last_commit_sha "${st.last_commit_sha}" is not a valid sha, consulting ledger instead of diffing\n`);
      }
      const ledgerSha = lastLedgerCommitSha(readLedger(ledger));
      if (isValidSha(ledgerSha) && ledgerSha !== currentHead) {
        process.stderr.write(`journal-integrity: watermark restored from ledger (${ledgerSha}) — checking the range to HEAD\n`);
        st = { ...st, last_commit_sha: ledgerSha };
      } else {
        // Genuinely first sight of this repo (no evented commits) — bootstrap to HEAD.
        return { state: { ...st, last_commit_sha: currentHead, journal_dirty: false }, advisory: null, changed: true };
      }
    }

    let changed;
    try {
      const diffOut = gitIn(cwd, ['diff', '--name-only', `${st.last_commit_sha}..${currentHead}`]);
      changed = diffOut ? diffOut.split('\n').filter(Boolean) : [];
    } catch (e) {
      // last_commit_sha unknown to this repo (e.g. history rewritten) — bootstrap.
      process.stderr.write(`journal-integrity: could not diff ${st.last_commit_sha}..${currentHead}, bootstrapping: ${e.message}\n`);
      return { state: { ...st, last_commit_sha: currentHead, journal_dirty: false }, advisory: null, changed: true };
    }

    // SP7/F6 (carried verbatim) — stale-partial-commit guard: if the loop recorded a
    // `verified_tree_sha` at its last verify pass (`--set-verified-tree`), compare it
    // to what actually got committed. ONE-SHOT (F6.1): once checked against a commit
    // (match OR mismatch), clear it — otherwise every later legitimate commit would be
    // diffed against a stale snapshot and wrongly flagged (the cry-wolf bug).
    let treeAdvisory = null;
    let consumeVerifiedTree = false;
    if (st.verified_tree_sha) {
      try {
        const currentTree = gitIn(cwd, ['rev-parse', `${currentHead}^{tree}`]);
        if (currentTree !== st.verified_tree_sha) {
          treeAdvisory = `committed tree ${currentTree} differs from last-verified tree ` +
            `${st.verified_tree_sha} (possible stale/partial commit).`;
        }
        consumeVerifiedTree = true;
      } catch (e) {
        process.stderr.write(`journal-integrity: could not resolve tree for ${currentHead}, skipping tree check: ${e.message}\n`);
      }
    }
    const baseState = consumeVerifiedTree ? { ...st, verified_tree_sha: null } : st;
    const journalTouched = changedPathsTouchJournal(changed);

    // §2.2: append slice_committed{sha, journal_touched} ONCE per new HEAD, BEFORE the
    // watermark write. The nag path leaves the watermark behind and re-detects this
    // same HEAD on every Stop, so dedupe against the ledger (fail-soft).
    try {
      const already = readLedger(ledger).some(
        (e) => e.event === 'slice_committed' && e.data && e.data.sha === currentHead,
      );
      if (!already) {
        appendEvent(ledger, envelope, 'slice_committed', { sha: currentHead, journal_touched: journalTouched });
      }
    } catch (e) {
      process.stderr.write(`journal-integrity: ledger append failed (non-fatal): ${e.message}\n`);
    }

    if (journalTouched) {
      return {
        state: { ...baseState, last_commit_sha: currentHead, journal_dirty: false },
        advisory: treeAdvisory,
        changed: true,
      };
    }

    // Commit(s) landed touching no journal file — advise, keep the watermark where it
    // was so this keeps re-firing until the journal catches up.
    let reason = `Commit ${currentHead} landed but no journal file advanced (STATE.md/PROGRESS.md/TASKS.md/HANDOFF.md/ledger) — ` +
      `update the journal to match reality before continuing (Constitution: don't fake progress).`;
    if (treeAdvisory) reason += ` Also: ${treeAdvisory}`;
    return { state: { ...baseState, journal_dirty: true }, advisory: reason, changed: true };
  } catch (e) {
    process.stderr.write(`journal-integrity: internal error, no-op: ${e.stack || e.message}\n`);
    return noop;
  }
}

// ---------------------------------------------------------------------------
// Standalone hook main (Stop or PostToolUse payloads both work)
// ---------------------------------------------------------------------------

function main() {
  if (process.env.LOOPWRIGHT_HOOKS === '0') {
    process.stderr.write('journal-integrity: disabled (LOOPWRIGHT_HOOKS=0) — no-op\n');
    process.exit(0);
    return;
  }

  // Payload is best-effort: the decision is driven by git + loop.json; we only lift
  // session_id (ledger attribution) and stop_hook_active (one-shot) when present.
  let sid = process.env.LOOPWRIGHT_SESSION_ID || 'cli';
  let stopHookActive = false;
  try {
    const raw = readStdinSync();
    if (raw && raw.trim()) {
      const payload = JSON.parse(raw);
      if (payload && typeof payload.session_id === 'string' && payload.session_id) sid = payload.session_id;
      stopHookActive = !!(payload && payload.stop_hook_active === true);
    }
  } catch {
    /* payload not required */
  }

  try {
    const ljPath = loopJsonPath();
    const ledger = ledgerPath();
    // readState with the ledger: a deleted loop.json rehydrates last_commit_sha (and
    // verified_tree_sha) from replay — un-journaled commits stay caught (§2.3.5/6).
    const state = readState(ljPath, ledger);
    if (!shiftLive(state)) {
      process.stderr.write('journal-integrity: no live shift — inert (human commits are not checked)\n');
      process.exit(0);
      return;
    }
    const res = checkJournal({ state, ledger, sid });
    if (res.changed) writeState(ljPath, res.state);
    if (res.advisory && !stopHookActive) {
      block(res.advisory);
      return;
    }
    process.exit(0);
  } catch (e) {
    process.stderr.write(`journal-integrity: internal error, no-op: ${e.stack || e.message}\n`);
    process.exit(0);
  }
}

const isMain = (() => {
  try {
    if (!process.argv[1]) return false;
    const invoked = path.resolve(process.argv[1]);
    const self = fileURLToPath(import.meta.url);
    // See budget-stop.mjs's isMain comment: case-insensitive on Windows to avoid a
    // silent no-op from drive-letter/segment casing mismatches.
    return process.platform === 'win32' ? invoked.toLowerCase() === self.toLowerCase() : invoked === self;
  } catch {
    return false;
  }
})();

if (isMain) main();
