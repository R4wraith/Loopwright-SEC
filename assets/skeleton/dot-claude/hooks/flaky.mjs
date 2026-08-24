#!/usr/bin/env node
// G8 flaky.mjs — flaky-test quarantine helper for scripts/run-tests.sh.
//
//   node flaky.mjs --classify [--quarantine <file>]  < <runner output>
//     Prints one verdict line, then the matched quarantine names (one per line):
//       none     failures found, none mention a quarantined test  -> real failure
//       some     failures mention quarantined AND other tests     -> real failure (retry once)
//       only     every failure line names a quarantined test      -> quarantined, never a gate failure
//       unknown  no failure line recognised in the output          -> treated as a real failure
//     Failure lines are found heuristically (not ok / FAIL / ✗ ✖ ✕ × / --- FAIL / FAILED /
//     panicked) with runner summary lines ("3 failed, 12 passed", "FAIL pkg 0.2s") ignored.
//     Unrecognised output is `unknown` on purpose: a quarantine can only ever RELAX a
//     failure it can attribute, never one it cannot see.
//   node flaky.mjs --record "<outcome>" <name>...
//     Appends one `| F-<id> | low | flaky | open | quarantined: … | — | run-tests.sh |` row to
//     .claude/FINDINGS.md (sev low: check-gate.sh ignores it — it is a record, not a blocker).
//     Skipped when an open flaky row for the same names already exists.
// Pure functions are exported for tests; exit code is always 0 (this is bookkeeping).

import { readFileSync, appendFileSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

import { mintId } from './tasks.mjs';

const FAIL_RE = /(^|[\s|>:])(not ok|FAIL|FAILED|failed|failing|panicked|✗|✖|✕|×)(?=[\s:(\]-]|$)/;
const SUMMARY_RES = [
  /\b\d+\s+(failed|failing|passed|passing|skipped|pending|tests?|todo)\b/i, // "3 failed, 12 passed"
  /\b(failed|passed)\s+tests?\s+\d+/i,                                        // vitest "Failed Tests 1"
  /^\s*(tests?|test suites?|suites?|snapshots?|time|ran|summary|test result)\s*:/i, // "Tests: 1 failed…"
  /^\s*#\s*(fail|pass|tests|suites)\b/,                                       // node:test / TAP trailer
  /^FAIL(\s+\S+\s+[\d.]+s)?\s*$/,                                            // go: "FAIL\tpkg\t0.1s" / "FAIL"
  /^\s*FAIL\s+\S+\s*$/,                                                      // jest/vitest file-level "FAIL  src/x.test.ts" (the per-test line carries the name)
  /^(npm (ERR!|error)|error Command failed|ERR_PNPM|ELIFECYCLE)/,           // package-manager noise
  /^(tests|check): (PASS|FAIL)/,                                             // our own trailer
  /^\s*failures:\s*$/,                                                       // cargo section header
];

export function loadQuarantine(filePath) {
  if (!filePath || !existsSync(filePath)) return [];
  return readFileSync(filePath, 'utf8').split('\n')
    .map((l) => l.replace(/\r$/, '').trim())
    .filter((l) => l && !l.startsWith('#'));
}

export function failureLines(output) {
  return String(output).split('\n').map((l) => l.replace(/\r$/, ''))
    .filter((l) => FAIL_RE.test(l) && !SUMMARY_RES.some((re) => re.test(l)));
}

/** → { verdict: 'none'|'some'|'only'|'unknown', matched: string[] } */
export function classify(output, quarantine) {
  const fails = failureLines(output);
  if (!fails.length) return { verdict: 'unknown', matched: [] };
  const q = quarantine.filter(Boolean);
  const matched = new Set();
  let attributed = 0;
  for (const line of fails) {
    const names = q.filter((n) => line.includes(n));
    if (names.length) { attributed++; names.forEach((n) => matched.add(n)); }
  }
  const verdict = attributed === 0 ? 'none' : attributed === fails.length ? 'only' : 'some';
  return { verdict, matched: [...matched] };
}

export function findingsRow(names, outcome, id) {
  const list = names.map((n) => `\`${n}\``).join(', ');
  return `| ${id} | low | flaky | open | quarantined: ${list} — ${outcome}; fix or delete the test, then drop it from hooks/flaky-tests.txt | — | run-tests.sh |`;
}

function projectDir() {
  return process.env.LOOPWRIGHT_PROJECT_DIR || process.env.CLAUDE_PROJECT_DIR || process.cwd();
}

function main() {
  const argv = process.argv.slice(2);
  const here = path.dirname(fileURLToPath(import.meta.url));
  if (argv.includes('--classify')) {
    const qi = argv.indexOf('--quarantine');
    const qPath = qi >= 0 ? argv[qi + 1] : path.join(here, 'flaky-tests.txt');
    let input = '';
    try { input = readFileSync(0, 'utf8'); } catch { /* empty */ }
    const { verdict, matched } = classify(input, loadQuarantine(qPath));
    process.stdout.write([verdict, ...matched].join('\n') + '\n');
    return;
  }
  if (argv.includes('--record')) {
    const i = argv.indexOf('--record');
    const outcome = argv[i + 1] || 'flaked';
    const names = argv.slice(i + 2).filter(Boolean);
    if (!names.length) return;
    const f = path.join(projectDir(), '.claude', 'FINDINGS.md');
    if (!existsSync(f)) { process.stderr.write(`flaky: no ${f} — not recorded\n`); return; }
    const existing = readFileSync(f, 'utf8');
    const dup = existing.split('\n').some((l) => /^\|\s*F[-\d]/.test(l) && /\|\s*flaky\s*\|\s*open\s*\|/.test(l) && names.every((n) => l.includes(`\`${n}\``)));
    if (dup) { process.stdout.write('flaky: open FINDINGS row already exists for these tests\n'); return; }
    const row = findingsRow(names, outcome, mintId('F'));
    appendFileSync(f, (existing.endsWith('\n') ? '' : '\n') + row + '\n', 'utf8');
    process.stdout.write(`flaky: recorded ${row.split(' | ')[0].slice(2)} in .claude/FINDINGS.md\n`);
    return;
  }
  process.stderr.write('usage: flaky.mjs --classify [--quarantine <file>] < output | --record "<outcome>" <name>...\n');
}

const isMain = (() => {
  try {
    if (!process.argv[1]) return false;
    const self = fileURLToPath(import.meta.url);
    const invoked = path.resolve(process.argv[1]);
    return process.platform === 'win32' ? self.toLowerCase() === invoked.toLowerCase() : self === invoked;
  } catch {
    return false;
  }
})();

if (isMain) main();
