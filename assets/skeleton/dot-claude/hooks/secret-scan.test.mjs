import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';

import { scanFile, loadAllowlist, isAllowlisted, isExcludedPath, rulesFor, addedLinesByFile, scanDiff } from './secret-scan.mjs';
import { loadPatterns } from './guard.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCAN_PATH = path.join(HERE, 'secret-scan.mjs');
const PATTERNS_PATH = path.join(HERE, 'secret-patterns.txt');
const patterns = loadPatterns(PATTERNS_PATH);

function tmpFile(name, content) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sp15-scan-'));
  const p = path.join(dir, name);
  fs.writeFileSync(p, content);
  return p;
}

describe('scanFile — provider coverage', () => {
  test('detects sk-ant- (Anthropic-style) key', () => {
    const f = tmpFile('a.env', 'CLAUDE_API_KEY=sk-ant-api03-abcdefghijklmnopqrstuvwx\n'); // # pragma: allowlist secret
    const hits = scanFile(f, patterns, []);
    assert.ok(hits.length >= 1);
    assert.ok(hits.some((h) => h.rule === 'GENERIC_SK_PREFIX'));
  });

  test('detects unquoted .env KEY=value (F10)', () => {
    const f = tmpFile('b.env', 'API_KEY=plainunquotedvalue123\n');
    const hits = scanFile(f, patterns, []);
    assert.ok(hits.some((h) => h.rule === 'UNQUOTED_ENV_ASSIGNMENT'));
  });

  const providerFixtures = [
    ['AWS_ACCESS_KEY_ID', 'AKIAABCDEFGHIJKLMNOP'], // # pragma: allowlist secret
    ['AWS_TEMP_ACCESS_KEY_ID', 'ASIAABCDEFGHIJKLMNOP'], // # pragma: allowlist secret
    ['PEM_PRIVATE_KEY', '-----BEGIN RSA PRIVATE KEY-----'], // # pragma: allowlist secret
    ['SLACK_TOKEN', 'xoxb-1234567890-abcdefghij'], // # pragma: allowlist secret
    ['GITHUB_TOKEN', 'ghp_' + 'a'.repeat(36)],
    ['GITHUB_FINE_GRAINED_PAT', 'github_pat_' + 'a'.repeat(25)],
    ['GITLAB_TOKEN', 'glpat-' + 'a'.repeat(20)],
    ['STRIPE_LIVE_KEY', 'sk_live_' + 'a'.repeat(20)],
    ['GOOGLE_API_KEY', 'AIza' + 'a'.repeat(35)],
    ['SENDGRID_API_KEY', 'SG.' + 'a'.repeat(20) + '.' + 'b'.repeat(20)],
    ['TWILIO_SID', 'AC' + 'a'.repeat(32)],
    ['JWT_TOKEN', 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abc123def456'], // # pragma: allowlist secret
  ];

  for (const [rule, value] of providerFixtures) {
    test(`detects ${rule}`, () => {
      const f = tmpFile('c.txt', `SECRET_VALUE = "${value}"\n`);
      const hits = scanFile(f, patterns, []);
      assert.ok(hits.some((h) => h.rule === rule), `expected ${rule} to fire for ${value}; got ${JSON.stringify(hits)}`);
    });
  }
});

describe('scanFile — allowlist suppression (F38)', () => {
  test('inline pragma suppresses the finding', () => {
    const f = tmpFile('d.env', 'API_KEY=plainunquotedvalue123 # pragma: allowlist secret\n');
    const hits = scanFile(f, patterns, []);
    assert.equal(hits.length, 0);
  });

  test('allowlist file (by path) suppresses all findings in that file', () => {
    const f = tmpFile('fixture.env', 'API_KEY=plainunquotedvalue123\n');
    const hits = scanFile(f, patterns, [f]);
    assert.equal(hits.length, 0);
  });

  test('non-allowlisted lines in an otherwise clean file still fire', () => {
    const f = tmpFile('e.env', 'SAFE=1\nAPI_KEY=plainunquotedvalue123\n');
    const hits = scanFile(f, patterns, []);
    assert.equal(hits.length, 1);
    assert.equal(hits[0].line, 2);
  });
});

describe('scanFile — output shape (F36: never the secret)', () => {
  test('hit carries file path, line number, rule name — not the matched text', () => {
    const secretValue = 'plainunquotedvalue123';
    const f = tmpFile('f.env', `API_KEY=${secretValue}\n`);
    const hits = scanFile(f, patterns, []);
    assert.equal(hits.length, 1);
    assert.equal(hits[0].file, f);
    assert.equal(hits[0].line, 1);
    assert.equal(hits[0].rule, 'UNQUOTED_ENV_ASSIGNMENT');
    assert.ok(!('match' in hits[0]) && !('value' in hits[0]) && !('text' in hits[0]),
      'hit object must not carry the raw matched text under any key');
    assert.ok(!JSON.stringify(hits[0]).includes(secretValue));
  });
});

describe('loadAllowlist / isAllowlisted', () => {
  test('loads paths from an allowlist file, ignoring comments/blank lines', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sp15-allow-'));
    const allowPath = path.join(dir, 'secret-allowlist.txt');
    fs.writeFileSync(allowPath, '# comment\n\nfixtures/a.env\nfixtures/b.env\n');
    const list = loadAllowlist(allowPath);
    assert.deepEqual(list, ['fixtures/a.env', 'fixtures/b.env']);
  });

  test('missing allowlist file yields empty list (allowlist is optional)', () => {
    const list = loadAllowlist(path.join(os.tmpdir(), 'does-not-exist-allowlist.txt'));
    assert.deepEqual(list, []);
  });

  test('isAllowlisted matches by path suffix', () => {
    assert.equal(isAllowlisted('/proj/fixtures/a.env', ['fixtures/a.env']), true);
    assert.equal(isAllowlisted('/proj/other/a.env', ['fixtures/a.env']), false);
  });
});

describe('process-level: missing pattern file => loud error, never silent exit 0 (F32)', () => {
  test('missing secret-patterns.txt => non-zero exit with loud stderr, not silent success', () => {
    // Patterns are resolved relative to the hook script's own location (same convention
    // as guard.mjs), so to genuinely simulate "missing" we run a copy of the hooks
    // without their pattern file, in an isolated directory.
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sp15-nopatterns-'));
    fs.copyFileSync(SCAN_PATH, path.join(dir, 'secret-scan.mjs'));
    fs.copyFileSync(path.join(HERE, 'guard.mjs'), path.join(dir, 'guard.mjs'));
    const target = path.join(dir, 'touched.txt');
    fs.writeFileSync(target, 'hello world\n');
    const stdin = JSON.stringify({ tool_input: { file_path: target } });
    let result;
    try {
      const out = execFileSync(process.execPath, [path.join(dir, 'secret-scan.mjs')], {
        input: stdin,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      result = { code: 0, stderr: '' };
    } catch (e) {
      result = { code: e.status, stderr: e.stderr ? e.stderr.toString() : '' };
    }
    assert.notEqual(result.code, 0);
    assert.match(result.stderr, /secret-patterns\.txt/i);
  });
});

describe('process-level: end-to-end secret-scan.mjs hook', () => {
  function runScan(stdin, env = {}) {
    try {
      const out = execFileSync(process.execPath, [SCAN_PATH], {
        input: stdin,
        env: { ...process.env, ...env },
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      return { code: 0, stdout: out.toString() };
    } catch (e) {
      return { code: e.status, stdout: e.stdout ? e.stdout.toString() : '', stderr: e.stderr ? e.stderr.toString() : '' };
    }
  }

  test('touched file with a secret => exit 2, stderr has file:line and rule, never the secret', () => {
    const secretValue = 'plainunquotedvalue123';
    const f = tmpFile('touched.env', `API_KEY=${secretValue}\n`);
    const stdin = JSON.stringify({ tool_input: { file_path: f } });
    const r = runScan(stdin, { CLAUDE_PROJECT_DIR: HERE });
    assert.equal(r.code, 2);
    assert.ok(!r.stderr.includes(secretValue));
    assert.match(r.stderr, /UNQUOTED_ENV_ASSIGNMENT/);
    assert.match(r.stderr, /:1/);
    assert.match(r.stderr, /scrub/i);
  });

  test('touched file with no secret => exit 0', () => {
    const f = tmpFile('clean.txt', 'hello world\n');
    const stdin = JSON.stringify({ tool_input: { file_path: f } });
    const r = runScan(stdin, { CLAUDE_PROJECT_DIR: HERE });
    assert.equal(r.code, 0);
  });

  test('missing file_path (e.g. unrelated tool_input shape) => exit 0, no crash', () => {
    const r = runScan(JSON.stringify({ tool_input: {} }), { CLAUDE_PROJECT_DIR: HERE });
    assert.equal(r.code, 0);
  });

  test('nonexistent target file => exit 0 (nothing to scan), no crash', () => {
    const r = runScan(
      JSON.stringify({ tool_input: { file_path: path.join(os.tmpdir(), 'sp15-nope-' + Date.now() + '.txt') } }),
      { CLAUDE_PROJECT_DIR: HERE },
    );
    assert.equal(r.code, 0);
  });
});

describe('--stdin mode (the git pre-commit gate engine)', () => {
  function runStdin(input) {
    try {
      execFileSync(process.execPath, [SCAN_PATH, '--stdin'], { input, stdio: ['pipe', 'pipe', 'pipe'] });
      return { code: 0, stderr: '' };
    } catch (e) {
      return { code: e.status, stderr: e.stderr ? e.stderr.toString() : '' };
    }
  }

  test('secret in stdin => exit 1, stderr has rule + line number, never the secret', () => {
    const r = runStdin('hello\naws_key = AKIAIOSFODNN7EXAMPLE\n'); // # pragma: allowlist secret
    assert.equal(r.code, 1);
    assert.match(r.stderr, /AWS_ACCESS_KEY_ID/);
    assert.match(r.stderr, /line 2/);
    assert.ok(!r.stderr.includes('AKIAIOSFODNN7EXAMPLE')); // # pragma: allowlist secret
  });

  test('clean stdin => exit 0', () => {
    assert.equal(runStdin('just code\nno secrets here\n').code, 0);
  });

  test('inline pragma suppresses a stdin line', () => {
    assert.equal(runStdin('API_KEY=plainunquotedvalue123 # pragma: allowlist secret\n').code, 0);
  });
});

describe('githooks/pre-commit — end-to-end secret gate in a temp git repo', () => {
  const PRE_COMMIT = path.join(HERE, '..', 'githooks', 'pre-commit');
  const gitOK = (() => {
    try { execFileSync('git', ['--version'], { stdio: 'pipe' }); return true; } catch { return false; }
  })();

  function makeRepo() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sp15-precommit-'));
    const env = { ...process.env, CLAUDE_PROJECT_DIR: dir };
    const git = (args, extraEnv = {}) =>
      execFileSync('git', args, { cwd: dir, stdio: 'pipe', env: { ...env, ...extraEnv } });
    git(['init', '-q']);
    git(['config', 'user.email', 't@example.com']);
    git(['config', 'user.name', 't']);
    fs.mkdirSync(path.join(dir, '.claude', 'hooks'), { recursive: true });
    fs.mkdirSync(path.join(dir, '.claude', 'githooks'), { recursive: true });
    for (const f of ['secret-scan.mjs', 'guard.mjs', 'secret-patterns.txt'])
      fs.copyFileSync(path.join(HERE, f), path.join(dir, '.claude', 'hooks', f));
    const hookDest = path.join(dir, '.claude', 'githooks', 'pre-commit');
    fs.copyFileSync(PRE_COMMIT, hookDest);
    fs.chmodSync(hookDest, 0o755);
    git(['config', 'core.hooksPath', '.claude/githooks']);
    return { dir, git };
  }

  function tryCommit({ dir, git }, name, content, extraEnv = {}) {
    fs.writeFileSync(path.join(dir, name), content);
    git(['add', name]);
    try {
      git(['commit', '-q', '-m', 'x'], extraEnv);
      return { code: 0, stderr: '' };
    } catch (e) {
      return { code: e.status, stderr: e.stderr ? e.stderr.toString() : '' };
    }
  }

  test('node path: staged secret => commit blocked, stderr names the rule not the secret', { skip: !gitOK }, () => {
    const repo = makeRepo();
    const r = tryCommit(repo, 'leak.txt', 'aws_key = AKIAIOSFODNN7EXAMPLE\n'); // # pragma: allowlist secret
    assert.notEqual(r.code, 0);
    assert.match(r.stderr, /BLOCKED/);
    assert.match(r.stderr, /AWS_ACCESS_KEY_ID/);
    assert.ok(!r.stderr.includes('AKIAIOSFODNN7EXAMPLE')); // # pragma: allowlist secret
  });

  test('node path: clean staged file => commit passes', { skip: !gitOK }, () => {
    const r = tryCommit(makeRepo(), 'clean.txt', 'nothing to see\n');
    assert.equal(r.code, 0, r.stderr);
  });

  test('grep fallback (PRECOMMIT_FORCE_GREP=1): staged secret => blocked', { skip: !gitOK }, () => {
    const repo = makeRepo();
    const r = tryCommit(repo, 'leak.txt', 'aws_key = AKIAIOSFODNN7EXAMPLE\n', { PRECOMMIT_FORCE_GREP: '1' }); // # pragma: allowlist secret
    assert.notEqual(r.code, 0);
    assert.match(r.stderr, /BLOCKED/);
    assert.ok(!r.stderr.includes('AKIAIOSFODNN7EXAMPLE')); // # pragma: allowlist secret
  });

  test('grep fallback: secret buried in a large diff => still blocked (no SIGPIPE/141 pass-through)', { skip: !gitOK }, () => {
    const repo = makeRepo();
    const filler = Array.from({ length: 20000 }, (_, i) => `line ${i}`).join('\n');
    // Secret first, then lots of filler: grep -q would exit on the match while printf is
    // still writing, turning the pipeline status into 141 under pipefail.
    const r = tryCommit(repo, 'big.txt', `aws_key = AKIAIOSFODNN7EXAMPLE\n${filler}\n`, { PRECOMMIT_FORCE_GREP: '1' }); // # pragma: allowlist secret
    assert.notEqual(r.code, 0);
    assert.match(r.stderr, /BLOCKED/);
  });

  test('grep fallback: inline "# pragma: allowlist secret" suppresses the line, like the node engine', { skip: !gitOK }, () => {
    const r = tryCommit(makeRepo(), 'fx.txt', 'aws_key = AKIAIOSFODNN7EXAMPLE # pragma: allowlist secret\n', { PRECOMMIT_FORCE_GREP: '1' });
    assert.equal(r.code, 0, r.stderr);
  });

  test('grep fallback: clean staged file => commit passes (blank/comment pattern lines must not match everything)', { skip: !gitOK }, () => {
    const r = tryCommit(makeRepo(), 'clean.txt', 'nothing to see\n', { PRECOMMIT_FORCE_GREP: '1' });
    assert.equal(r.code, 0, r.stderr);
  });

  test('missing secret-patterns.txt => commit blocked (fail-closed)', { skip: !gitOK }, () => {
    const repo = makeRepo();
    fs.rmSync(path.join(repo.dir, '.claude', 'hooks', 'secret-patterns.txt'));
    const r = tryCommit(repo, 'clean.txt', 'nothing to see\n');
    assert.notEqual(r.code, 0);
    assert.match(r.stderr, /secret-patterns\.txt missing/);
  });
});

describe('isMain win32 casing (v2 defect pin) — case-mangled invocation still runs main()', () => {
  // Same v2 defect as guard.mjs: a strict `===` isMain compare silently no-ops the hook
  // when the invoking path's casing differs from import.meta.url's — the scan never runs
  // and a written secret goes unreported. The v3 fix lowercases both sides on win32.
  // This pin spawns the REAL hook through a case-mangled path and proves the scan still
  // fires (exit 2 on a planted secret), i.e. main() actually ran.
  const onWin32 = process.platform === 'win32';

  // Lowercase the drive letter and uppercase the directory components; keep the basename
  // untouched (Node keys the module format off the `.mjs` extension). win32 filesystems
  // are case-insensitive, so the mangled path resolves to the same file on disk.
  function mangleDirCase(p) {
    const dir = path.dirname(p);
    const base = path.basename(p);
    return dir.charAt(0).toLowerCase() + dir.slice(1).toUpperCase() + path.sep + base;
  }

  test('case-mangled absolute argv[1] => scan still fires (exit 2 on a secret)', { skip: !onWin32 }, () => {
    const secretValue = 'plainunquotedvalue123';
    const f = tmpFile('mangled-invoke.env', `API_KEY=${secretValue}\n`);
    const mangled = mangleDirCase(SCAN_PATH);
    assert.notEqual(mangled, SCAN_PATH, 'sanity: the path must actually be case-mangled');
    let r;
    try {
      execFileSync(process.execPath, [mangled], {
        input: JSON.stringify({ tool_input: { file_path: f } }),
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      r = { code: 0, stderr: '' };
    } catch (e) {
      r = { code: e.status, stderr: e.stderr ? e.stderr.toString() : '' };
    }
    assert.equal(r.code, 2, `expected the scan to fire (exit 2) via case-mangled argv[1] '${mangled}'; got exit ${r.code} (main() did not run?)`);
    assert.match(r.stderr, /UNQUOTED_ENV_ASSIGNMENT/);
    assert.ok(!r.stderr.includes(secretValue), 'stderr must never contain the secret value (F36)');
  });
});

describe('G6 default exclusions — legitimate secret-shaped files are not leaks', () => {
  const JWT = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abc123def456'; // # pragma: allowlist secret

  test('isExcludedPath: .env*, *.example, fixtures/, __snapshots__/ — and nothing else', () => {
    for (const p of ['.env', '/proj/.env.local', 'apps/web/.env.production', 'config.yaml.example', '.env.example',
      'test/fixtures/tokens.json', 'C:\\proj\\src\\__snapshots__\\a.snap']) {
      assert.equal(isExcludedPath(p), true, p);
    }
    for (const p of ['src/env.ts', 'src/config.js', 'environment.json', 'fixtures.js', 'examples/a.js', 'a.env']) {
      assert.equal(isExcludedPath(p), false, p);
    }
  });

  test('rulesFor: JWT + quoted-password rules are off in test files only', () => {
    const names = (f) => rulesFor(f, patterns).map((p) => p.name);
    for (const f of ['src/auth.test.ts', 'src/auth.spec.js', 'src/__tests__/auth.js', 'tests/__tests__/x.py']) {
      assert.ok(!names(f).includes('JWT_TOKEN') && !names(f).includes('QUOTED_KEY_TOKEN_PASSWORD'), f);
      assert.ok(names(f).includes('AWS_ACCESS_KEY_ID'), 'real credentials still scanned in tests');
    }
    assert.deepEqual(names('src/auth.ts'), patterns.map((p) => p.name));
    assert.deepEqual(names('test_auth.py'), patterns.map((p) => p.name), 'pytest naming is not a *.test.* file — stays fully scanned');
  });

  test('scanFile: a .env with a real-looking key => no hits; the same content in src/ => hits', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'g6-env-'));
    const env = path.join(dir, '.env');
    fs.writeFileSync(env, 'AWS_ACCESS_KEY_ID=AKIAABCDEFGHIJKLMNOP\nAPI_KEY=plainunquotedvalue123\n'); // # pragma: allowlist secret
    assert.deepEqual(scanFile(env, patterns, []), []);
    const src = path.join(dir, 'config.js');
    fs.writeFileSync(src, 'const k = "AKIAABCDEFGHIJKLMNOP";\n'); // # pragma: allowlist secret
    assert.equal(scanFile(src, patterns, []).length, 1);
  });

  test('scanFile: a JWT fixture in *.test.ts is silent; the same JWT in a non-test file fires', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'g6-jwt-'));
    const t = path.join(dir, 'auth.test.ts');
    fs.writeFileSync(t, `const token = "${JWT}";\nconst cfg = { password: "testpass123" };\n`);
    assert.deepEqual(scanFile(t, patterns, []), []);
    const s = path.join(dir, 'auth.ts');
    fs.writeFileSync(s, `const token = "${JWT}";\n`);
    assert.equal(scanFile(s, patterns, [])[0].rule, 'JWT_TOKEN');
  });

  test('PostToolUse hook on a .env file => exit 0 (no "scrub" demand on the file that is supposed to hold secrets)', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'g6-hook-'));
    const env = path.join(dir, '.env');
    fs.writeFileSync(env, 'STRIPE_KEY=sk_live_' + 'a'.repeat(26) + '\n'); // # pragma: allowlist secret
    const r = (() => {
      try {
        execFileSync(process.execPath, [SCAN_PATH], { input: JSON.stringify({ tool_input: { file_path: env } }), stdio: ['pipe', 'pipe', 'pipe'] });
        return { code: 0 };
      } catch (e) { return { code: e.status, stderr: String(e.stderr) }; }
    })();
    assert.equal(r.code, 0);
  });

  test('shipped secret-allowlist.txt exists, is comments-only, and loads as []', () => {
    const p = path.join(HERE, 'secret-allowlist.txt');
    assert.ok(fs.existsSync(p));
    assert.deepEqual(loadAllowlist(p), []);
  });
});

describe('G6 --diff mode — added lines, per file, exclusions + allowlist applied', () => {
  const JWT = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abc123def456'; // # pragma: allowlist secret
  const diff = [
    'diff --git a/src/a.js b/src/a.js', '--- a/src/a.js', '+++ b/src/a.js', '@@ -0,0 +1,2 @@',
    '+const ok = 1;', '+const k = "AKIAABCDEFGHIJKLMNOP";', // # pragma: allowlist secret
    'diff --git a/.env b/.env', '--- /dev/null', '+++ b/.env', '@@ -0,0 +1 @@', '+API_KEY=plainunquotedvalue123',
    'diff --git a/src/x.test.ts b/src/x.test.ts', '--- a/src/x.test.ts', '+++ b/src/x.test.ts', '@@ -1 +1 @@',
    `+const t = "${JWT}";`,
    'diff --git a/gone.txt b/gone.txt', '--- a/gone.txt', '+++ /dev/null', '@@ -1 +0,0 @@', '-AKIAABCDEFGHIJKLMNOP', // # pragma: allowlist secret
    'diff --git a/fx.json b/test/fixtures/fx.json', '--- a/x', '+++ b/test/fixtures/fx.json', '@@', `+"${JWT}"`,
    'diff --git a/lib/c.js b/lib/c.js', '--- a/lib/c.js', '+++ b/lib/c.js', '@@', '+++plus = "AKIAABCDEFGHIJKLMNOP"', // # pragma: allowlist secret
  ].join('\n');

  test('addedLinesByFile attributes + lines to their +++ b/ file; --- headers and deletions are ignored', () => {
    const m = addedLinesByFile(diff);
    assert.deepEqual([...m.keys()], ['src/a.js', '.env', 'src/x.test.ts', 'test/fixtures/fx.json', 'lib/c.js']);
    assert.equal(m.get('src/a.js').length, 2);
    assert.equal(m.get('lib/c.js').length, 1, 'an added line whose content starts with ++ is still an added line (only `+++ ` with a space is a header)');
  });

  test('scanDiff: only the src/ AWS key fires (not .env, not the test JWT, not the fixture)', () => {
    const hits = scanDiff(diff, patterns, []);
    assert.deepEqual(hits, [{ file: 'src/a.js', line: 2, rule: 'AWS_ACCESS_KEY_ID' }, { file: 'lib/c.js', line: 1, rule: 'AWS_ACCESS_KEY_ID' }]);
    assert.deepEqual(scanDiff(diff, patterns, ['src/a.js', 'lib/c.js']), [], 'allowlist suppresses the files');
  });

  test('process: --diff exits 1 with file + rule (never the value); clean diff exits 0', () => {
    let r;
    try {
      execFileSync(process.execPath, [SCAN_PATH, '--diff'], { input: diff, stdio: ['pipe', 'pipe', 'pipe'] });
      r = { code: 0, stderr: '' };
    } catch (e) { r = { code: e.status, stderr: String(e.stderr) }; }
    assert.equal(r.code, 1);
    assert.match(r.stderr, /src\/a\.js \(added line 2\) — rule 'AWS_ACCESS_KEY_ID'/);
    assert.ok(!r.stderr.includes('AKIAABCDEFGHIJKLMNOP')); // # pragma: allowlist secret
    assert.ok(!r.stderr.includes('.env'), '.env never reported');
    execFileSync(process.execPath, [SCAN_PATH, '--diff'], { input: '+++ b/src/a.js\n+hello\n', stdio: ['pipe', 'pipe', 'pipe'] });
  });
});

describe('G6 --baseline — brownfield repo starts green without editing product code', () => {
  const gitOK = (() => {
    try { execFileSync('git', ['--version'], { stdio: 'pipe' }); return true; } catch { return false; }
  })();
  const JWT = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abc123def456'; // # pragma: allowlist secret

  function brownfield() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'g6-baseline-'));
    const git = (...a) => execFileSync('git', a, { cwd: dir, stdio: 'pipe' });
    git('init', '-q', '-b', 'main');
    git('config', 'user.email', 't@example.com');
    git('config', 'user.name', 't');
    fs.mkdirSync(path.join(dir, '.claude', 'hooks'), { recursive: true });
    for (const f of ['secret-scan.mjs', 'guard.mjs', 'secret-patterns.txt', 'secret-allowlist.txt'])
      fs.copyFileSync(path.join(HERE, f), path.join(dir, '.claude', 'hooks', f));
    fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
    fs.writeFileSync(path.join(dir, '.gitignore'), '.env\n');
    fs.writeFileSync(path.join(dir, '.env'), 'STRIPE_KEY=sk_live_' + 'a'.repeat(26) + '\n'); // # pragma: allowlist secret
    fs.writeFileSync(path.join(dir, 'src', 'legacy.js'), `const seeded = "${JWT}"; // pre-existing, tracked\n`);
    fs.writeFileSync(path.join(dir, 'src', 'ok.js'), 'export const x = 1;\n');
    git('add', '-A');
    git('commit', '-q', '-m', 'legacy');
    return { dir, git };
  }

  test('--baseline appends the hitting tracked file (not .env, not clean files) and a re-scan is silent', { skip: !gitOK }, () => {
    const { dir } = brownfield();
    const scan = path.join(dir, '.claude', 'hooks', 'secret-scan.mjs');
    const allow = path.join(dir, '.claude', 'hooks', 'secret-allowlist.txt');
    const out = execFileSync(process.execPath, [scan, '--baseline'], { cwd: dir, encoding: 'utf8' });
    assert.match(out, /src\/legacy\.js:1 — rule 'JWT_TOKEN'/);
    assert.match(out, /1 file\(s\) appended/);
    assert.ok(!out.includes(JWT), 'never prints the value');
    const list = loadAllowlist(allow);
    assert.deepEqual(list, ['src/legacy.js']);
    // The PostToolUse hook on the now-allowlisted legacy file is silent; a fresh secret in a new file still fires.
    const hook = (file) => {
      try {
        execFileSync(process.execPath, [scan], { input: JSON.stringify({ tool_input: { file_path: file } }), cwd: dir, stdio: ['pipe', 'pipe', 'pipe'] });
        return 0;
      } catch (e) { return e.status; }
    };
    assert.equal(hook(path.join(dir, 'src', 'legacy.js')), 0);
    const fresh = path.join(dir, 'src', 'new.js');
    fs.writeFileSync(fresh, 'const k = "AKIAABCDEFGHIJKLMNOP";\n'); // # pragma: allowlist secret
    assert.equal(hook(fresh), 2);
    // Idempotent-ish: a second run finds nothing new.
    const again = execFileSync(process.execPath, [scan, '--baseline'], { cwd: dir, encoding: 'utf8' });
    assert.match(again, /0 files hit/);
  });

  test('pre-commit: staging .env.example / a JWT in *.test.ts passes; a key in src/ is blocked', { skip: !gitOK }, () => {
    const { dir, git } = brownfield();
    fs.mkdirSync(path.join(dir, '.claude', 'githooks'), { recursive: true });
    const hook = path.join(dir, '.claude', 'githooks', 'pre-commit');
    fs.copyFileSync(path.join(HERE, '..', 'githooks', 'pre-commit'), hook);
    fs.chmodSync(hook, 0o755);
    git('config', 'core.hooksPath', '.claude/githooks');
    const commit = (name, content) => {
      fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
      fs.writeFileSync(path.join(dir, name), content);
      git('add', name);
      try { git('commit', '-q', '-m', 'x'); return { code: 0, stderr: '' }; } catch (e) { return { code: e.status, stderr: String(e.stderr) }; }
    };
    assert.equal(commit('.env.example', 'API_KEY=plainunquotedvalue123\n').code, 0);
    assert.equal(commit('src/auth.test.ts', `const t = "${JWT}";\n`).code, 0);
    const r = commit('src/auth.ts', 'const k = "AKIAABCDEFGHIJKLMNOP";\n'); // # pragma: allowlist secret
    assert.notEqual(r.code, 0);
    assert.match(r.stderr, /src\/auth\.ts .*AWS_ACCESS_KEY_ID/);
  });
});
