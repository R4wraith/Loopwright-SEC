// v3 budget-stop.test.mjs — the Stop-hook backstop, driven as a real child process
// via the LOOPWRIGHT_* env overrides (v2 convention). All v2 pins carried where
// semantics survive, plus the §5.4 rewrite pins: budget-before-gate, two-level
// budgets, config-read-every-Stop, gate_block_max convergence (§10 item 6),
// secondary-mode no-writes, per-Stop iteration events.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { freshState, nowSec } from './loop-state.mjs';
import { ghCommand, prApproval } from './budget-stop.mjs';
import { readLedger } from './ledger.mjs';

const HOOK = path.join(path.dirname(fileURLToPath(import.meta.url)), 'budget-stop.mjs');

function tmpDir() {
  return mkdtempSync(path.join(tmpdir(), 'v3-budget-stop-'));
}

/** A schema-3 loop.json with one open shift — the state budget-stop normally sees. */
function baseState(now, over = {}) {
  return {
    ...freshState(now),
    shift_id: 's-001',
    shift_seq: 1,
    operator: 'testop',
    run_totals: { shifts: 1, iterations: 0, active_seconds: 0 },
    started_at: now - 10,
    heartbeat_at: now - 10,
    iteration: 1,
    ...over,
  };
}

/** Drive the hook once inside `dir`. loopJson/stateMd/config are written only when
 * provided, so multi-Stop sequences can re-run against the hook's own writes. */
function runHook(dir, { loopJson, stateMd, config, stdin = '{}', extraEnv = {} } = {}) {
  const loopJsonPath = path.join(dir, 'loop.json');
  const stateMdPath = path.join(dir, 'STATE.md');
  const configPath = path.join(dir, 'loop-config.json');
  const ledgerFile = path.join(dir, 'ledger', 'events.jsonl');
  if (loopJson !== undefined) writeFileSync(loopJsonPath, JSON.stringify(loopJson), 'utf8');
  if (stateMd !== undefined) writeFileSync(stateMdPath, stateMd, 'utf8');
  if (config !== undefined) writeFileSync(configPath, JSON.stringify(config), 'utf8');

  const res = spawnSync(process.execPath, [HOOK], {
    input: stdin,
    encoding: 'utf8',
    env: {
      ...process.env,
      LOOPWRIGHT_HOOKS: '',
      LOOPWRIGHT_SESSION_ID: '',
      LOOPWRIGHT_LOOP_JSON: loopJsonPath,
      LOOPWRIGHT_LOOP_CONFIG: configPath,
      LOOPWRIGHT_STATE_MD: stateMdPath,
      LOOPWRIGHT_LEDGER: ledgerFile,
      LOOPWRIGHT_GH_BIN: 'off', // G3: never touch a real gh/network from tests; PR tests override with a fake
      ...extraEnv,
    },
  });
  let finalState = null;
  try {
    finalState = JSON.parse(readFileSync(loopJsonPath, 'utf8'));
  } catch {
    /* not written */
  }
  return { ...res, finalState, ledgerFile };
}

function eventsOf(ledgerFile, kind) {
  return readLedger(ledgerFile).filter((e) => (kind ? e.event === kind : true));
}

const TICKED_MD = '# STATE\n\n## Milestones\n- [x] M1 keystone\n- [ ] M2 next\n';

// ---------------------------------------------------------------------------
// v2 pins carried
// ---------------------------------------------------------------------------

test('under budget: allows stop, increments iteration, appends the iteration event', () => {
  const dir = tmpDir();
  try {
    const now = nowSec();
    const { status, stdout, finalState, ledgerFile } = runHook(dir, {
      loopJson: baseState(now),
      stateMd: '# STATE\n',
    });
    assert.equal(status, 0);
    assert.ok(!stdout.includes('"decision":"block"'), `expected no block, got: ${stdout}`);
    assert.equal(finalState.iteration, 2, 'iteration incremented on allow');
    const iters = eventsOf(ledgerFile, 'iteration');
    assert.equal(iters.length, 1, 'one iteration event per allowed Stop (§2.2)');
    assert.equal(iters[0].data.n, 2);
    assert.ok(Number.isFinite(iters[0].data.active_seconds));
    assert.equal(iters[0].actor, 'hook:budget-stop');
    assert.equal(iters[0].shift, 's-001');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('iteration >= shift.max_iterations: blocks with the pinned "budget exhausted: 4/4 iterations" reason', () => {
  const dir = tmpDir();
  try {
    const now = nowSec();
    const { status, stdout, finalState, ledgerFile } = runHook(dir, {
      loopJson: baseState(now, { iteration: 3 }),
      stateMd: '# STATE\n',
      config: { shift: { max_iterations: 4 } },
    });
    assert.equal(status, 0, 'Stop-hook block is exit-0 JSON, not exit 2');
    const parsed = JSON.parse(stdout);
    assert.equal(parsed.decision, 'block');
    assert.match(parsed.reason, /budget exhausted: 4\/4 iterations/);
    assert.match(parsed.reason, /--end-shift --reason budget_iterations/);
    assert.equal(finalState.winddown_posted, true);
    const wd = eventsOf(ledgerFile, 'winddown_posted');
    assert.equal(wd.length, 1);
    assert.equal(wd[0].data.scope, 'shift');
    assert.equal(eventsOf(ledgerFile, 'iteration').length, 1, 'the wind-down turn still counts as an iteration');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('active time >= shift.max_wall_clock_sec: blocks with the pinned "Xs/50s active" reason', () => {
  const dir = tmpDir();
  try {
    const now = nowSec();
    const { status, stdout } = runHook(dir, {
      loopJson: baseState(now, { started_at: now - 100, heartbeat_at: now - 100 }),
      stateMd: '# STATE\n',
      config: { shift: { max_wall_clock_sec: 50 } },
    });
    assert.equal(status, 0);
    const parsed = JSON.parse(stdout);
    assert.equal(parsed.decision, 'block');
    assert.match(parsed.reason, /budget exhausted: \d+s\/50s active/);
    assert.match(parsed.reason, /--end-shift --reason budget_time/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('ticked milestone box without a token: blocks pending-approval + milestone_gate_pending event', () => {
  const dir = tmpDir();
  try {
    const now = nowSec();
    const { status, stdout, finalState, ledgerFile } = runHook(dir, {
      loopJson: baseState(now),
      stateMd: TICKED_MD,
    });
    assert.equal(status, 0);
    const parsed = JSON.parse(stdout);
    assert.equal(parsed.decision, 'block');
    assert.match(parsed.reason, /[Mm]ilestone/);
    assert.match(parsed.reason, /go-ahead|approval|review/);
    assert.match(parsed.reason, /headless/, 'the §4.4 headless clause rides every gate block');
    assert.equal(finalState.milestone_gate, 'pending-approval');
    assert.equal(finalState.gate_blocks, 1);
    const armed = eventsOf(ledgerFile, 'milestone_gate_pending');
    assert.equal(armed.length, 1, 'gate-arm event on FIRST arm only');
    assert.equal(armed[0].data.count, 1);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('gate pending WITH a valid token object: consumes it (approval_consumed), clears gate, advances watermark', () => {
  const dir = tmpDir();
  try {
    const now = nowSec();
    const token = { value: 'human-ok', operator: 'ofek', granted_at: null, expires_at: null };
    const { status, stdout, stderr, finalState, ledgerFile } = runHook(dir, {
      loopJson: baseState(now, { milestone_gate: 'pending-approval', approval_token: token }),
      stateMd: TICKED_MD,
    });
    assert.equal(status, 0);
    assert.ok(!stdout.includes('"decision":"block"'), `expected no block, got: ${stdout}`);
    assert.equal(finalState.milestone_gate, 'clear');
    assert.equal(finalState.approval_token, null);
    assert.equal(finalState.milestone_ticked_count, 1);
    assert.match(stderr, /approved by ofek/i);
    const consumed = eventsOf(ledgerFile, 'approval_consumed');
    assert.equal(consumed.length, 1);
    assert.deepEqual(consumed[0].data, { operator: 'ofek', milestone_count: 1 });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('v2 STRING token in a v2-flat loop.json: normalized at migration, still consumes while pending (upgrade compat)', () => {
  const dir = tmpDir();
  try {
    const now = nowSec();
    const v2 = {
      // no `schema` field ⇒ migrateV2State runs; the string token becomes the object
      iteration: 1, started_at: now - 10, heartbeat_at: now - 10,
      milestone_gate: 'pending-approval', milestone_ticked_count: 0,
      approval_token: 'approved-1234', // # pragma: allowlist secret
      budget: { max_iterations: 40, max_wall_clock_sec: 21600, idle_gap_cap_sec: 600 },
    };
    const { status, stdout, stderr, finalState } = runHook(dir, { loopJson: v2, stateMd: TICKED_MD });
    assert.equal(status, 0);
    assert.ok(!stdout.includes('"decision":"block"'));
    assert.equal(finalState.milestone_gate, 'clear');
    assert.match(stderr, /approved by unknown: approved-1234/i, 'migrated string token consumed with operator "unknown"');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('wind-down exactly once via stop_hook_active (no wedge, O4 carried)', () => {
  const dir = tmpDir();
  try {
    const now = nowSec();
    const first = runHook(dir, {
      loopJson: baseState(now, { iteration: 3 }),
      stateMd: '# STATE\n',
      config: { shift: { max_iterations: 4 } },
    });
    assert.equal(JSON.parse(first.stdout).decision, 'block');
    assert.equal(first.finalState.winddown_posted, true);

    // Re-invocation this turn: exhausted condition still true, must now allow.
    // Reset the persisted flag so stop_hook_active alone is proven sufficient.
    const second = runHook(dir, {
      loopJson: { ...first.finalState, winddown_posted: false },
      stdin: JSON.stringify({ stop_hook_active: true }),
    });
    assert.equal(second.status, 0);
    assert.ok(!second.stdout.includes('"decision":"block"'), `expected allow (termination), got: ${second.stdout}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('wind-down exactly once via the persisted winddown_posted flag (belt-and-suspenders)', () => {
  const dir = tmpDir();
  try {
    const now = nowSec();
    const first = runHook(dir, {
      loopJson: baseState(now, { iteration: 3 }),
      stateMd: '# STATE\n',
      config: { shift: { max_iterations: 4 } },
    });
    assert.equal(JSON.parse(first.stdout).decision, 'block');
    // No stop_hook_active at all — rely solely on the persisted flag.
    const second = runHook(dir, { stdin: '{}' });
    assert.equal(second.status, 0);
    assert.ok(!second.stdout.includes('"decision":"block"'), `expected allow via persisted flag, got: ${second.stdout}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a token set BEFORE the box is ticked never pre-clears the future gate (v2 pinned invariant)', () => {
  const dir = tmpDir();
  try {
    const now = nowSec();
    const early = { value: 'early-token', operator: 'ofek', granted_at: null, expires_at: null };
    const { status, stdout, finalState } = runHook(dir, {
      loopJson: baseState(now, { milestone_gate: 'clear', approval_token: early }),
      stateMd: TICKED_MD,
    });
    assert.equal(status, 0);
    const parsed = JSON.parse(stdout);
    assert.equal(parsed.decision, 'block', 'the new milestone must get its own block-and-review cycle');
    assert.equal(finalState.milestone_gate, 'pending-approval');
    assert.deepEqual(finalState.approval_token, early, 'token not consumed until the gate is actually pending');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('missing loop.json + empty ledger: no shift ever opened → allow, INERT (nothing written, never a crash)', () => {
  const dir = tmpDir();
  try {
    const { status, stdout, finalState, ledgerFile } = runHook(dir, { stateMd: '# STATE\n' });
    assert.equal(status, 0);
    assert.ok(!stdout.includes('"decision":"block"'));
    assert.equal(finalState, null, 'G4: a Stop before /start must not materialize loop.json (it would make --init refuse)');
    assert.equal(eventsOf(ledgerFile).length, 0, 'no iteration metered outside a shift');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('v2-flat loop.json (no schema): migrated in-memory, hook still allows and writes schema 3', () => {
  const dir = tmpDir();
  try {
    const now = nowSec();
    const v2 = {
      iteration: 1, started_at: now - 10, heartbeat_at: now - 10, last_commit_sha: null,
      milestone_gate: 'clear', milestone_ticked_count: 0, approval_token: null,
      budget: { max_iterations: 40, max_wall_clock_sec: 21600, idle_gap_cap_sec: 600 },
    };
    const { status, stdout, finalState } = runHook(dir, { loopJson: v2, stateMd: '# STATE\n' });
    assert.equal(status, 0);
    assert.ok(!stdout.includes('"decision":"block"'));
    assert.equal(finalState.schema, 3);
    assert.equal(finalState.iteration, 2);
    assert.equal(finalState.shift_id, 's-001', 'the v2 run becomes shift s-001');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('malformed stdin JSON: fails open (allows stop) with a greppable stderr line', () => {
  const dir = tmpDir();
  try {
    const { status, stdout, stderr } = runHook(dir, { stdin: 'not json at all' });
    assert.equal(status, 0, 'fail-open per O4: a hook bug must not block Stop forever');
    assert.ok(!stdout.includes('"decision":"block"'));
    assert.match(stderr, /budget-stop/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('active-seconds (not calendar) drive exhaustion: huge calendar age + small real gap = allow', () => {
  const dir = tmpDir();
  try {
    const now = nowSec();
    const { status, stdout, finalState } = runHook(dir, {
      loopJson: baseState(now, {
        started_at: now - 46800, // 13h of calendar time (the 209%-of-6h real-run shape)
        heartbeat_at: now - 30, // but the last real heartbeat was recent
        active_seconds: 100, // well under the ceiling
      }),
      stateMd: '# STATE\n',
    });
    assert.equal(status, 0);
    assert.ok(!stdout.includes('"decision":"block"'), `expected allow despite huge calendar wall-clock, got: ${stdout}`);
    assert.ok(finalState.active_seconds >= 130 && finalState.active_seconds <= 133, `expected ~130-131, got ${finalState.active_seconds}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a 3h idle gap adds exactly the idle_gap_cap (600s), never the raw gap', () => {
  const dir = tmpDir();
  try {
    const now = nowSec();
    const { status, stdout, finalState } = runHook(dir, {
      loopJson: baseState(now, { heartbeat_at: now - 10800, active_seconds: 0 }),
      stateMd: '# STATE\n',
    });
    assert.equal(status, 0);
    assert.ok(!stdout.includes('"decision":"block"'));
    assert.equal(finalState.active_seconds, 600, 'idle gap capped at idle_gap_cap_sec, not the raw 10800s');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// New v3 pins
// ---------------------------------------------------------------------------

test('budget wind-down WINS over a pending gate (R8 — no headless infinite gate loop)', () => {
  const dir = tmpDir();
  try {
    const now = nowSec();
    const { status, stdout, ledgerFile } = runHook(dir, {
      loopJson: baseState(now, { iteration: 3, milestone_gate: 'pending-approval' }),
      stateMd: TICKED_MD,
      config: { shift: { max_iterations: 4 } },
    });
    assert.equal(status, 0);
    const parsed = JSON.parse(stdout);
    assert.equal(parsed.decision, 'block');
    assert.match(parsed.reason, /budget exhausted/, 'budget reason, not the milestone-review reason');
    assert.doesNotMatch(parsed.reason, /Milestone complete/);
    assert.equal(eventsOf(ledgerFile, 'winddown_posted')[0].data.scope, 'shift');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('§10.6 headless-gate convergence: gate pending, no token → allowed Stop in ≤5 blocks with winddown_posted{scope:gate} in the ledger', () => {
  const dir = tmpDir();
  try {
    const now = nowSec();
    // First Stop seeds the state; subsequent Stops re-run against the hook's own writes.
    let res = runHook(dir, { loopJson: baseState(now), stateMd: TICKED_MD });
    let blocks = 0;
    let allowed = false;
    for (let stop = 1; stop <= 6; stop++) {
      assert.equal(res.status, 0);
      if (res.stdout.includes('"decision":"block"')) {
        blocks++;
        assert.ok(blocks <= 5, `should converge in ≤5 blocks, still blocking at ${blocks}`);
        res = runHook(dir, { stdin: '{}' });
      } else {
        allowed = true;
        break;
      }
    }
    assert.ok(allowed, 'never reached an allowed Stop');
    assert.ok(blocks <= 5 && blocks >= 2, `expected bounded convergence, got ${blocks} blocks`);
    const gateWd = eventsOf(dir + path.sep + 'ledger' + path.sep + 'events.jsonl', 'winddown_posted').filter(
      (e) => e.data.scope === 'gate',
    );
    assert.equal(gateWd.length, 1, 'winddown_posted{scope:gate} appended exactly once');
    assert.equal(eventsOf(path.join(dir, 'ledger', 'events.jsonl'), 'milestone_gate_pending').length, 1, 'gate armed once');
    const final = JSON.parse(readFileSync(path.join(dir, 'loop.json'), 'utf8'));
    assert.equal(final.gate_winddown_posted, true);
    assert.equal(final.milestone_gate, 'pending-approval', 'the gate itself stays pending until a real approval');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the wind-down block reason at gate_block_max carries the §4.4 wind-down instruction', () => {
  const dir = tmpDir();
  try {
    const now = nowSec();
    const { stdout, finalState } = runHook(dir, {
      loopJson: baseState(now, { milestone_gate: 'pending-approval', gate_blocks: 3 }),
      stateMd: TICKED_MD,
    });
    const parsed = JSON.parse(stdout);
    assert.equal(parsed.decision, 'block');
    assert.match(parsed.reason, /wind down/i);
    assert.match(parsed.reason, /--end-shift --reason milestone_gate/);
    assert.equal(finalState.gate_winddown_posted, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('expired token: NOT consumed — approval_expired appended, token cleared, gate re-blocks', () => {
  const dir = tmpDir();
  try {
    const now = nowSec();
    const token = {
      value: 'approved-old',
      operator: 'ofek',
      granted_at: '2026-01-01T00:00:00Z',
      expires_at: '2026-01-04T00:00:00Z', // long past
    };
    const { status, stdout, stderr, finalState, ledgerFile } = runHook(dir, {
      loopJson: baseState(now, { milestone_gate: 'pending-approval', approval_token: token }),
      stateMd: TICKED_MD,
    });
    assert.equal(status, 0);
    const parsed = JSON.parse(stdout);
    assert.equal(parsed.decision, 'block', 'expired approval must not clear the gate');
    assert.equal(finalState.approval_token, null, 'expired token cleared');
    assert.equal(finalState.milestone_gate, 'pending-approval');
    assert.match(stderr, /expired/i);
    const exp = eventsOf(ledgerFile, 'approval_expired');
    assert.equal(exp.length, 1);
    assert.deepEqual(exp[0].data, { operator: 'ofek', granted_at: '2026-01-01T00:00:00Z' });
    assert.equal(eventsOf(ledgerFile, 'approval_consumed').length, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('run-ceiling exhaustion: distinct reason (run ceiling + extend-budget instruction), winddown scope run', () => {
  const dir = tmpDir();
  try {
    const now = nowSec();
    const { status, stdout, ledgerFile } = runHook(dir, {
      loopJson: baseState(now, { run_totals: { shifts: 3, iterations: 8, active_seconds: 0 } }),
      stateMd: '# STATE\n',
      config: { run: { max_iterations: 10 } },
    });
    assert.equal(status, 0);
    const parsed = JSON.parse(stdout);
    assert.equal(parsed.decision, 'block');
    assert.match(parsed.reason, /budget exhausted: 10\/10 iterations \(run ceiling\)/);
    assert.match(parsed.reason, /--extend-budget run\./);
    assert.match(parsed.reason, /--end-shift --reason run_budget/);
    assert.equal(eventsOf(ledgerFile, 'winddown_posted')[0].data.scope, 'run');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('config edit mid-run applies at the NEXT Stop (read fresh every Stop, §5.2)', () => {
  const dir = tmpDir();
  try {
    const now = nowSec();
    const first = runHook(dir, {
      loopJson: baseState(now, { iteration: 5 }),
      stateMd: '# STATE\n',
      config: { shift: { max_iterations: 40 } },
    });
    assert.ok(!first.stdout.includes('"decision":"block"'), 'under the generous ceiling: allow');
    // Human tightens the config between Stops — no restart, no re-arm.
    const second = runHook(dir, { config: { shift: { max_iterations: 3 } } });
    const parsed = JSON.parse(second.stdout);
    assert.equal(parsed.decision, 'block');
    assert.match(parsed.reason, /budget exhausted: 7\/3 iterations/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('budget_override in loop.json beats the config (per-shift runway grant, §5.2)', () => {
  const dir = tmpDir();
  try {
    const now = nowSec();
    const { stdout } = runHook(dir, {
      loopJson: baseState(now, { iteration: 2, budget_override: { 'shift.max_iterations': 3 } }),
      stateMd: '# STATE\n',
      config: { shift: { max_iterations: 40 } },
    });
    const parsed = JSON.parse(stdout);
    assert.equal(parsed.decision, 'block');
    assert.match(parsed.reason, /budget exhausted: 3\/3 iterations/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('secondary session (fresh foreign lease): blocks with [secondary session] prefix, ZERO writes (§4.2)', () => {
  const dir = tmpDir();
  try {
    const now = nowSec();
    const state = baseState(now, {
      milestone_gate: 'pending-approval',
      lease_session: 'other-session',
      lease_renewed_at: now - 5, // fresh (< 900s)
    });
    const before = JSON.stringify(state);
    writeFileSync(path.join(dir, 'loop.json'), before, 'utf8');
    const { status, stdout, stderr, ledgerFile } = runHook(dir, {
      stateMd: TICKED_MD,
      stdin: JSON.stringify({ session_id: 'me-the-second' }),
    });
    assert.equal(status, 0);
    const parsed = JSON.parse(stdout);
    assert.equal(parsed.decision, 'block');
    assert.match(parsed.reason, /^\[secondary session\] /);
    assert.match(stderr, /another session holds shift s-001/);
    assert.equal(readFileSync(path.join(dir, 'loop.json'), 'utf8'), before, 'loop.json byte-identical (no writes)');
    assert.ok(!existsSync(ledgerFile), 'no ledger events appended by a secondary');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('secondary session under ceilings with a clear gate: allows (and still never writes)', () => {
  const dir = tmpDir();
  try {
    const now = nowSec();
    const state = baseState(now, { lease_session: 'other-session', lease_renewed_at: now - 5 });
    const before = JSON.stringify(state);
    writeFileSync(path.join(dir, 'loop.json'), before, 'utf8');
    const { status, stdout, ledgerFile } = runHook(dir, {
      stateMd: '# STATE\n',
      stdin: JSON.stringify({ session_id: 'me-the-second' }),
    });
    assert.equal(status, 0);
    assert.ok(!stdout.includes('"decision":"block"'));
    assert.equal(readFileSync(path.join(dir, 'loop.json'), 'utf8'), before);
    assert.ok(!existsSync(ledgerFile));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a STALE foreign lease does not demote to secondary: hook processes as primary and re-stamps the lease', () => {
  const dir = tmpDir();
  try {
    const now = nowSec();
    const { status, stdout, finalState } = runHook(dir, {
      loopJson: baseState(now, { lease_session: 'dead-session', lease_renewed_at: now - 100000 }),
      stateMd: '# STATE\n',
      stdin: JSON.stringify({ session_id: 'live-session' }),
    });
    assert.equal(status, 0);
    assert.ok(!stdout.includes('"decision":"block"'));
    assert.equal(finalState.iteration, 2, 'metered as primary');
    assert.equal(finalState.lease_session, 'live-session', 'lease re-stamped to the live session');
    assert.ok(finalState.lease_renewed_at >= now);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('shift already ended: allow immediately, nothing written (the mechanical exit after --end-shift)', () => {
  const dir = tmpDir();
  try {
    const now = nowSec();
    const state = baseState(now, { shift_ended: true, iteration: 100, milestone_gate: 'pending-approval' });
    const before = JSON.stringify(state);
    writeFileSync(path.join(dir, 'loop.json'), before, 'utf8');
    const { status, stdout, ledgerFile } = runHook(dir, {
      stateMd: TICKED_MD,
      config: { shift: { max_iterations: 4 } },
    });
    assert.equal(status, 0);
    assert.ok(!stdout.includes('"decision":"block"'), `expected allow after shift end, got: ${stdout}`);
    assert.equal(readFileSync(path.join(dir, 'loop.json'), 'utf8'), before, 'ended-shift totals left exactly as recorded');
    assert.ok(!existsSync(ledgerFile));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('allowed Stop renews the shift lease with the payload session id (§4.2)', () => {
  const dir = tmpDir();
  try {
    const now = nowSec();
    const { finalState } = runHook(dir, {
      loopJson: baseState(now),
      stateMd: '# STATE\n',
      stdin: JSON.stringify({ session_id: 'sess-42' }),
    });
    assert.equal(finalState.lease_session, 'sess-42');
    assert.ok(finalState.lease_renewed_at >= now);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('LOOPWRIGHT_HOOKS=0: exits 0 with greppable stderr and touches nothing', () => {
  const dir = tmpDir();
  try {
    const now = nowSec();
    const state = baseState(now, { iteration: 100 });
    const before = JSON.stringify(state);
    writeFileSync(path.join(dir, 'loop.json'), before, 'utf8');
    const { status, stdout, stderr } = runHook(dir, {
      stateMd: '# STATE\n',
      config: { shift: { max_iterations: 4 } },
      extraEnv: { LOOPWRIGHT_HOOKS: '0' },
    });
    assert.equal(status, 0);
    assert.ok(!stdout.includes('"decision":"block"'));
    assert.match(stderr, /LOOPWRIGHT_HOOKS=0/);
    assert.equal(readFileSync(path.join(dir, 'loop.json'), 'utf8'), before);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// G10 — journal integrity rides the Stop hook (one git check per turn)
// ---------------------------------------------------------------------------

function gitRepo(dir) {
  const g = (args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim();
  g(['init', '-q']);
  g(['config', 'user.email', 't@example.com']);
  g(['config', 'user.name', 'T']);
  g(['config', 'commit.gpgsign', 'false']);
  mkdirSync(path.join(dir, '.claude'), { recursive: true });
  writeFileSync(path.join(dir, '.claude', 'PROGRESS.md'), '# P\n', 'utf8');
  writeFileSync(path.join(dir, 'code.txt'), 'v0\n', 'utf8');
  g(['add', '-A']);
  g(['commit', '-q', '-m', 'init']);
  return g;
}

test('Stop hook: un-journaled commit during a live shift → one block with the fake-progress reason, iteration still counted, then the one-shot allows', () => {
  const dir = tmpDir();
  try {
    const g = gitRepo(dir);
    const before = g(['rev-parse', 'HEAD']);
    writeFileSync(path.join(dir, 'code.txt'), 'v1\n', 'utf8');
    g(['add', '-A']);
    g(['commit', '-q', '-m', 'feat: code only']);
    const now = nowSec();
    const first = runHook(dir, {
      loopJson: baseState(now, { last_commit_sha: before }),
      stateMd: '# STATE\n',
      stdin: JSON.stringify({ session_id: 'sid-1' }),
      extraEnv: { LOOPWRIGHT_PROJECT_DIR: dir },
    });
    assert.equal(first.status, 0);
    const parsed = JSON.parse(first.stdout);
    assert.equal(parsed.decision, 'block');
    assert.match(parsed.reason, /fake progress/i);
    assert.equal(first.finalState.iteration, 2, 'the Stop still counts as an iteration');
    assert.equal(first.finalState.journal_dirty, true);
    assert.equal(first.finalState.last_commit_sha, before, 'watermark held back until the journal catches up');
    assert.equal(eventsOf(first.ledgerFile, 'slice_committed').length, 1);
    // Re-invocation after the block: one-shot, allowed.
    const second = runHook(dir, {
      stdin: JSON.stringify({ session_id: 'sid-1', stop_hook_active: true }),
      extraEnv: { LOOPWRIGHT_PROJECT_DIR: dir },
    });
    assert.ok(!second.stdout.includes('"decision":"block"'), `one-shot violated: ${second.stdout}`);
    // Journal catches up: watermark advances, no block.
    writeFileSync(path.join(dir, '.claude', 'PROGRESS.md'), '# P\n- did it\n', 'utf8');
    g(['add', '-A']);
    g(['commit', '-q', '-m', 'chore: journal']);
    const third = runHook(dir, { stdin: JSON.stringify({ session_id: 'sid-1' }), extraEnv: { LOOPWRIGHT_PROJECT_DIR: dir } });
    assert.ok(!third.stdout.includes('"decision":"block"'));
    assert.equal(third.finalState.last_commit_sha, g(['rev-parse', 'HEAD']));
    assert.equal(third.finalState.journal_dirty, false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Stop hook: shift ended → a later human commit is never checked (no block, nothing written)', () => {
  const dir = tmpDir();
  try {
    const g = gitRepo(dir);
    const before = g(['rev-parse', 'HEAD']);
    writeFileSync(path.join(dir, 'code.txt'), 'human\n', 'utf8');
    g(['add', '-A']);
    g(['commit', '-q', '-m', 'fix: human, no shift']);
    const now = nowSec();
    const res = runHook(dir, {
      loopJson: baseState(now, { shift_ended: true, last_commit_sha: before }),
      stateMd: '# STATE\n',
      extraEnv: { LOOPWRIGHT_PROJECT_DIR: dir },
    });
    assert.equal(res.status, 0);
    assert.equal(res.stdout.trim(), '');
    assert.equal(res.finalState.last_commit_sha, before, 'nothing written');
    assert.equal(eventsOf(res.ledgerFile).length, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// G3: delivery.mode=pr — a GitHub PR approval satisfies the milestone gate
// ---------------------------------------------------------------------------

const FAKE_GH = `
const out = process.env.FAKE_GH_JSON || '';
if (process.env.FAKE_GH_FAIL) { process.stderr.write('no pull requests found for branch\\n'); process.exit(1); }
process.stdout.write(out);
`;

function fakeGh(dir, json, extra = {}) {
  const script = path.join(dir, 'fake-gh.mjs');
  writeFileSync(script, FAKE_GH, 'utf8');
  return {
    LOOPWRIGHT_GH_BIN: JSON.stringify([process.execPath, script]),
    FAKE_GH_JSON: json ? JSON.stringify(json) : '',
    ...extra,
  };
}

const APPROVED = {
  number: 42, url: 'https://example.invalid/pr/42', reviewDecision: 'APPROVED', headRefOid: 'deadbeef01',
  reviews: [{ state: 'COMMENTED', author: { login: 'bob' } }, { state: 'APPROVED', author: { login: 'alice' } }],
};

test('ghCommand: off => null; unset => gh; JSON array => argv; bare => [bare]', () => {
  assert.equal(ghCommand({ LOOPWRIGHT_GH_BIN: 'off' }), null);
  assert.deepEqual(ghCommand({}), ['gh']);
  assert.deepEqual(ghCommand({ LOOPWRIGHT_GH_BIN: '["node","x.mjs"]' }), ['node', 'x.mjs']);
  assert.deepEqual(ghCommand({ LOOPWRIGHT_GH_BIN: '/usr/local/bin/gh' }), ['/usr/local/bin/gh']);
});

test('prApproval: a missing gh binary degrades to {approved:false, error} — never throws', () => {
  const r = prApproval({ cwd: tmpdir(), env: { LOOPWRIGHT_GH_BIN: 'definitely-not-a-real-binary-xyz' } });
  assert.equal(r.approved, false);
  assert.match(r.error, /not runnable/);
});

test('[pr] pending gate + PR APPROVED => gate cleared, approval_consumed{source:pr_review, operator github:<login>}, head remembered', () => {
  const dir = tmpDir();
  try {
    const now = nowSec();
    const { status, stdout, stderr, finalState, ledgerFile } = runHook(dir, {
      loopJson: baseState(now, { milestone_gate: 'pending-approval', milestone_ticked_count: 0 }),
      stateMd: TICKED_MD,
      config: { delivery: { mode: 'pr' } },
      extraEnv: fakeGh(dir, APPROVED),
    });
    assert.equal(status, 0);
    assert.ok(!stdout.includes('"decision":"block"'), `expected allow, got: ${stdout}`);
    assert.match(stderr, /approved by github:alice: PR #42 @ deadbeef01/);
    assert.equal(finalState.milestone_gate, 'clear');
    assert.equal(finalState.pr_approval_head, 'deadbeef01');
    const ev = eventsOf(ledgerFile, 'approval_consumed');
    assert.equal(ev.length, 1);
    assert.equal(ev[0].data.source, 'pr_review');
    assert.equal(ev[0].data.operator, 'github:alice');
    assert.equal(ev[0].data.pr, 42);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('[pr] PR not approved (REVIEW_REQUIRED) => still blocks, reason carries the PR clause + the local --approve path', () => {
  const dir = tmpDir();
  try {
    const now = nowSec();
    const { stdout, stderr, finalState } = runHook(dir, {
      loopJson: baseState(now, { milestone_gate: 'pending-approval', milestone_ticked_count: 0 }),
      stateMd: TICKED_MD,
      config: { delivery: { mode: 'pr' } },
      extraEnv: fakeGh(dir, { ...APPROVED, reviewDecision: 'REVIEW_REQUIRED', reviews: [] }),
    });
    const parsed = JSON.parse(stdout);
    assert.equal(parsed.decision, 'block');
    assert.match(parsed.reason, /--approve/);
    assert.match(parsed.reason, /delivery\.mode=pr: a GitHub approval/);
    assert.match(stderr, /no PR approval yet \(REVIEW_REQUIRED\)/);
    assert.equal(finalState.milestone_gate, 'pending-approval');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('[pr] a PR approval already consumed for a previous gate (same head) is NOT reused', () => {
  const dir = tmpDir();
  try {
    const now = nowSec();
    const { stdout, stderr } = runHook(dir, {
      loopJson: baseState(now, { milestone_gate: 'pending-approval', milestone_ticked_count: 0, pr_approval_head: 'deadbeef01' }),
      stateMd: TICKED_MD,
      config: { delivery: { mode: 'pr' } },
      extraEnv: fakeGh(dir, APPROVED),
    });
    assert.equal(JSON.parse(stdout).decision, 'block');
    assert.match(stderr, /already used for a previous gate/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('[pr] PR approval never PRE-clears: a freshly ticked box (gate not yet pending) blocks once even when the PR is approved', () => {
  const dir = tmpDir();
  try {
    const now = nowSec();
    const { stdout, finalState, ledgerFile } = runHook(dir, {
      loopJson: baseState(now, { milestone_gate: 'clear', milestone_ticked_count: 0 }),
      stateMd: TICKED_MD,
      config: { delivery: { mode: 'pr' } },
      extraEnv: fakeGh(dir, APPROVED),
    });
    assert.equal(JSON.parse(stdout).decision, 'block');
    assert.equal(finalState.milestone_gate, 'pending-approval');
    assert.equal(eventsOf(ledgerFile, 'approval_consumed').length, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('[pr] gh absent / no PR => honest stderr, gate blocks exactly as before (local --approve still works)', () => {
  const dir = tmpDir();
  try {
    const now = nowSec();
    const { stdout, stderr } = runHook(dir, {
      loopJson: baseState(now, { milestone_gate: 'pending-approval', milestone_ticked_count: 0 }),
      stateMd: TICKED_MD,
      config: { delivery: { mode: 'pr' } },
      extraEnv: fakeGh(dir, null, { FAKE_GH_FAIL: '1' }),
    });
    assert.equal(JSON.parse(stdout).decision, 'block');
    assert.match(stderr, /no PR approval yet \(gh pr view failed: no pull requests found/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('[trunk] delivery.mode=trunk never consults gh: an approved PR does not clear the gate', () => {
  const dir = tmpDir();
  try {
    const now = nowSec();
    const { stdout, stderr } = runHook(dir, {
      loopJson: baseState(now, { milestone_gate: 'pending-approval', milestone_ticked_count: 0 }),
      stateMd: TICKED_MD,
      config: { delivery: { mode: 'trunk' } },
      extraEnv: fakeGh(dir, APPROVED),
    });
    const parsed = JSON.parse(stdout);
    assert.equal(parsed.decision, 'block');
    assert.ok(!parsed.reason.includes('delivery.mode=pr'));
    assert.ok(!/approved by github/.test(stderr));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// G20: no network per turn — gh is consulted only at a pending gate, cached by TTL
// ---------------------------------------------------------------------------

/** A fake gh that leaves a marker file every time it is invoked (spawn counter). */
const COUNTING_GH = `
import { appendFileSync } from 'node:fs';
appendFileSync(process.env.FAKE_GH_MARKER, 'call\\n');
process.stdout.write(process.env.FAKE_GH_JSON || '');
`;

function countingGh(dir, json) {
  const script = path.join(dir, 'counting-gh.mjs');
  writeFileSync(script, COUNTING_GH, 'utf8');
  const marker = path.join(dir, 'gh-calls.txt');
  return { env: { LOOPWRIGHT_GH_BIN: JSON.stringify([process.execPath, script]), FAKE_GH_JSON: JSON.stringify(json), FAKE_GH_MARKER: marker }, marker };
}

function ghCalls(marker) {
  try {
    return readFileSync(marker, 'utf8').split('\n').filter(Boolean).length;
  } catch {
    return 0;
  }
}

test('[pr] an ordinary Stop (gate clear) never spawns gh — zero network calls per turn (#25)', () => {
  const dir = tmpDir();
  try {
    const now = nowSec();
    const { env, marker } = countingGh(dir, APPROVED);
    const { status, stdout } = runHook(dir, {
      loopJson: baseState(now, { milestone_gate: 'clear', milestone_ticked_count: 0 }),
      stateMd: '# STATE\n',
      config: { delivery: { mode: 'pr' } },
      extraEnv: env,
    });
    assert.equal(status, 0);
    assert.ok(!stdout.includes('"decision":"block"'));
    assert.equal(ghCalls(marker), 0, 'gh must not run on an ordinary Stop');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('[pr] pending gate: gh runs once, the result is cached in loop.json with a timestamp, and the next Stop inside the TTL uses the cache', () => {
  const dir = tmpDir();
  try {
    const now = nowSec();
    const notYet = { ...APPROVED, reviewDecision: 'REVIEW_REQUIRED', reviews: [] };
    const { env, marker } = countingGh(dir, notYet);
    const first = runHook(dir, {
      loopJson: baseState(now, { milestone_gate: 'pending-approval', milestone_ticked_count: 0 }),
      stateMd: TICKED_MD,
      config: { delivery: { mode: 'pr' } },
      extraEnv: env,
    });
    assert.equal(JSON.parse(first.stdout).decision, 'block');
    assert.equal(ghCalls(marker), 1);
    const cache = first.finalState.pr_approval_cache;
    assert.ok(cache && Number.isFinite(cache.checked_at) && cache.checked_at >= now, 'cache carries a timestamp');
    assert.equal(cache.approved, false);
    assert.equal(cache.decision, 'REVIEW_REQUIRED');
    // Second Stop, same TTL window: served from cache — even though gh would now say APPROVED.
    const second = runHook(dir, { stateMd: TICKED_MD, extraEnv: { ...env, FAKE_GH_JSON: JSON.stringify(APPROVED) } });
    assert.equal(JSON.parse(second.stdout).decision, 'block');
    assert.match(second.stderr, /PR approval served from cache/);
    assert.equal(ghCalls(marker), 1, 'no second gh spawn inside the TTL');
    // Expire the cache (ttl 0 via config) — the next Stop re-checks and the approval clears the gate.
    const third = runHook(dir, { stateMd: TICKED_MD, config: { delivery: { mode: 'pr' }, milestone: { pr_check_ttl_sec: 0 } }, extraEnv: { ...env, FAKE_GH_JSON: JSON.stringify(APPROVED) } });
    assert.ok(!third.stdout.includes('"decision":"block"'), `expected allow, got: ${third.stdout}`);
    assert.equal(ghCalls(marker), 2);
    assert.equal(third.finalState.milestone_gate, 'clear');
    assert.equal(third.finalState.pr_approval_cache.approved, true);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('[pr] a fresh cached APPROVED clears a pending gate with no gh spawn; --approve remains the offline path with gh off', () => {
  const dir = tmpDir();
  try {
    const now = nowSec();
    const { env, marker } = countingGh(dir, { ...APPROVED, reviewDecision: 'REVIEW_REQUIRED' });
    const cached = { checked_at: now - 5, approved: true, login: 'alice', head: 'cafef00d01', number: 7, url: 'https://example.invalid/pr/7', decision: 'APPROVED' };
    const r = runHook(dir, {
      loopJson: baseState(now, { milestone_gate: 'pending-approval', milestone_ticked_count: 0, pr_approval_cache: cached }),
      stateMd: TICKED_MD,
      config: { delivery: { mode: 'pr' } },
      extraEnv: env,
    });
    assert.ok(!r.stdout.includes('"decision":"block"'), r.stdout);
    assert.equal(ghCalls(marker), 0);
    assert.match(r.stderr, /approved by github:alice: PR #7 @ cafef00d01/);
    assert.equal(r.finalState.pr_approval_head, 'cafef00d01');
    // Offline path: gh off, local token — still clears.
    const dir2 = tmpDir();
    try {
      const tok = { value: 'approve-x', operator: 'ofek', granted_at: new Date(now * 1000).toISOString(), expires_at: null };
      const o = runHook(dir2, {
        loopJson: baseState(now, { milestone_gate: 'pending-approval', milestone_ticked_count: 0, approval_token: tok }),
        stateMd: TICKED_MD,
        config: { delivery: { mode: 'pr' } },
      });
      assert.ok(!o.stdout.includes('"decision":"block"'), o.stdout);
      assert.match(o.stderr, /approved by ofek/);
    } finally {
      rmSync(dir2, { recursive: true, force: true });
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------------------------------------------------------------------
// G21: real metering from transcript_path + budget.max_tokens_per_shift
// ---------------------------------------------------------------------------

function assistantLine(id, model, usage) {
  return JSON.stringify({ type: 'assistant', message: { id, model, role: 'assistant', usage, content: [] } }) + '\n';
}

test('[usage] Stop meters transcript_path into loop.json budget.usage (per model, incremental across Stops); no transcript => stderr + dispatch fallback', () => {
  const dir = tmpDir();
  try {
    const now = nowSec();
    const tp = path.join(dir, 'transcript.jsonl');
    writeFileSync(
      tp,
      assistantLine('m1', 'claude-sonnet-4-6', { input_tokens: 100, output_tokens: 50, cache_creation_input_tokens: 0, cache_read_input_tokens: 1000 }) +
        assistantLine('m1', 'claude-sonnet-4-6', { input_tokens: 100, output_tokens: 50, cache_creation_input_tokens: 0, cache_read_input_tokens: 1000 }),
      'utf8',
    );
    const first = runHook(dir, { loopJson: baseState(now), stateMd: '# STATE\n', stdin: JSON.stringify({ session_id: 'sess-A', transcript_path: tp }) });
    assert.equal(first.status, 0);
    const u = first.finalState.budget.usage;
    assert.deepEqual(u.sessions['sess-A'].by_model['claude-sonnet-4-6'], { input: 100, output: 50, cache_write: 0, cache_read: 1000, requests: 1 });
    assert.ok(first.finalState.budget.max_iterations, 'the shift-start budget snapshot survives next to usage');
    writeFileSync(tp, readFileSync(tp, 'utf8') + assistantLine('m2', 'claude-opus-4-6', { input_tokens: 10, output_tokens: 20 }), 'utf8');
    const second = runHook(dir, { stateMd: '# STATE\n', stdin: JSON.stringify({ session_id: 'sess-A', transcript_path: tp }) });
    const u2 = second.finalState.budget.usage;
    assert.equal(u2.sessions['sess-A'].by_model['claude-sonnet-4-6'].requests, 1, 'not re-counted');
    assert.equal(u2.sessions['sess-A'].by_model['claude-opus-4-6'].output, 20);
    // No transcript in the payload: nothing metered, stop still allowed.
    const third = runHook(dir, { stateMd: '# STATE\n', stdin: JSON.stringify({ session_id: 'sess-A' }) });
    assert.equal(third.status, 0);
    assert.match(third.stderr, /usage not metered \(no transcript_path in payload\)/);
    assert.equal(third.finalState.budget.usage.sessions['sess-A'].by_model['claude-opus-4-6'].output, 20, 'previous metering kept');
    // Unreadable transcript: fail-open.
    const fourth = runHook(dir, { stateMd: '# STATE\n', stdin: JSON.stringify({ session_id: 'sess-A', transcript_path: path.join(dir, 'gone.jsonl') }) });
    assert.equal(fourth.status, 0);
    assert.ok(!fourth.stdout.includes('"decision":"block"'));
    assert.match(fourth.stderr, /transcript unreadable/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('[usage] budget.max_tokens_per_shift: metered tokens at/over the ceiling block ONCE with "budget exhausted: N/M tokens" + --reason budget_tokens, then allow (one-shot)', () => {
  const dir = tmpDir();
  try {
    const now = nowSec();
    const tp = path.join(dir, 'transcript.jsonl');
    writeFileSync(tp, assistantLine('m1', 'claude-sonnet-4-6', { input_tokens: 600, output_tokens: 400, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 }), 'utf8');
    const first = runHook(dir, {
      loopJson: baseState(now),
      stateMd: '# STATE\n',
      config: { budget: { max_tokens_per_shift: 1000 } },
      stdin: JSON.stringify({ session_id: 'sess-A', transcript_path: tp }),
    });
    const parsed = JSON.parse(first.stdout);
    assert.equal(parsed.decision, 'block');
    assert.match(parsed.reason, /budget exhausted: 1000\/1000 tokens/);
    assert.match(parsed.reason, /--end-shift --reason budget_tokens/);
    assert.equal(first.finalState.winddown_posted, true);
    const wd = eventsOf(first.ledgerFile, 'winddown_posted');
    assert.equal(wd.length, 1);
    assert.equal(wd[0].data.reason, '1000/1000 tokens');
    const second = runHook(dir, { stateMd: '# STATE\n', stdin: JSON.stringify({ session_id: 'sess-A', transcript_path: tp, stop_hook_active: true }) });
    assert.ok(!second.stdout.includes('"decision":"block"'), 'one-shot: the re-invocation is allowed');
    // Under the ceiling (0 = unlimited) the same transcript never blocks.
    const dir2 = tmpDir();
    try {
      const r = runHook(dir2, { loopJson: baseState(now), stateMd: '# STATE\n', config: { budget: { max_tokens_per_shift: 0 } }, stdin: JSON.stringify({ session_id: 'x', transcript_path: tp }) });
      assert.ok(!r.stdout.includes('"decision":"block"'));
    } finally {
      rmSync(dir2, { recursive: true, force: true });
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
