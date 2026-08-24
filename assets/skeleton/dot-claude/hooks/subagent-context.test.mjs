// v3 subagent-context.test.mjs — pins for the PreToolUse(Task) dispatch hook
// (spec §8/WP4): prompt PREPENDED never replaced, tool_input otherwise untouched,
// permissionDecision allow, manifest paths listed not inlined, seed rows skipped,
// missing manifest → task-only preamble, no-active-task → passthrough, dispatch
// ledger event appended, malformed stdin / non-Task → passthrough, size caps.
// G15: globs expand, stale paths drop (fail-open), read list ≤12. G7: dispatch
// ceiling and opt-in agents are DETERMINISTIC exit-2 refusals.
// The hook is driven as a real child process via LOOPWRIGHT_* env overrides.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, mkdirSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  parseManifest,
  buildPreamble,
  resolveEntries,
  countShiftDispatches,
  MAX_MANIFEST_ROWS,
  MAX_READ_LIST_ROWS,
  MAX_PREAMBLE_BYTES,
  INJECT_MARKER,
  OPT_IN_AGENTS,
} from './subagent-context.mjs';

const HOOKS_DIR = path.dirname(fileURLToPath(import.meta.url));
const HOOK = path.join(HOOKS_DIR, 'subagent-context.mjs');

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const STATE_MD = '# STATE\n\n**Now:** M2 — parser hardening\n**Next:** M3 — CLI surface\n\n## Milestones\n- [ ] M1\n';

function boardMd(rows) {
  return [
    '# Tasks',
    '',
    '| ID | milestone | title | status | next step | owner | updated |',
    '|----|-----------|-------|--------|-----------|-------|---------|',
    ...rows.map((r) => `| ${r.id} | ${r.milestone || 'M1'} | ${r.title || 'thing'} | ${r.status} | ${r.next_step || 'do it'} | — | 2026-07-04 |`),
    '',
  ].join('\n');
}

const LOOP_JSON = {
  schema: 3,
  run_id: 'r-20260704T0800Z',
  shift_id: 's-007',
  operator: 'ofek',
  iteration: 12,
  run_totals: { shifts: 7, iterations: 202, active_seconds: 90000 },
  milestone_gate: 'clear',
};

/** Create empty files under the sandbox project root (manifest rows must resolve). */
function touch(dir, ...rels) {
  for (const rel of rels) {
    mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    writeFileSync(path.join(dir, rel), '', 'utf8');
  }
}

function sandbox({ tasksMd, stateMd = STATE_MD, loop = LOOP_JSON, sessions = {}, manifests = {}, files = [], config = null } = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'wp4-subagent-context-'));
  const p = {
    tasksMd: path.join(dir, 'TASKS.md'),
    stateMd: path.join(dir, 'STATE.md'),
    loopJson: path.join(dir, 'loop.json'),
    ledger: path.join(dir, 'ledger', 'events.jsonl'),
    runtimeDir: path.join(dir, '.runtime'),
    manifestsDir: path.join(dir, 'manifests'),
  };
  if (tasksMd !== undefined && tasksMd !== null) writeFileSync(p.tasksMd, tasksMd, 'utf8');
  if (stateMd !== undefined && stateMd !== null) writeFileSync(p.stateMd, stateMd, 'utf8');
  if (loop !== undefined && loop !== null) writeFileSync(p.loopJson, JSON.stringify(loop, null, 2), 'utf8');
  for (const [sid, ptr] of Object.entries(sessions)) {
    mkdirSync(path.join(p.runtimeDir, 'sessions'), { recursive: true });
    writeFileSync(path.join(p.runtimeDir, 'sessions', `${sid}.json`), JSON.stringify(ptr), 'utf8');
  }
  for (const [name, content] of Object.entries(manifests)) {
    mkdirSync(p.manifestsDir, { recursive: true });
    writeFileSync(path.join(p.manifestsDir, `${name}.jsonl`), content, 'utf8');
  }
  touch(dir, ...files);
  p.config = path.join(dir, 'loop-config.json');
  if (config) writeFileSync(p.config, JSON.stringify(config), 'utf8');
  const env = {
    LOOPWRIGHT_PROJECT_DIR: dir,
    LOOPWRIGHT_LOOP_CONFIG: p.config,
    LOOPWRIGHT_TASKS_MD: p.tasksMd,
    LOOPWRIGHT_STATE_MD: p.stateMd,
    LOOPWRIGHT_LOOP_JSON: p.loopJson,
    LOOPWRIGHT_LEDGER: p.ledger,
    LOOPWRIGHT_RUNTIME_DIR: p.runtimeDir,
    LOOPWRIGHT_MANIFESTS_DIR: p.manifestsDir,
  };
  return { dir, p, env };
}

function runHook(env, stdin, dir, extraEnv = {}) {
  const childEnv = { ...process.env, ...env, ...extraEnv };
  if (!('LOOPWRIGHT_HOOKS' in extraEnv)) delete childEnv.LOOPWRIGHT_HOOKS;
  delete childEnv.LOOPWRIGHT_SESSION_ID;
  return spawnSync(process.execPath, [HOOK], { input: stdin, encoding: 'utf8', env: childEnv, cwd: dir || tmpdir() });
}

function taskPayload(overrides = {}, inputOverrides = {}) {
  return JSON.stringify({
    session_id: 'sid-1',
    tool_name: 'Task',
    tool_input: {
      subagent_type: 'reviewer',
      description: 'review the parser slice',
      prompt: 'ORIGINAL PROMPT BODY — review src/parser for the EOF fix.',
      ...inputOverrides,
    },
    ...overrides,
  });
}

function parseOut(stdout) {
  const parsed = JSON.parse(stdout);
  const h = parsed.hookSpecificOutput;
  assert.equal(h.hookEventName, 'PreToolUse');
  return h;
}

function ledgerEvents(p) {
  if (!existsSync(p.ledger)) return [];
  return readFileSync(p.ledger, 'utf8')
    .split('\n')
    .filter((l) => l.trim() !== '')
    .map((l) => JSON.parse(l));
}

const ACTIVE_BOARD = boardMd([{ id: 'T14', status: 'verifying', next_step: 're-run T2 verify after EOF fix' }]);

// ---------------------------------------------------------------------------
// The core contract: prepend, never replace; allow; untouched siblings
// ---------------------------------------------------------------------------

test('prepends the preamble — original prompt survives verbatim at the end', () => {
  const { dir, p, env } = sandbox({
    tasksMd: ACTIVE_BOARD,
    manifests: { reviewer: '{"file":"docs/spec.md","reason":"the contract under review"}\n' },
    files: ['docs/spec.md'],
  });
  try {
    const res = runHook(env, taskPayload(), dir);
    assert.equal(res.status, 0);
    const h = parseOut(res.stdout);
    assert.equal(h.permissionDecision, 'allow');
    const prompt = h.updatedInput.prompt;
    assert.ok(prompt.startsWith(INJECT_MARKER), 'preamble marker leads');
    assert.ok(prompt.endsWith('ORIGINAL PROMPT BODY — review src/parser for the EOF fix.'), 'original prompt verbatim at the end');
    assert.match(prompt, /Active task: T14 \(verifying\) — next: re-run T2 verify after EOF fix/);
    assert.match(prompt, /Shift s-007 · operator ofek/);
    assert.match(prompt, /\*\*Now:\*\* M2 — parser hardening/);
    assert.match(prompt, /\*\*Next:\*\* M3 — CLI surface/);
    assert.match(prompt, /Read these before starting:\n- docs\/spec\.md — the contract under review/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('tool_input fields other than prompt pass through untouched', () => {
  const { dir, env } = sandbox({ tasksMd: ACTIVE_BOARD });
  try {
    const h = parseOut(runHook(env, taskPayload(), dir).stdout);
    assert.equal(h.updatedInput.subagent_type, 'reviewer');
    assert.equal(h.updatedInput.description, 'review the parser slice');
    assert.deepEqual(Object.keys(h.updatedInput).sort(), ['description', 'prompt', 'subagent_type']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// Manifest semantics: path list not content, seeds skipped, missing tolerated
// ---------------------------------------------------------------------------

test('manifest paths are LISTED, file content is never inlined (R16)', () => {
  const { dir, p, env } = sandbox({
    tasksMd: ACTIVE_BOARD,
    manifests: { reviewer: '{"file":"docs/secret-spec.md","reason":"contract"}\n' },
  });
  // The referenced file exists and carries a sentinel that must NOT appear.
  mkdirSync(path.join(dir, 'docs'), { recursive: true });
  writeFileSync(path.join(dir, 'docs', 'secret-spec.md'), 'SENTINEL-CONTENT-NEVER-INLINED', 'utf8');
  try {
    const h = parseOut(runHook(env, taskPayload(), dir).stdout);
    assert.match(h.updatedInput.prompt, /- docs\/secret-spec\.md — contract/);
    assert.doesNotMatch(h.updatedInput.prompt, /SENTINEL-CONTENT-NEVER-INLINED/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('rows without a file key are seeds — skipped (the shipped manifests are seed-only)', () => {
  const { dir, env } = sandbox({
    tasksMd: ACTIVE_BOARD,
    manifests: {
      reviewer:
        '{"_seed":"add spec/reference files this agent should always see"}\n' +
        '{"file":"docs/real.md","reason":"real row"}\n',
    },
    files: ['docs/real.md'],
  });
  try {
    const prompt = parseOut(runHook(env, taskPayload(), dir).stdout).updatedInput.prompt;
    assert.match(prompt, /- docs\/real\.md — real row/);
    assert.doesNotMatch(prompt, /_seed/);
    assert.doesNotMatch(prompt, /always see/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('missing manifest → task-pointer-only preamble (no read list), still modified', () => {
  const { dir, env } = sandbox({ tasksMd: ACTIVE_BOARD });
  try {
    const res = runHook(env, taskPayload({}, { subagent_type: 'no-such-agent' }), dir);
    const prompt = parseOut(res.stdout).updatedInput.prompt;
    assert.match(prompt, /Active task: T14/);
    assert.doesNotMatch(prompt, /Read these before starting:/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('malformed manifest lines are skipped with a stderr note, valid rows still land', () => {
  const { dir, env } = sandbox({
    tasksMd: ACTIVE_BOARD,
    manifests: { reviewer: 'not json at all\n{"file":"docs/ok.md","reason":"fine"}\n' },
    files: ['docs/ok.md'],
  });
  try {
    const res = runHook(env, taskPayload(), dir);
    assert.match(parseOut(res.stdout).updatedInput.prompt, /- docs\/ok\.md — fine/);
    assert.match(res.stderr, /subagent-context: manifest reviewer\.jsonl: skipped 1 unparseable line/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// Active-task resolution: pointer first, board fallback, never guess
// ---------------------------------------------------------------------------

test('session pointer wins over the board single-active fallback', () => {
  const { dir, env } = sandbox({
    tasksMd: boardMd([
      { id: 'T9', status: 'in_progress', next_step: 'other work' },
      { id: 'T14', status: 'verifying', next_step: 'mine' },
    ]),
    sessions: { 'sid-1': { session_id: 'sid-1', active_task: 'T14', last_seen_at: 0 } },
  });
  try {
    const prompt = parseOut(runHook(env, taskPayload(), dir).stdout).updatedInput.prompt;
    assert.match(prompt, /Active task: T14 \(verifying\)/);
    assert.doesNotMatch(prompt, /Active task: T9/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('no pointer + exactly one active row → that row is the scope', () => {
  const { dir, env } = sandbox({ tasksMd: ACTIVE_BOARD });
  try {
    const prompt = parseOut(runHook(env, taskPayload(), dir).stdout).updatedInput.prompt;
    assert.match(prompt, /Active task: T14 \(verifying\)/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('no active task (two active rows, no pointer) → exit 0 passthrough + stderr note', () => {
  const { dir, env } = sandbox({
    tasksMd: boardMd([
      { id: 'T9', status: 'in_progress' },
      { id: 'T14', status: 'verifying' },
    ]),
  });
  try {
    const res = runHook(env, taskPayload(), dir);
    assert.equal(res.status, 0);
    assert.equal(res.stdout.trim(), '', 'passthrough = empty stdout, original input untouched');
    assert.match(res.stderr, /subagent-context: no active task/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('no TASKS.md at all → passthrough (deterministic minimalism)', () => {
  const { dir, env } = sandbox({});
  try {
    const res = runHook(env, taskPayload(), dir);
    assert.equal(res.status, 0);
    assert.equal(res.stdout.trim(), '');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// Ledger dispatch event (§2.2)
// ---------------------------------------------------------------------------

test('appends dispatch{agent, task} with the hook envelope', () => {
  const { dir, p, env } = sandbox({ tasksMd: ACTIVE_BOARD });
  try {
    const res = runHook(env, taskPayload(), dir);
    assert.equal(res.status, 0);
    const events = ledgerEvents(p);
    assert.equal(events.length, 1);
    const ev = events[0];
    assert.equal(ev.event, 'dispatch');
    assert.equal(ev.data.agent, 'reviewer');
    assert.equal(ev.data.task, 'T14');
    assert.match(ev.data.n, /^[0-9a-f]{4}$/, 'nonce keeps two same-second dispatches distinct lines (readLedger dedupes identical lines)');
    assert.equal(ev.actor, 'hook:subagent-context');
    assert.equal(ev.run, 'r-20260704T0800Z');
    assert.equal(ev.shift, 's-007');
    assert.equal(ev.session, 'sid-1');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('ledger append failure does NOT block the dispatch (fail-open audit)', () => {
  const { dir, p, env } = sandbox({ tasksMd: ACTIVE_BOARD });
  // Make the ledger path unwritable: a DIRECTORY where the file should be.
  mkdirSync(p.ledger, { recursive: true });
  try {
    const res = runHook(env, taskPayload(), dir);
    assert.equal(res.status, 0);
    assert.match(parseOut(res.stdout).updatedInput.prompt, /Active task: T14/);
    assert.match(res.stderr, /subagent-context: dispatch event not appended/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// Passthrough discipline
// ---------------------------------------------------------------------------

test('malformed stdin → exit 0, empty stdout (original input untouched)', () => {
  const { dir, env } = sandbox({ tasksMd: ACTIVE_BOARD });
  try {
    const res = runHook(env, '{{{ nope', dir);
    assert.equal(res.status, 0);
    assert.equal(res.stdout.trim(), '');
    assert.match(res.stderr, /^subagent-context:/m);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('non-Task payload → no-op; Task without subagent_type → no-op', () => {
  const { dir, p, env } = sandbox({ tasksMd: ACTIVE_BOARD });
  try {
    let res = runHook(env, JSON.stringify({ session_id: 'sid-1', tool_name: 'Bash', tool_input: { command: 'ls' } }), dir);
    assert.equal(res.status, 0);
    assert.equal(res.stdout.trim(), '');
    res = runHook(env, JSON.stringify({ session_id: 'sid-1', tool_name: 'Task', tool_input: { prompt: 'x' } }), dir);
    assert.equal(res.status, 0);
    assert.equal(res.stdout.trim(), '');
    assert.equal(ledgerEvents(p).length, 0, 'no dispatch event for passthroughs');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('LOOPWRIGHT_HOOKS=0 → passthrough with greppable stderr', () => {
  const { dir, env } = sandbox({ tasksMd: ACTIVE_BOARD });
  try {
    const res = runHook(env, taskPayload(), dir, { LOOPWRIGHT_HOOKS: '0' });
    assert.equal(res.status, 0);
    assert.equal(res.stdout.trim(), '');
    assert.match(res.stderr, /subagent-context: disabled via LOOPWRIGHT_HOOKS=0/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// Caps: ≤100 manifest rows, preamble ≤8 KB
// ---------------------------------------------------------------------------

test('manifest parse is capped at 100 rows and the READ LIST at 12 (G15) — both with a warning', () => {
  const rows = [];
  const files = [];
  for (let i = 0; i < 150; i++) {
    rows.push(JSON.stringify({ file: `docs/f${String(i).padStart(3, '0')}.md`, reason: `r${i}` }));
    files.push(`docs/f${String(i).padStart(3, '0')}.md`);
  }
  const { dir, env } = sandbox({ tasksMd: ACTIVE_BOARD, manifests: { reviewer: rows.join('\n') + '\n' }, files });
  try {
    const res = runHook(env, taskPayload(), dir);
    const prompt = parseOut(res.stdout).updatedInput.prompt;
    assert.match(prompt, /- docs\/f011\.md/);
    assert.doesNotMatch(prompt, /- docs\/f012\.md/);
    assert.equal((prompt.match(/^- docs\//gm) || []).length, MAX_READ_LIST_ROWS);
    assert.match(res.stderr, /capped at 100 rows \(50 dropped\)/);
    assert.match(res.stderr, /read list capped at 12 rows \(88 dropped\)/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('preamble is capped at 8 KB — overflow drops rows from the end, original prompt intact', () => {
  const big = 'x'.repeat(900);
  const rows = [];
  const files = [];
  for (let i = 0; i < 12; i++) {
    rows.push(JSON.stringify({ file: `docs/f${i}.md`, reason: big }));
    files.push(`docs/f${i}.md`);
  }
  const { dir, env } = sandbox({ tasksMd: ACTIVE_BOARD, manifests: { reviewer: rows.join('\n') + '\n' }, files });
  try {
    const res = runHook(env, taskPayload(), dir);
    const prompt = parseOut(res.stdout).updatedInput.prompt;
    const original = 'ORIGINAL PROMPT BODY — review src/parser for the EOF fix.';
    assert.ok(prompt.endsWith(original));
    const preamble = prompt.slice(0, prompt.length - original.length - 2); // strip '\n\n' + original
    assert.ok(Buffer.byteLength(preamble, 'utf8') <= MAX_PREAMBLE_BYTES, `preamble ${Buffer.byteLength(preamble, 'utf8')} bytes > cap`);
    assert.match(res.stderr, /dropped \d+ manifest row\(s\) from the end/);
    assert.match(prompt, /- docs\/f0\.md/, 'earliest rows are kept');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// Pure-helper pins
// ---------------------------------------------------------------------------

test('parseManifest: entries/seeds/bad/capped accounting', () => {
  const raw = ['{"_seed":"s"}', '{"file":"a.md","reason":"r"}', 'garbage', '{"file":"  "}', '{"file":"b.md"}'].join('\n');
  const out = parseManifest(raw);
  assert.deepEqual(out.entries, [
    { file: 'a.md', reason: 'r' },
    { file: 'b.md', reason: '' },
  ]);
  assert.equal(out.seeds, 2); // the seed row and the whitespace-file row
  assert.equal(out.bad, 1);
  assert.equal(out.capped, 0);
  assert.equal(MAX_MANIFEST_ROWS, 100);
});

test('buildPreamble: no shift line without loop.json state; empty next-step called out', () => {
  const { text } = buildPreamble({ row: { id: 'T2', status: 'queued', next_step: '' } });
  assert.match(text, /Active task: T2 \(queued\) — next: \(next-step cell empty\)/);
  assert.doesNotMatch(text, /Shift /);
  assert.doesNotMatch(text, /Read these before starting:/);
});

// ---------------------------------------------------------------------------
// G15 — globs, stale paths (fail-open), read-list cap
// ---------------------------------------------------------------------------

test('G15: glob rows expand against the project root (files only, sorted, deduped); stale literal rows are dropped with ONE stderr line', () => {
  const { dir, env } = sandbox({
    tasksMd: ACTIVE_BOARD,
    manifests: {
      reviewer:
        '{"file":"src/parser/*.ts","reason":"the parser module"}\n' +
        '{"file":"docs/moved-away.md","reason":"stale"}\n' +
        '{"file":"src/parser/b.ts","reason":"dup of the glob hit"}\n' +
        '{"file":"docs/gone/**","reason":"stale glob"}\n' +
        '{"file":"docs/spec.md","reason":"contract"}\n',
    },
    files: ['src/parser/b.ts', 'src/parser/a.ts', 'src/parser/sub/c.ts', 'docs/spec.md'],
  });
  try {
    const res = runHook(env, taskPayload(), dir);
    assert.equal(res.status, 0, 'a stale path never blocks a dispatch');
    const prompt = parseOut(res.stdout).updatedInput.prompt;
    const list = prompt.split('\n').filter((l) => l.startsWith('- '));
    assert.deepEqual(list, ['- src/parser/a.ts — the parser module', '- src/parser/b.ts — the parser module', '- docs/spec.md — contract']);
    const drops = res.stderr.split('\n').filter((l) => /dropped .* whose path no longer exists/.test(l));
    assert.equal(drops.length, 1, 'logged once per manifest');
    assert.match(drops[0], /docs\/moved-away\.md, docs\/gone\/\*\*/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('resolveEntries: pure pin — cap, dedupe, dropped list', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'wp4-resolve-'));
  try {
    touch(dir, 'a.md', 'b.md', 'c.md');
    const out = resolveEntries(
      [
        { file: 'a.md', reason: '1' },
        { file: 'a.md', reason: 'dup' },
        { file: 'zzz.md', reason: 'stale' },
        { file: '*.md', reason: 'glob' },
      ],
      dir,
      2,
    );
    assert.deepEqual(out.entries, [
      { file: 'a.md', reason: '1' },
      { file: 'b.md', reason: 'glob' },
    ]);
    assert.deepEqual(out.dropped, ['zzz.md']);
    assert.equal(out.capped, 1);
    assert.equal(MAX_READ_LIST_ROWS, 12);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// G7 — dispatch ceiling (exit 2, deterministic) and opt-in agents
// ---------------------------------------------------------------------------

function dispatchEvent(p, shift, agent, i) {
  mkdirSync(path.dirname(p.ledger), { recursive: true });
  writeFileSync(
    p.ledger,
    JSON.stringify({ ts: '2026-07-04T08:00:00Z', run: 'r-20260704T0800Z', shift, session: 'sid-1', actor: 'hook:subagent-context', branch: null, event: 'dispatch', data: { agent, task: 'T14', n: String(i).padStart(4, '0') } }) + '\n',
    { flag: 'a' },
  );
}

test('G7: the Nth dispatch past budget.max_dispatches_per_shift is REFUSED (exit 2) with the wind-down; the ledger does not grow', () => {
  const { dir, p, env } = sandbox({ tasksMd: ACTIVE_BOARD, config: { budget: { max_dispatches_per_shift: 3 } } });
  try {
    dispatchEvent(p, 's-007', 'reviewer', 1);
    dispatchEvent(p, 's-007', 'test-engineer', 2);
    dispatchEvent(p, 's-other', 'reviewer', 3); // another shift — never counted
    let res = runHook(env, taskPayload(), dir);
    assert.equal(res.status, 0, 'under the ceiling (2/3): allowed');
    assert.equal(ledgerEvents(p).length, 4);
    res = runHook(env, taskPayload(), dir);
    assert.equal(res.status, 2, 'at the ceiling (3/3): refused');
    assert.equal(res.stdout.trim(), '', 'no updatedInput on a refusal');
    assert.match(res.stderr, /dispatch ceiling reached: 3\/3 dispatches this shift \(s-007\)/);
    assert.match(res.stderr, /--extend-budget budget\.max_dispatches_per_shift=/);
    assert.equal(ledgerEvents(p).length, 4, 'a refused dispatch is not a dispatch');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('G7: default ceiling is 24 — the 25th dispatch of a shift is refused; a loop.json budget_override (--extend-budget) raises it', () => {
  const { dir, p, env } = sandbox({ tasksMd: ACTIVE_BOARD });
  try {
    for (let i = 1; i <= 24; i++) dispatchEvent(p, 's-007', 'reviewer', i);
    assert.equal(runHook(env, taskPayload(), dir).status, 2);
    writeFileSync(p.loopJson, JSON.stringify({ ...LOOP_JSON, budget_override: { 'budget.max_dispatches_per_shift': 30 } }), 'utf8');
    assert.equal(runHook(env, taskPayload(), dir).status, 0, 'override beats config');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('G7: no live shift (ended or no loop.json) ⇒ the ceiling does not apply', () => {
  const ended = sandbox({ tasksMd: ACTIVE_BOARD, loop: { ...LOOP_JSON, shift_ended: true }, config: { budget: { max_dispatches_per_shift: 1 } } });
  const none = sandbox({ tasksMd: ACTIVE_BOARD, loop: null, config: { budget: { max_dispatches_per_shift: 1 } } });
  try {
    for (const { dir, p, env } of [ended, none]) {
      dispatchEvent(p, 's-007', 'reviewer', 1);
      dispatchEvent(p, 's-007', 'reviewer', 2);
      const res = runHook(env, taskPayload(), dir);
      assert.equal(res.status, 0);
      assert.match(parseOut(res.stdout).updatedInput.prompt, /Active task: T14/);
    }
  } finally {
    rmSync(ended.dir, { recursive: true, force: true });
    rmSync(none.dir, { recursive: true, force: true });
  }
});

test('G7: an unclaimed dispatch (no active task) still passes through but is COUNTED (task: null) while a shift is live', () => {
  const { dir, p, env } = sandbox({ tasksMd: boardMd([]), config: { budget: { max_dispatches_per_shift: 2 } } });
  try {
    let res = runHook(env, taskPayload(), dir);
    assert.equal(res.status, 0);
    assert.equal(res.stdout.trim(), '');
    let ev = ledgerEvents(p);
    assert.equal(ev.length, 1);
    assert.equal(ev[0].data.task, null);
    assert.equal(runHook(env, taskPayload(), dir).status, 0);
    res = runHook(env, taskPayload(), dir);
    assert.equal(res.status, 2, 'unclaimed fan-out cannot slip under the ceiling');
    assert.equal(ledgerEvents(p).length, 2);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('G7: performance-engineer / threat-modeler are OPT-IN — refused (exit 2) unless verify.extra_agents names them', () => {
  assert.deepEqual([...OPT_IN_AGENTS], ['performance-engineer', 'threat-modeler']);
  const off = sandbox({ tasksMd: ACTIVE_BOARD });
  const on = sandbox({ tasksMd: ACTIVE_BOARD, config: { verify: { extra_agents: ['threat-modeler'] } } });
  try {
    for (const agent of OPT_IN_AGENTS) {
      const res = runHook(off.env, taskPayload({}, { subagent_type: agent }), off.dir);
      assert.equal(res.status, 2, `${agent} refused by default`);
      assert.equal(res.stdout.trim(), '');
      assert.match(res.stderr, new RegExp(`${agent} is an OPT-IN verify agent .* verify\\.extra_agents`));
    }
    assert.equal(ledgerEvents(off.p).length, 0, 'a refused dispatch is never ledgered');
    assert.equal(runHook(on.env, taskPayload({}, { subagent_type: 'threat-modeler' }), on.dir).status, 0, 'listed ⇒ allowed');
    assert.equal(runHook(on.env, taskPayload({}, { subagent_type: 'performance-engineer' }), on.dir).status, 2, 'unlisted sibling still refused');
    assert.equal(runHook(on.env, taskPayload({}, { subagent_type: 'appsec-reviewer' }), on.dir).status, 0, 'spine agents are never opt-in');
  } finally {
    rmSync(off.dir, { recursive: true, force: true });
    rmSync(on.dir, { recursive: true, force: true });
  }
});

test('countShiftDispatches: pure pin', () => {
  const ev = (shift) => ({ event: 'dispatch', shift });
  assert.equal(countShiftDispatches([ev('a'), ev('a'), ev('b'), { event: 'iteration', shift: 'a' }], 'a'), 2);
  assert.equal(countShiftDispatches([ev('a')], null), 0);
  assert.equal(countShiftDispatches(null, 'a'), 0);
});
