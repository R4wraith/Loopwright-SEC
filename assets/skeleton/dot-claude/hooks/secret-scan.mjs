#!/usr/bin/env node
// SP1.5 secret-scan.mjs — PostToolUse hook on Edit|Write|MultiEdit.
//
// Confirmed constraint: PostToolUse CANNOT block — the file is already on disk by the
// time this runs. This hook is honestly detect-and-remediate, not a block: on a hit it
// tells Claude to scrub the secret from disk and move it to an env/secret store (never
// "commit blocked" — nothing was blocked). Exit 2 to surface the feedback loudly; that
// is its only effect here. It NEVER prints the matched secret — only file:line + rule
// name (F36). A missing pattern file is a loud error, never a silent exit 0 (F32).
//
// The primary fail-closed enforcement for secret *writes via Bash redirection* is
// guard.mjs's PreToolUse check; this hook is the after-the-fact net for Edit/Write/
// MultiEdit, which guard.mjs cannot see.
//
// `--stdin` mode: scan raw text from stdin instead of a hook JSON payload. Exit 1 on
// hits (rule name + line number only, never the secret), 0 clean, 2 on a missing/
// unreadable pattern file — so a gate built on it fails closed.
// `--diff` mode (githooks/pre-commit, scripts/check.sh, ci/loopwright-gate.yml): stdin is
// a unified diff (`git diff -U0`); only ADDED lines are scanned, attributed to their file so
// the path exclusions + allowlist below apply per file. Same exit codes as --stdin.
// `--baseline [--dry-run]`: scan every tracked file (brownfield adoption) and append the
// files that hit to secret-allowlist.txt so an existing repo starts green without editing
// product code (G6). Prints file:line + rule, never the secret.
//
// Default exclusions (G6 — legitimate secret-shaped files that are NOT leaks):
//   file-level: `.env*`, `*.example`, `**/fixtures/**`, `**/__snapshots__/**`
//   rule-level: JWT_TOKEN + QUOTED_KEY_TOKEN_PASSWORD are skipped in `*.test.*`, `*.spec.*`
//               and `**/__tests__/**` (a test's quoted dummy password literal is a fixture).
// `.env` is git-ignored by every sane repo and is SUPPOSED to hold secrets; the guard's
// PreToolUse redirection check still catches `echo KEY=... > .env` written by the agent.

import { readFileSync, writeFileSync, existsSync, statSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

import { loadPatterns } from './guard.mjs';

const ALLOWLIST_PRAGMA = /#\s*pragma:\s*allowlist secret/i;

/** Read an optional allowlist file: one relative/absolute path (or path suffix) per
 * line. Comments (#) and blank lines ignored. Missing file => empty list (this file is
 * optional — only secret-patterns.txt is mandatory). */
export function loadAllowlist(filePath) {
  if (!existsSync(filePath)) return [];
  const text = readFileSync(filePath, 'utf8');
  return text
    .split('\n')
    .map((l) => l.replace(/\r$/, '').trim())
    .filter((l) => l && !l.startsWith('#'));
}

/** True if `filePath` matches (by suffix, normalized to forward slashes) any entry in
 * `allowlist`. */
export function isAllowlisted(filePath, allowlist) {
  const norm = String(filePath).replace(/\\/g, '/');
  return allowlist.some((entry) => norm.endsWith(String(entry).replace(/\\/g, '/')));
}

const FILE_EXCLUDES = [
  (b, n) => b.startsWith('.env'),          // .env, .env.local, .env.production …
  (b, n) => b.endsWith('.example'),        // .env.example, config.yaml.example
  (b, n) => /\/fixtures\//.test(n),
  (b, n) => /\/__snapshots__\//.test(n),
];
const TEST_FILE_RE = /(\.(test|spec)\.[^/]+$)|\/__tests__\//;
/** Rules that fire on realistic test fixtures — skipped in test files only. */
export const TEST_SCOPED_RULES = new Set(['JWT_TOKEN', 'QUOTED_KEY_TOKEN_PASSWORD']);

/** True if the default file-level exclusions cover `filePath` (G6). */
export function isExcludedPath(filePath) {
  const norm = '/' + String(filePath).replace(/\\/g, '/').replace(/^\/+/, '');
  const base = norm.slice(norm.lastIndexOf('/') + 1);
  return FILE_EXCLUDES.some((f) => f(base, norm));
}

/** The subset of `patterns` that applies to `filePath` (test files drop TEST_SCOPED_RULES). */
export function rulesFor(filePath, patterns) {
  if (!filePath || !TEST_FILE_RE.test(String(filePath).replace(/\\/g, '/'))) return patterns;
  return patterns.filter((p) => !TEST_SCOPED_RULES.has(p.name));
}

/** Scan an array of text lines against `patterns` (from loadPatterns). Returns hits:
 * { line, rule } — never the matched text (F36). Lines carrying the inline
 * `# pragma: allowlist secret` marker are individually suppressed. */
export function scanLines(lines, patterns) {
  const hits = [];
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (ALLOWLIST_PRAGMA.test(line)) continue;
    for (const p of patterns) {
      if (p.regex.test(line)) {
        hits.push({ line: i + 1, rule: p.name });
        break; // one hit per line is enough signal; avoid duplicate noise
      }
    }
  }
  return hits;
}

/** Scan a file on disk against `patterns` (from loadPatterns). Returns an array of
 * hits: { file, line, rule } — never the matched text (F36). `allowlist` is a list of
 * file paths/suffixes whose findings are fully suppressed (fixtures). */
export function scanFile(filePath, patterns, allowlist = []) {
  if (isExcludedPath(filePath) || isAllowlisted(filePath, allowlist)) return [];
  let content;
  try {
    content = readFileSync(filePath, 'utf8');
  } catch {
    return [];
  }
  return scanLines(content.split('\n'), rulesFor(filePath, patterns)).map((h) => ({ file: filePath, ...h }));
}

/** Parse a unified diff into { file → [added lines] }. Files are taken from `+++ b/<path>`
 * (`+++ /dev/null` = deletion, skipped); a `--- ` header line is never an added line. */
export function addedLinesByFile(diffText) {
  const out = new Map();
  let cur = null;
  for (const raw of diffText.split('\n')) {
    const line = raw.replace(/\r$/, '');
    if (line.startsWith('+++ ')) {
      let f = line.slice(4).trim();
      if (f.startsWith('"') && f.endsWith('"')) f = f.slice(1, -1);
      if (f === '/dev/null') { cur = null; continue; }
      if (f.startsWith('b/')) f = f.slice(2);
      cur = f;
      if (!out.has(cur)) out.set(cur, []);
      continue;
    }
    if (line.startsWith('--- ') || line.startsWith('diff ') || line.startsWith('@@')) continue;
    if (cur !== null && line.startsWith('+')) out.get(cur).push(line.slice(1));
  }
  return out;
}

/** Scan a unified diff's added lines, per file, with exclusions + allowlist + test-scoped
 * rules applied exactly as scanFile does. Hits: { file, line (nth added line of that file),
 * rule }. */
export function scanDiff(diffText, patterns, allowlist = []) {
  const hits = [];
  for (const [file, lines] of addedLinesByFile(diffText)) {
    if (isExcludedPath(file) || isAllowlisted(file, allowlist)) continue;
    for (const h of scanLines(lines, rulesFor(file, patterns))) hits.push({ file, ...h });
  }
  return hits;
}

function readStdinSync() {
  try {
    return readFileSync(0, 'utf8');
  } catch {
    return '';
  }
}

function loudError(message) {
  process.stderr.write(`secret-scan ERROR: ${message}\n`);
  process.exit(2);
}

/** `--stdin` mode: scan raw stdin text (githooks/pre-commit pipes the staged added
 * lines here). Exit 1 on hits, 0 clean, 2 (via loudError) if patterns can't load. */
function mainStdin() {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const patternsPath = path.join(here, 'secret-patterns.txt');
  let patterns;
  try {
    patterns = loadPatterns(patternsPath);
  } catch (e) {
    loudError(`secret-patterns.txt missing or unreadable at ${patternsPath} — input was NOT scanned: ${e.message}`);
    return;
  }
  const hits = scanLines(readStdinSync().split('\n'), patterns);
  if (hits.length === 0) process.exit(0);
  const lines = hits.map((h) => `  added line ${h.line} — rule '${h.rule}'`).join('\n');
  process.stderr.write(`secret-scan: possible secret(s) in input:\n${lines}\n`);
  process.exit(1);
}

function loadEngine() {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const patternsPath = path.join(here, 'secret-patterns.txt');
  const allowlistPath = path.join(here, 'secret-allowlist.txt');
  let patterns;
  try {
    patterns = loadPatterns(patternsPath);
  } catch (e) {
    loudError(`secret-patterns.txt missing or unreadable at ${patternsPath} — input was NOT scanned: ${e.message}`);
    return null;
  }
  return { here, patterns, allowlistPath, allowlist: loadAllowlist(allowlistPath) };
}

/** `--diff` mode: unified diff on stdin; only added lines, attributed per file. */
function mainDiff() {
  const eng = loadEngine();
  if (!eng) return;
  const hits = scanDiff(readStdinSync(), eng.patterns, eng.allowlist);
  if (hits.length === 0) process.exit(0);
  const lines = hits.map((h) => `  ${h.file} (added line ${h.line}) — rule '${h.rule}'`).join('\n');
  process.stderr.write(`secret-scan: possible secret(s) in added lines:\n${lines}\n` +
    `If intentional: add "# pragma: allowlist secret" on the line, or list the file in .claude/hooks/secret-allowlist.txt.\n`);
  process.exit(1);
}

/** `--baseline`: scan every tracked file outside .claude/hooks and append the hitting
 * files to secret-allowlist.txt (brownfield adoption). `--dry-run` only prints. Exit 0
 * always (this is an install step, not a gate); 2 if patterns can't load. */
function mainBaseline() {
  const eng = loadEngine();
  if (!eng) return;
  const cwd = process.env.LOOPWRIGHT_PROJECT_DIR || process.env.CLAUDE_PROJECT_DIR || process.cwd();
  let files;
  try {
    files = execFileSync('git', ['ls-files', '-z', '--', '.', ':(exclude).claude/hooks'], { cwd, encoding: 'utf8', maxBuffer: 1 << 26 })
      .split('\0').filter(Boolean);
  } catch {
    process.stderr.write('secret-scan --baseline: not a git repo (or git missing) — nothing to baseline\n');
    process.exit(0);
  }
  const hitFiles = new Map();
  for (const f of files) {
    const abs = path.join(cwd, f);
    let st;
    try { st = statSync(abs); } catch { continue; }
    if (!st.isFile() || st.size > 2 * 1024 * 1024) continue;
    const hits = scanFile(abs, eng.patterns, eng.allowlist).map((h) => ({ ...h, file: f }));
    if (hits.length) hitFiles.set(f, hits);
  }
  if (hitFiles.size === 0) {
    process.stdout.write('secret-scan --baseline: 0 files hit — allowlist unchanged\n');
    process.exit(0);
  }
  for (const [f, hits] of hitFiles) {
    for (const h of hits) process.stdout.write(`  ${f}:${h.line} — rule '${h.rule}'\n`);
  }
  if (process.argv.includes('--dry-run')) {
    process.stdout.write(`secret-scan --baseline (dry-run): ${hitFiles.size} file(s) would be allowlisted\n`);
    process.exit(0);
  }
  const stamp = new Date().toISOString().slice(0, 10);
  const existing = existsSync(eng.allowlistPath) ? readFileSync(eng.allowlistPath, 'utf8') : '';
  const block = `\n# baseline ${stamp} — pre-existing hits at install; review and delete entries as you clean them up\n` +
    [...hitFiles.keys()].map((f) => `${f}\n`).join('');
  writeFileSync(eng.allowlistPath, existing.replace(/\n*$/, '\n') + block, 'utf8');
  process.stdout.write(`secret-scan --baseline: ${hitFiles.size} file(s) appended to ${path.relative(cwd, eng.allowlistPath) || eng.allowlistPath}\n`);
  process.exit(0);
}

function main() {
  if (process.argv.includes('--stdin')) return mainStdin();
  if (process.argv.includes('--diff')) return mainDiff();
  if (process.argv.includes('--baseline')) return mainBaseline();
  let payload;
  try {
    const raw = readStdinSync();
    payload = raw && raw.trim() ? JSON.parse(raw) : {};
  } catch (e) {
    loudError(`could not parse hook input: ${e.message}`);
    return;
  }

  const ti = payload?.tool_input ?? {};
  const filePath = ti.file_path || ti.path || '';
  if (!filePath) process.exit(0); // nothing to scan

  if (!existsSync(filePath)) process.exit(0); // file not on disk — nothing to scan

  const here = path.dirname(fileURLToPath(import.meta.url));
  const patternsPath = path.join(here, 'secret-patterns.txt');
  const allowlistPath = path.join(here, 'secret-allowlist.txt');

  let patterns;
  try {
    patterns = loadPatterns(patternsPath);
  } catch (e) {
    // F32: missing/unreadable pattern file is a loud error, never a silent exit 0 —
    // PostToolUse can't block, but it must not pretend the file was scanned.
    loudError(`secret-patterns.txt missing or unreadable at ${patternsPath} — file was NOT scanned: ${e.message}`);
    return;
  }

  const allowlist = loadAllowlist(allowlistPath);
  const hits = scanFile(filePath, patterns, allowlist);

  if (hits.length === 0) process.exit(0);

  const lines = hits.map((h) => `  ${h.file}:${h.line} — rule '${h.rule}'`).join('\n');
  process.stderr.write(
    `secret-scan: possible secret(s) detected (file already on disk — PostToolUse cannot block):\n${lines}\n` +
    `Action required: scrub the secret value from disk and move it to an env var / secret store. ` +
    `Do not just avoid committing it — it is already written. ` +
    `If this is an intentional test fixture, add "# pragma: allowlist secret" on the line or list the ` +
    `file in .claude/hooks/secret-allowlist.txt.\n`,
  );
  process.exit(2);
}

const isMain = (() => {
  try {
    if (!process.argv[1]) return false;
    const self = fileURLToPath(import.meta.url);
    const invoked = path.resolve(process.argv[1]);
    // win32 paths are case-insensitive: compare lowercased so a drive-letter/case
    // mismatch can never silently no-op this hook (v2 defect).
    return process.platform === 'win32' ? self.toLowerCase() === invoked.toLowerCase() : self === invoked;
  } catch {
    return false;
  }
})();

if (isMain) main();
