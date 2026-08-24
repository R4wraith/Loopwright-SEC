import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';

import { classify, failureLines, findingsRow, loadQuarantine } from './flaky.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FLAKY_PATH = path.join(HERE, 'flaky.mjs');

const JEST_OUT = `
 PASS  src/a.test.ts
 FAIL  src/login.test.ts
  ● login redirects after auth
    expect(received).toBe(expected)
  ✕ login redirects after auth (12 ms)
  ✓ renders form (3 ms)
Tests:       1 failed, 4 passed, 5 total
Test Suites: 1 failed, 1 passed, 2 total
`;
const PYTEST_OUT = `
tests/test_ws.py F.
FAILED tests/test_ws.py::test_reconnect - TimeoutError
FAILED tests/test_db.py::test_migrate - AssertionError
======= 2 failed, 3 passed in 1.2s =======
`;
const GO_OUT = `
--- FAIL: TestFlakyUpload (0.30s)
    upload_test.go:12: timeout
FAIL
FAIL\tgithub.com/x/pkg\t0.412s
ok  \tgithub.com/x/other\t0.010s
`;
const CARGO_OUT = `
test net::reconnect ... FAILED
failures:
    net::reconnect
test result: FAILED. 12 passed; 1 failed; 0 ignored
`;
const NODE_OUT = `
✖ retries the socket (5.1ms)
not ok 3 - retries the socket
# tests 4
# pass 3
# fail 1
`;

describe('flaky.mjs — classify', () => {
  test('shipped flaky-tests.txt is comments-only (empty quarantine by default)', () => {
    assert.deepEqual(loadQuarantine(path.join(HERE, 'flaky-tests.txt')), []);
  });

  test('summary lines are not failure lines; per-test lines are', () => {
    assert.deepEqual(failureLines('Tests: 1 failed, 4 passed\n3 failing\n'), []);
    assert.equal(failureLines(JEST_OUT).length, 1, 'jest file-level "FAIL  path" is a summary; the ✕ line carries the test name');
    assert.equal(failureLines(GO_OUT).length, 1, 'bare FAIL and "FAIL pkg 0.4s" trailers are summaries');
    assert.equal(failureLines(CARGO_OUT).length, 1);
  });

  test('only: every failure names a quarantined test (jest / pytest / go / cargo / node)', () => {
    assert.equal(classify(JEST_OUT, ['login redirects']).verdict, 'only');
    assert.deepEqual(classify(JEST_OUT, ['login redirects']).matched, ['login redirects']);
    assert.equal(classify(PYTEST_OUT, ['test_reconnect', 'tests/test_db.py::test_migrate']).verdict, 'only');
    assert.equal(classify(GO_OUT, ['TestFlakyUpload']).verdict, 'only');
    assert.equal(classify(CARGO_OUT, ['net::reconnect']).verdict, 'only');
    assert.equal(classify(NODE_OUT, ['retries the socket']).verdict, 'only');
  });

  test('some: a real failure alongside a quarantined one is NOT relaxed', () => {
    assert.equal(classify(PYTEST_OUT, ['test_reconnect']).verdict, 'some');
  });

  test('none: failures that name no quarantined test', () => {
    assert.equal(classify(JEST_OUT, ['unrelated']).verdict, 'none');
    assert.equal(classify(JEST_OUT, []).verdict, 'none');
  });

  test('unknown: output with no recognisable failure line never relaxes a red run', () => {
    assert.equal(classify('build error: cannot find module\nexit 1\n', ['login redirects']).verdict, 'unknown');
    assert.equal(classify('', ['x']).verdict, 'unknown');
  });

  test('findingsRow: 7 positional columns, sev low, type flaky, status open', () => {
    const row = findingsRow(['login redirects'], 'red then green on retry', 'F-20260824-abcd');
    const cells = row.split('|').slice(1, -1).map((c) => c.trim());
    assert.equal(cells.length, 7);
    assert.deepEqual(cells.slice(0, 4), ['F-20260824-abcd', 'low', 'flaky', 'open']);
    assert.match(cells[4], /`login redirects`/);
    assert.equal(cells[6], 'run-tests.sh');
  });
});

describe('flaky.mjs — process-level', () => {
  test('--classify prints verdict then matched names', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flaky-'));
    const q = path.join(dir, 'q.txt');
    fs.writeFileSync(q, '# quarantine\nlogin redirects\n');
    const out = execFileSync(process.execPath, [FLAKY_PATH, '--classify', '--quarantine', q], { input: JEST_OUT, encoding: 'utf8' });
    assert.deepEqual(out.trim().split('\n'), ['only', 'login redirects']);
  });

  test('--record appends one low/flaky row to .claude/FINDINGS.md (and does not duplicate an open one); check-gate ignores it', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'flaky-rec-'));
    fs.mkdirSync(path.join(dir, '.claude'));
    const f = path.join(dir, '.claude', 'FINDINGS.md');
    fs.copyFileSync(path.join(HERE, '..', 'FINDINGS.md'), f);
    const env = { ...process.env, LOOPWRIGHT_PROJECT_DIR: dir };
    execFileSync(process.execPath, [FLAKY_PATH, '--record', 'red then green on retry', 'login redirects'], { env, encoding: 'utf8' });
    const rows = () => fs.readFileSync(f, 'utf8').split('\n').filter((l) => /\|\s*flaky\s*\|/.test(l));
    assert.equal(rows().length, 1);
    assert.match(rows()[0], /^\| F-\d{8}-[0-9a-f]{4} \| low \| flaky \| open \|/);
    execFileSync(process.execPath, [FLAKY_PATH, '--record', 'again', 'login redirects'], { env, encoding: 'utf8' });
    assert.equal(rows().length, 1, 'no duplicate open row');
    // sev low: the milestone gate must not fail on it.
    let gateOk = true;
    try {
      execFileSync('bash', [path.join(HERE, '..', 'scripts', 'check-gate.sh'), f], { cwd: dir, env, stdio: 'pipe' });
    } catch (e) {
      gateOk = e.code === 'ENOENT' ? true : false; // no bash on PATH => cannot test, do not fail
    }
    assert.equal(gateOk, true);
  });
});
