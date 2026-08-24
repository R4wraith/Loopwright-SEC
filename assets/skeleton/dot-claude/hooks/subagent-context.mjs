#!/usr/bin/env node
// v3 subagent-context.mjs — PreToolUse(Task) hook (spec §8/WP4, R16): every
// subagent dispatch gets the active-task identity PREPENDED to its prompt via
// hookSpecificOutput.updatedInput — never replacing it — plus the curated context
// manifest for that agent type as a READ LIST (paths + reasons; the subagent
// holds Read and fetches files itself — R16 rejected content-inlining).
//
// Preamble shape:
//   <!-- loopwright-injected -->
//   Active task: T14 (verifying) — next: <next-step cell>
//   Shift s-007 · operator ofek                      (when loop.json resolves)
//   **Now:** … / **Next:** …                          (from STATE.md, when present)
//   Read these before starting:
//   - <path> — <reason>                               (manifests/<subagent_type>.jsonl)
//
// Determinism rules (pinned): no active task (no session pointer AND no single
// active board row) ⇒ exit 0 passthrough with a stderr note — the hook never
// guesses scope. Missing manifest ⇒ task-pointer-only preamble. Rows without a
// `file` key are seeds — skipped. G15: `file` may be a glob (expanded against the
// project root); rows whose path no longer exists are DROPPED with one stderr line
// (fail-open, never a block); the read list is capped at 12 rows. Caps: ≤100
// manifest rows parsed, ≤12 listed, preamble ≤8 KB (overflow drops from the end).
//
// Ledger: appends `dispatch{agent, task, n}` (§2.2; n = 4-hex nonce so two same-second
// dispatches stay distinct lines under readLedger's union-merge dedupe) — the audit
// line that pairs a Task dispatch with the task it served. Best-effort: a ledger problem never
// blocks a dispatch.
//
// G7 — the two DETERMINISTIC refusals (exit 2, dispatch does not happen):
//   1. dispatch ceiling: while a shift is live, this shift's `dispatch` events are
//      counted against loop-config.json budget.max_dispatches_per_shift; at the
//      ceiling the hook prints the wind-down and exits 2. Raise for one shift with
//      `loop-state.mjs --extend-budget budget.max_dispatches_per_shift=N`.
//   2. opt-in agents: performance-engineer / threat-modeler are refused unless named
//      in loop-config.json verify.extra_agents.
//
// Fail mode otherwise: fail-open. Any parse failure or throw ⇒ exit 0 with EMPTY
// stdout, which leaves the original tool input untouched. Greppable stderr prefix:
// `subagent-context:`. Fires per dispatch only — latency is off the per-turn path.

import { readFileSync, existsSync, statSync, globSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import path from 'node:path';

import { appendEvent, readLedger } from './ledger.mjs';
import { parseBoard, activeRow } from './tasks.mjs';
import { loadConfig, effectiveBudget } from './loop-state.mjs';

export const MAX_MANIFEST_ROWS = 100;
export const MAX_READ_LIST_ROWS = 12;
export const MAX_PREAMBLE_BYTES = 8192;
export const INJECT_MARKER = '<!-- loopwright-injected -->';
/** Agents that ship in agents/ but are dispatched only when loop-config.json
 * verify.extra_agents names them (G7: the Opus fan-out is opt-in). */
export const OPT_IN_AGENTS = Object.freeze(['performance-engineer', 'threat-modeler']);

const GLOB_CHARS = /[*?[\]{}]/;

/** G15: turn manifest rows into an existing-files read list. Globs expand against
 * `projectDir` (sorted, files only); a literal path that no longer exists is dropped
 * (returned in `dropped` so the caller can log it ONCE); duplicates collapse; the
 * result is capped at `cap` rows (`capped` = how many fell off the end). */
export function resolveEntries(entries, projectDir, cap = MAX_READ_LIST_ROWS) {
  const out = { entries: [], dropped: [], capped: 0 };
  const seen = new Set();
  const push = (file, reason) => {
    const key = file.replace(/\\/g, '/');
    if (seen.has(key)) return;
    seen.add(key);
    if (out.entries.length >= cap) {
      out.capped++;
      return;
    }
    out.entries.push({ file: key, reason });
  };
  for (const e of entries) {
    if (GLOB_CHARS.test(e.file)) {
      let matches = [];
      try {
        matches = globSync(e.file, { cwd: projectDir }).filter((m) => {
          try {
            return statSync(path.join(projectDir, m)).isFile();
          } catch {
            return false;
          }
        });
      } catch {
        matches = [];
      }
      if (matches.length === 0) {
        out.dropped.push(e.file);
        continue;
      }
      for (const m of matches.map((m) => m.replace(/\\/g, '/')).sort()) push(m, e.reason);
    } else if (existsSync(path.join(projectDir, e.file))) {
      push(e.file, e.reason);
    } else {
      out.dropped.push(e.file);
    }
  }
  return out;
}

/** G7: how many `dispatch` events this shift has already spent. */
export function countShiftDispatches(events, shiftId) {
  if (!shiftId) return 0;
  let n = 0;
  for (const e of Array.isArray(events) ? events : []) if (e && e.event === 'dispatch' && e.shift === shiftId) n++;
  return n;
}

// ---------------------------------------------------------------------------
// Pure helpers (exported for tests)
// ---------------------------------------------------------------------------

/** Parse a manifests/<agent>.jsonl file: one JSON object per line. Rows with a
 * non-empty string `file` become entries {file, reason}; rows without one are
 * seeds (skipped); unparseable lines are counted, never fatal. */
export function parseManifest(raw, cap = MAX_MANIFEST_ROWS) {
  const out = { entries: [], seeds: 0, bad: 0, capped: 0 };
  if (typeof raw !== 'string') return out;
  for (const rawLine of raw.split('\n')) {
    const line = rawLine.trim();
    if (line === '') continue;
    let parsed;
    try {
      parsed = JSON.parse(line);
    } catch {
      out.bad++;
      continue;
    }
    if (!parsed || typeof parsed !== 'object' || typeof parsed.file !== 'string' || parsed.file.trim() === '') {
      out.seeds++;
      continue;
    }
    if (out.entries.length >= cap) {
      out.capped++;
      continue;
    }
    out.entries.push({
      file: parsed.file.trim(),
      reason: typeof parsed.reason === 'string' ? parsed.reason.trim() : '',
    });
  }
  return out;
}

function oneLine(s) {
  return String(s ?? '').replace(/\s+/g, ' ').trim();
}

/** Build the preamble. Returns {text, droppedEntries} — droppedEntries > 0 when
 * the 8 KB cap forced manifest rows off the end. */
export function buildPreamble({ row, state = null, nowLine = null, nextLine = null, entries = [] }) {
  const head = [INJECT_MARKER, `Active task: ${row.id} (${String(row.status).toLowerCase()}) — next: ${oneLine(row.next_step) || '(next-step cell empty)'}`];
  if (state && state.shift_id) head.push(`Shift ${state.shift_id} · operator ${state.operator || 'unknown'}`);
  if (nowLine) head.push(oneLine(nowLine));
  if (nextLine) head.push(oneLine(nextLine));

  const assemble = (list) => {
    const lines = [...head];
    if (list.length > 0) {
      lines.push('Read these before starting:');
      for (const e of list) lines.push(`- ${e.file}${e.reason ? ` — ${e.reason}` : ''}`);
    }
    return lines.join('\n');
  };

  let list = [...entries];
  let text = assemble(list);
  let dropped = 0;
  while (Buffer.byteLength(text, 'utf8') > MAX_PREAMBLE_BYTES && list.length > 0) {
    list = list.slice(0, -1);
    dropped++;
    text = assemble(list);
  }
  if (Buffer.byteLength(text, 'utf8') > MAX_PREAMBLE_BYTES) {
    // Pathological head lines (giant cells) — hard-truncate as the last resort.
    text = text.slice(0, MAX_PREAMBLE_BYTES - 2) + ' …';
  }
  return { text, droppedEntries: dropped };
}

// ---------------------------------------------------------------------------
// Paths — env-overridable (the test seam, v2 convention).
// ---------------------------------------------------------------------------

function here() {
  return path.dirname(fileURLToPath(import.meta.url));
}

function claudeDir() {
  return path.dirname(here());
}

function tasksMdPath() {
  return process.env.LOOPWRIGHT_TASKS_MD || path.join(claudeDir(), 'TASKS.md');
}

function stateMdPath() {
  return process.env.LOOPWRIGHT_STATE_MD || path.join(claudeDir(), 'STATE.md');
}

function loopJsonPath() {
  return process.env.LOOPWRIGHT_LOOP_JSON || path.join(claudeDir(), 'loop.json');
}

function ledgerPath() {
  return process.env.LOOPWRIGHT_LEDGER || path.join(claudeDir(), 'ledger', 'events.jsonl');
}

function runtimeDir() {
  return process.env.LOOPWRIGHT_RUNTIME_DIR || path.join(claudeDir(), '.runtime');
}

function manifestsDir() {
  return process.env.LOOPWRIGHT_MANIFESTS_DIR || path.join(claudeDir(), 'manifests');
}

function configPath() {
  return process.env.LOOPWRIGHT_LOOP_CONFIG || path.join(here(), 'loop-config.json');
}

function projectDir() {
  return process.env.LOOPWRIGHT_PROJECT_DIR || process.env.CLAUDE_PROJECT_DIR || path.dirname(claudeDir());
}

/** exit 2 = the dispatch is refused; stderr is what Claude sees. */
function refuse(msg) {
  process.stderr.write(`subagent-context: ${msg}\n`);
  process.exit(2);
}

function readFileSoft(p) {
  try {
    return readFileSync(p, 'utf8');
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

// subagent_type and session_id come from the payload — validate before joining
// into any filesystem path (no traversal via a hostile agent name).
const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/;

function passthrough() {
  process.exit(0);
}

function main() {
  if (process.env.LOOPWRIGHT_HOOKS === '0') {
    process.stderr.write('subagent-context: disabled via LOOPWRIGHT_HOOKS=0\n');
    passthrough();
    return;
  }

  let payload = {};
  try {
    const raw = readStdinSync();
    payload = raw && raw.trim() ? JSON.parse(raw) : {};
    if (!payload || typeof payload !== 'object') payload = {};
  } catch (e) {
    process.stderr.write(`subagent-context: could not parse hook input, passthrough: ${e.message}\n`);
    passthrough();
    return;
  }

  try {
    // Non-Task or missing subagent_type ⇒ passthrough (pinned).
    if (payload.tool_name !== 'Task') {
      passthrough();
      return;
    }
    const toolInput = payload.tool_input && typeof payload.tool_input === 'object' ? payload.tool_input : null;
    const subagentType = toolInput && typeof toolInput.subagent_type === 'string' ? toolInput.subagent_type.trim() : '';
    if (!toolInput || !subagentType) {
      passthrough();
      return;
    }

    // G7 (1/2): opt-in agents are refused unless loop-config.json names them.
    const config = loadConfig(configPath());
    let state = null;
    const loopRaw = readFileSoft(loopJsonPath());
    if (loopRaw !== null) {
      try {
        const p = JSON.parse(loopRaw);
        if (p && typeof p === 'object') state = p;
      } catch {
        /* best-effort */
      }
    }
    const eff = effectiveBudget(config, state);
    if (OPT_IN_AGENTS.includes(subagentType) && !eff.verify.extra_agents.includes(subagentType)) {
      refuse(
        `${subagentType} is an OPT-IN verify agent — dispatch refused. Enable it by adding "${subagentType}" to hooks/loop-config.json verify.extra_agents (default T3 spine: reviewer ∥ test-engineer + appsec-reviewer).`,
      );
      return;
    }

    // G7 (2/2): the per-shift dispatch ceiling — counted from the ledger, so it
    // survives /clear, compaction, and crash. Only meaningful while a shift is live.
    const shiftLive = !!(state && state.shift_id && !state.shift_ended);
    const shiftId = shiftLive ? state.shift_id : null;
    if (shiftLive) {
      const used = countShiftDispatches(readLedger(ledgerPath()), shiftId);
      const ceiling = eff.budget.max_dispatches_per_shift;
      if (ceiling > 0 && used >= ceiling) {
        refuse(
          `dispatch ceiling reached: ${used}/${ceiling} dispatches this shift (${shiftId}) — dispatch refused. ` +
            'Wind down: land or park the slice without subagents, then /handoff. A human may raise it for this shift: ' +
            'node .claude/hooks/loop-state.mjs --extend-budget budget.max_dispatches_per_shift=<N>',
        );
        return;
      }
    }

    // Resolve the active task: session pointer first, board fallback — never guess.
    const board = (() => {
      const raw = readFileSoft(tasksMdPath());
      return raw === null ? null : parseBoard(raw);
    })();
    const rows = board && !board.error ? board.rows : [];
    const archiveRows = board && !board.error ? board.archiveRows : [];

    let row = null;
    const sid = typeof payload.session_id === 'string' && SAFE_NAME.test(payload.session_id)
      ? payload.session_id
      : (process.env.LOOPWRIGHT_SESSION_ID && SAFE_NAME.test(process.env.LOOPWRIGHT_SESSION_ID) ? process.env.LOOPWRIGHT_SESSION_ID : null);
    if (sid) {
      const ptrRaw = readFileSoft(path.join(runtimeDir(), 'sessions', `${sid}.json`));
      if (ptrRaw !== null) {
        try {
          const ptr = JSON.parse(ptrRaw);
          const id = ptr && typeof ptr === 'object' ? ptr.active_task : null;
          if (id) row = rows.find((r) => r.id === id) || archiveRows.find((r) => r.id === id) || null;
        } catch {
          /* corrupt pointer — board fallback below */
        }
      }
    }
    if (!row) row = activeRow(rows);
    if (!row) {
      process.stderr.write(
        'subagent-context: no active task — dispatch passthrough (claim one first: node .claude/hooks/loop-state.mjs --task T# --to in_progress)\n',
      );
      // Still a dispatch the shift pays for: count it (task: null) so an unclaimed
      // fan-out cannot slip under the ceiling. Best-effort.
      if (shiftLive) {
        try {
          appendEvent(
            ledgerPath(),
            { run: state.run_id ?? null, shift: shiftId, session: sid || 'unknown', actor: 'hook:subagent-context', branch: state.branch ?? null },
            'dispatch',
            { agent: subagentType, task: null, n: randomBytes(2).toString('hex') },
          );
        } catch (e) {
          process.stderr.write(`subagent-context: dispatch event not appended: ${e.message}\n`);
        }
      }
      passthrough();
      return;
    }

    // Best-effort context: STATE.md (Now/Next lines).
    let nowLine = null;
    let nextLine = null;
    const stateMd = readFileSoft(stateMdPath());
    if (stateMd !== null) {
      for (const line of stateMd.split('\n')) {
        if (nowLine === null && line.trim().startsWith('**Now:**')) nowLine = line.trim();
        else if (nextLine === null && line.trim().startsWith('**Next:**')) nextLine = line.trim();
        if (nowLine !== null && nextLine !== null) break;
      }
    }

    // Curated manifest — path list, never inlined content (R16).
    let entries = [];
    if (SAFE_NAME.test(subagentType)) {
      const manifestRaw = readFileSoft(path.join(manifestsDir(), `${subagentType}.jsonl`));
      if (manifestRaw !== null) {
        const parsed = parseManifest(manifestRaw);
        if (parsed.bad > 0) process.stderr.write(`subagent-context: manifest ${subagentType}.jsonl: skipped ${parsed.bad} unparseable line(s)\n`);
        if (parsed.capped > 0) process.stderr.write(`subagent-context: manifest ${subagentType}.jsonl: capped at ${MAX_MANIFEST_ROWS} rows (${parsed.capped} dropped)\n`);
        // G15: globs expand, stale paths drop (logged once, never a block), list ≤12.
        const resolved = resolveEntries(parsed.entries, projectDir());
        entries = resolved.entries;
        if (resolved.dropped.length > 0) {
          process.stderr.write(
            `subagent-context: manifest ${subagentType}.jsonl: dropped ${resolved.dropped.length} row(s) whose path no longer exists (fix the manifest): ${resolved.dropped.join(', ')}\n`,
          );
        }
        if (resolved.capped > 0) process.stderr.write(`subagent-context: manifest ${subagentType}.jsonl: read list capped at ${MAX_READ_LIST_ROWS} rows (${resolved.capped} dropped)\n`);
      }
    } else {
      process.stderr.write(`subagent-context: unsafe subagent_type name — manifest lookup skipped\n`);
    }

    const { text: preamble, droppedEntries } = buildPreamble({ row, state, nowLine, nextLine, entries });
    if (droppedEntries > 0) {
      process.stderr.write(`subagent-context: preamble over ${MAX_PREAMBLE_BYTES} bytes — dropped ${droppedEntries} manifest row(s) from the end\n`);
    }

    // Audit event BEFORE the output write (§2.2 ordering) — but best-effort:
    // a ledger problem must never block a dispatch (fail-open).
    try {
      appendEvent(
        ledgerPath(),
        {
          run: state ? state.run_id ?? null : null,
          shift: state ? state.shift_id ?? null : null,
          session: sid || 'unknown',
          actor: 'hook:subagent-context',
          branch: state ? state.branch ?? null : null,
        },
        'dispatch',
        { agent: subagentType, task: row.id, n: randomBytes(2).toString('hex') },
      );
    } catch (e) {
      process.stderr.write(`subagent-context: dispatch event not appended: ${e.message}\n`);
    }

    // PREPEND, never replace (pinned): the original prompt survives verbatim,
    // and every other tool_input field passes through untouched.
    const originalPrompt = typeof toolInput.prompt === 'string' ? toolInput.prompt : '';
    process.stdout.write(
      JSON.stringify({
        hookSpecificOutput: {
          hookEventName: 'PreToolUse',
          permissionDecision: 'allow',
          updatedInput: { ...toolInput, prompt: `${preamble}\n\n${originalPrompt}` },
        },
      }) + '\n',
    );
    process.exit(0);
  } catch (e) {
    process.stderr.write(`subagent-context: internal error, passthrough: ${e.stack || e.message}\n`);
    passthrough();
  }
}

const isMain = (() => {
  try {
    if (!process.argv[1]) return false;
    const invoked = path.resolve(process.argv[1]);
    const self = fileURLToPath(import.meta.url);
    // Case-insensitive compare on Windows: drive-letter/segment casing between
    // argv[1] and Node's resolution of import.meta.url is not guaranteed to
    // match on a case-insensitive filesystem; strict === would silently no-op.
    return process.platform === 'win32' ? invoked.toLowerCase() === self.toLowerCase() : invoked === self;
  } catch {
    return false;
  }
})();

if (isMain) main();
