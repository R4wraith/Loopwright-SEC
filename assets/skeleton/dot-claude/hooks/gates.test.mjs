// G6/G8 end-to-end: scripts/run-tests.sh, scripts/check.sh, githooks/pre-push in a temp repo.
// Needs bash + git on PATH (skips otherwise). Proves: added-lines-only secret sweep, no
// network in any gate mode, commands.* honored with {base}, flaky quarantine semantics,
// pr-mode pre-push = check --fast only.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';
import os from 'node:os';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SKEL = path.join(HERE, '..');
const JWT = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abc123def456'; // # pragma: allowlist secret

const toolsOK = (() => {
  try {
    execFileSync('git', ['--version'], { stdio: 'pipe' });
    execFileSync('bash', ['-c', 'echo ok'], { stdio: 'pipe' });
    return true;
  } catch { return false; }
})();

function copyDir(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const e of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, e.name), d = path.join(dst, e.name);
    if (e.isDirectory()) copyDir(s, d); else fs.copyFileSync(s, d);
  }
}

/** A brownfield repo: one "main" commit with a .env (ignored), a JWT fixture, a test-file
 * JWT, and a package.json whose `test` script is a plain node script we control. */
function repo(opts = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gates-'));
  const git = (...a) => execFileSync('git', a, { cwd: dir, stdio: 'pipe', encoding: 'utf8' });
  git('init', '-q', '-b', 'main');
  git('config', 'user.email', 't@example.com');
  git('config', 'user.name', 't');
  for (const sub of ['hooks', 'scripts', 'githooks']) copyDir(path.join(SKEL, sub), path.join(dir, '.claude', sub));
  fs.copyFileSync(path.join(SKEL, 'FINDINGS.md'), path.join(dir, '.claude', 'FINDINGS.md'));
  fs.writeFileSync(path.join(dir, '.gitignore'), '.env\nnode_modules\n');
  fs.writeFileSync(path.join(dir, '.env'), 'STRIPE_KEY=sk_live_' + 'a'.repeat(26) + '\n'); // # pragma: allowlist secret
  fs.mkdirSync(path.join(dir, 'test', 'fixtures'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'test', 'fixtures', 'jwt.json'), `{"token":"${JWT}"}\n`);
  fs.writeFileSync(path.join(dir, 'test', 'auth.test.js'), `const t = "${JWT}";\n`);
  fs.writeFileSync(path.join(dir, 'src.js'), 'module.exports = 1;\n');
  // test script: fails while marker file exists, naming the test "flaky upload"; passes otherwise.
  fs.writeFileSync(path.join(dir, 'run.js'), [
    "const fs = require('fs');",
    "if (fs.existsSync('.fail-real')) { console.log('not ok 1 - real breakage'); process.exit(1); }",
    "if (fs.existsSync('.fail-flaky')) { const n = Number(fs.readFileSync('.fail-flaky','utf8')||'1'); if (n > 1) fs.writeFileSync('.fail-flaky', String(n-1)); else fs.unlinkSync('.fail-flaky'); console.log('not ok 1 - flaky upload'); console.log('# fail 1'); process.exit(1); }",
    "console.log('ok 1 - all good'); process.exit(0);",
  ].join('\n'));
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'x', scripts: { test: 'node run.js', lint: 'node -e "console.log(\'lint ok\')"' } }, null, 2));
  if (opts.commands) {
    const cfgPath = path.join(dir, '.claude', 'hooks', 'loop-config.json');
    const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    cfg.commands = { ...cfg.commands, ...opts.commands };
    if (opts.delivery) cfg.delivery = { ...cfg.delivery, ...opts.delivery };
    fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2));
  } else if (opts.delivery) {
    const cfgPath = path.join(dir, '.claude', 'hooks', 'loop-config.json');
    const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
    cfg.delivery = { ...cfg.delivery, ...opts.delivery };
    fs.writeFileSync(cfgPath, JSON.stringify(cfg, null, 2));
  }
  git('add', '-A');
  git('commit', '-q', '-m', 'legacy main');
  const sh = (script, args = [], env = {}) => {
    try {
      const out = execFileSync('bash', [path.join(dir, '.claude', script), ...args], { cwd: dir, encoding: 'utf8', env: { ...process.env, CLAUDE_PROJECT_DIR: dir, ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
      return { code: 0, out };
    } catch (e) {
      return { code: e.status, out: String(e.stdout) + String(e.stderr) };
    }
  };
  return { dir, git, sh };
}

describe('scripts/check.sh — secret sweep is added-lines-only and never touches the network', { skip: !toolsOK }, () => {
  test('brownfield repo with .env + JWT fixture + test-file JWT: check.sh --fast passes with no product edits', () => {
    const { sh } = repo();
    const r = sh('scripts/check.sh', ['--fast']);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /check: PASS/);
    assert.match(r.out, /secret sweep \(lines added since/);
    assert.match(r.out, /dependency audits skipped/);
    assert.ok(!/npm audit/.test(r.out.replace(/skipped.*$/m, '')), 'no npm audit in the gate');
  });

  test('a fresh secret added on a feature branch fails --fast; the pre-existing JWT fixture in main never does', () => {
    const { dir, git, sh } = repo();
    git('checkout', '-q', '-b', 'feature/x');
    fs.writeFileSync(path.join(dir, 'src.js'), 'const k = "AKIAABCDEFGHIJKLMNOP";\n'); // # pragma: allowlist secret
    let r = sh('scripts/check.sh', ['--fast']);
    assert.equal(r.code, 1);
    assert.match(r.out, /src\.js \(added line 1\) — rule 'AWS_ACCESS_KEY_ID'/);
    assert.ok(!r.out.includes('AKIAABCDEFGHIJKLMNOP')); // # pragma: allowlist secret
    // Commit it, then revert the line: added-vs-merge-base no longer contains it.
    fs.writeFileSync(path.join(dir, 'src.js'), 'module.exports = 2;\n');
    r = sh('scripts/check.sh', ['--fast']);
    assert.equal(r.code, 0, r.out);
  });

  test('full mode is also network-free; --deep is the only mode that names npm audit', () => {
    const { sh } = repo();
    const full = sh('scripts/check.sh');
    assert.equal(full.code, 0, full.out);
    assert.ok(!/--> npm audit/.test(full.out));
    // Source-level pin: every non-comment line that invokes an audit sits inside a `$deep -eq 1` block.
    const lines = fs.readFileSync(path.join(SKEL, 'scripts', 'check.sh'), 'utf8').split('\n');
    const invoking = lines.map((l, i) => [l, i]).filter(([l]) => /run (npm|cargo) audit\b/.test(l) && !l.trim().startsWith('#'));
    assert.ok(invoking.length >= 2, 'npm + cargo audit still exist (behind --deep)');
    for (const [l, i] of invoking) {
      const window = lines.slice(Math.max(0, i - 3), i).join('\n');
      assert.match(window, /"\$deep" -eq 1/, `audit invocation not guarded by --deep: ${l}`);
    }
    assert.ok(!lines.some((l) => /\b(curl|wget)\b/.test(l) && !l.trim().startsWith('#')), 'no direct network fetch in check.sh');
  });

  test('commands.lint / commands.typecheck from loop-config.json are honored', () => {
    const { sh } = repo({ commands: { lint: 'npm run lint --silent', typecheck: 'echo typecheck-ran' } });
    const r = sh('scripts/check.sh', ['--fast']);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /--> npm run lint --silent/);
    assert.match(r.out, /typecheck-ran/);
  });
});

describe('scripts/run-tests.sh — commands.*, {base} scoping, flaky quarantine', { skip: !toolsOK }, () => {
  test('commands.test wins over auto-detect; commands.test_changed gets {base} = merge-base and LOOPWRIGHT_BASE', () => {
    const { dir, git, sh } = repo({ commands: { test: 'echo CONFIGURED-TEST && node run.js', test_changed: 'echo CHANGED-BASE={base} ENV=$LOOPWRIGHT_BASE' } });
    const main = git('rev-parse', 'HEAD').trim();
    let r = sh('scripts/run-tests.sh');
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /CONFIGURED-TEST/);
    git('checkout', '-q', '-b', 'feature/y');
    fs.writeFileSync(path.join(dir, 'src.js'), 'module.exports = 3;\n');
    r = sh('scripts/run-tests.sh', ['--changed']);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, new RegExp(`CHANGED-BASE=${main} ENV=${main}`));
    r = sh('scripts/run-tests.sh', ['--changed=' + main.slice(0, 7)]);
    assert.match(r.out, new RegExp(`CHANGED-BASE=${main.slice(0, 7)}`), 'explicit base is passed through');
  });

  test('test-cmd hatch receives --changed <base>', () => {
    const { dir, git, sh } = repo();
    fs.rmSync(path.join(dir, 'package.json'));
    fs.writeFileSync(path.join(dir, '.claude', 'scripts', 'test-cmd'), '#!/usr/bin/env bash\necho "HATCH $*"\n');
    fs.chmodSync(path.join(dir, '.claude', 'scripts', 'test-cmd'), 0o755);
    git('add', '-A'); git('commit', '-q', '-m', 'hatch');
    const main = git('rev-parse', 'HEAD').trim();
    git('checkout', '-q', '-b', 'feature/z');
    fs.writeFileSync(path.join(dir, 'thing.zig'), 'x\n');
    git('add', '-A');
    const r = sh('scripts/run-tests.sh', ['--changed']);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, new RegExp(`HATCH --changed ${main}`));
  });

  test('flaky: quarantined test red then green => PASS + one low/flaky FINDINGS row', () => {
    const { dir, sh } = repo();
    fs.writeFileSync(path.join(dir, '.claude', 'hooks', 'flaky-tests.txt'), 'flaky upload\n');
    fs.writeFileSync(path.join(dir, '.fail-flaky'), '1');
    const r = sh('scripts/run-tests.sh');
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /retrying once/);
    assert.match(r.out, /tests: PASS/);
    const rows = fs.readFileSync(path.join(dir, '.claude', 'FINDINGS.md'), 'utf8').split('\n').filter((l) => /\| low \| flaky \| open \|/.test(l));
    assert.equal(rows.length, 1);
    assert.match(rows[0], /`flaky upload`/);
  });

  test('flaky: quarantined test red on both runs => still PASS (never a gate failure alone), recorded', () => {
    const { dir, sh } = repo();
    fs.writeFileSync(path.join(dir, '.claude', 'hooks', 'flaky-tests.txt'), 'flaky upload\n');
    fs.writeFileSync(path.join(dir, '.fail-flaky'), '2');
    const r = sh('scripts/run-tests.sh');
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /only quarantined tests failed — not a gate failure/);
    assert.match(fs.readFileSync(path.join(dir, '.claude', 'FINDINGS.md'), 'utf8'), /red on both runs/);
  });

  test('flaky: an UNLISTED failure is never retried and fails; an empty quarantine changes nothing', () => {
    const { dir, sh } = repo();
    fs.writeFileSync(path.join(dir, '.claude', 'hooks', 'flaky-tests.txt'), 'flaky upload\n');
    fs.writeFileSync(path.join(dir, '.fail-real'), '');
    let r = sh('scripts/run-tests.sh');
    assert.equal(r.code, 1);
    assert.ok(!/retrying once/.test(r.out));
    assert.match(r.out, /tests: FAIL/);
    fs.rmSync(path.join(dir, '.fail-real'));
    fs.writeFileSync(path.join(dir, '.fail-flaky'), '1');
    fs.writeFileSync(path.join(dir, '.claude', 'hooks', 'flaky-tests.txt'), '# nothing quarantined\n');
    r = sh('scripts/run-tests.sh');
    assert.equal(r.code, 1, 'a red run with an empty quarantine is a real failure');
  });
});

describe('githooks/pre-push + detect-commands', { skip: !toolsOK }, () => {
  test('pr mode: pre-push runs check --fast only (no test run); trunk mode runs tests + check', () => {
    const pr = repo();
    fs.writeFileSync(path.join(pr.dir, '.fail-real'), '');
    let r = pr.sh('githooks/pre-push');
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /delivery.mode=pr: check --fast/);
    assert.ok(!/not ok 1 - real breakage/.test(r.out), 'suite must not run in pr mode');
    const trunk = repo({ delivery: { mode: 'trunk' } });
    fs.writeFileSync(path.join(trunk.dir, '.fail-real'), '');
    r = trunk.sh('githooks/pre-push');
    assert.equal(r.code, 1);
    assert.match(r.out, /tests failed — push blocked/);
  });

  test('detect-commands.sh --write fills only empty commands.* (pnpm + turbo => scoped test_changed with {base})', () => {
    const { dir, sh } = repo();
    fs.writeFileSync(path.join(dir, 'pnpm-lock.yaml'), '');
    fs.writeFileSync(path.join(dir, 'turbo.json'), '{}');
    fs.writeFileSync(path.join(dir, 'tsconfig.json'), '{}');
    const r = sh('scripts/detect-commands.sh', ['--write']);
    assert.equal(r.code, 0, r.out);
    const cfg = JSON.parse(fs.readFileSync(path.join(dir, '.claude', 'hooks', 'loop-config.json'), 'utf8'));
    assert.equal(cfg.commands.test, 'pnpm turbo run test');
    assert.equal(cfg.commands.test_changed, 'pnpm turbo run test --filter=...[{base}]');
    assert.equal(cfg.commands.lint, 'pnpm run lint');
    assert.equal(cfg.commands.typecheck, 'pnpm exec tsc -- --noEmit');
    assert.equal(cfg.delivery.mode, 'pr', 'the rest of the config is preserved');
    // second run: nothing overwritten
    fs.writeFileSync(path.join(dir, 'yarn.lock'), '');
    sh('scripts/detect-commands.sh', ['--write']);
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, '.claude', 'hooks', 'loop-config.json'), 'utf8')).commands.test, 'pnpm turbo run test');
  });
});
