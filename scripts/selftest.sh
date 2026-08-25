#!/usr/bin/env bash
# selftest.sh — reproduces every claim in README.md's "Verified" section. Exit 0 = all hold.
#   1. hook test suites (node --test over the glob; directory mode is unreliable on some builds)
#      — prints the real `# tests N / # fail 0` lines so the README can quote them.
#   2. skeleton CLAUDE.md is <= 60 lines.
#   3. no `{{` placeholder outside assets/skeleton (placeholders belong to the skeleton only).
#   4. new-harness.sh --merge --profile full into a temp repo that already has .claude/settings.json
#      (custom hook), a custom command, and a root CLAUDE.md loses nothing of the user's.
#   5. --merge (default = lite profile) lands exactly assets/skeleton/profiles/lite.txt (+ README,
#      CLAUDE.md section), wires only guard + secret-scan, touches nothing outside .claude/ but the
#      CLAUDE.md section, and every lite script/hook is green with only lite files present.
#   6. --dry-run prints the plan and writes nothing (lite and full).
#   7. a fresh install (default = full) is byte-identical to the skeleton tree; --with loop upgrades
#      a lite install additively.
#   8. standalone (G18): with no loop.json / ledger / FINDINGS.md / loop-state.mjs every shipped
#      script + git hook degrades with an explicit `SKIP:` line and exit 0; run-tests.sh runs the
#      configured commands.test; every agent brief carries one `**Standalone rule**` block.
#   9. G19: a clone whose default branch is master gets delivery.base=master at install; check.sh /
#      run-tests.sh / guard / base-ref.sh honor it; a plain `git rebase origin/master` on a feature branch
#      passes the guard (-i, non-base, on-base blocked); check-gate.sh --ci warns by default and in block
#      mode fails only on FINDINGS rows this branch introduced.
set -euo pipefail
here="$(cd "$(dirname "$0")/.." && pwd)"
cd "$here"
fail() { echo "FAIL: $*" >&2; exit 1; }

echo "== 1. hook tests"
# --test-reporter=tap is pinned: Node's default reporter changed to spec (# -> i) in later
# majors, which silently emptied this grep and turned a green run into "FAIL: hook tests failed".
out="$(node --test --test-reporter=tap assets/skeleton/dot-claude/hooks/*.test.mjs 2>&1 | grep -E '^# (tests|pass|fail) ' || true)"
echo "$out"
echo "$out" | grep -q '^# fail 0$' || fail "hook tests failed"

echo "== 2. skeleton CLAUDE.md line count"
n="$(wc -l < assets/skeleton/dot-claude/CLAUDE.md)"
echo "CLAUDE.md: $n lines"
[ "$n" -le 60 ] || fail "skeleton CLAUDE.md is $n lines (> 60)"

echo "== 3. no {{placeholders}} outside the skeleton"
# Exceptions by design: references/agent-roster.md carries the component-owner *template* the
# scaffolder fills, the generic word {{PLACEHOLDER(S)}} names the syntax itself, and a
# backtick-quoted `{{NAME}}` in prose is a mention, not a token.
leaks="$(grep -rn "{{[A-Z_]\+}}" --include="*.md" --include="*.sh" --include="*.json" --include="*.mjs" --include="*.yml" .   | grep -v "^./assets/skeleton/" | grep -v "^./references/agent-roster.md:" | grep -v "{{PLACEHOLDERS\?}}" | grep -v '`{{' || true)"
[ -z "$leaks" ] || { echo "$leaks"; fail "raw placeholder outside the skeleton"; }
echo "none"

echo "== 4. --merge --profile full keeps everything of the user's"
tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' EXIT
mkdir -p "$tmp/.claude/commands" "$tmp/.claude/agents"
cat > "$tmp/.claude/settings.json" <<'JSON'
{
  "permissions": { "allow": ["Bash(pnpm test:*)"], "deny": ["Bash(rm -rf:*)", "Bash(curl:*)"] },
  "hooks": {
    "PreToolUse": [
      { "matcher": "Bash", "hooks": [ { "type": "command", "command": "node ./my-custom-guard.js" } ] }
    ],
    "PostToolUse": [
      { "matcher": "Edit", "hooks": [ { "type": "command", "command": "prettier --write $FILE" } ] }
    ]
  },
  "customKey": { "keep": true }
}
JSON
printf -- '---\ndescription: my own status\n---\nMINE\n' > "$tmp/.claude/commands/status.md"
printf -- '---\nname: reviewer\n---\nMY REVIEWER\n' > "$tmp/.claude/agents/reviewer.md"
printf -- '# My project\n\nWe use squash merges, no Conventional Commits.\n' > "$tmp/CLAUDE.md"
(cd "$tmp" && git -c core.autocrlf=false init -q && git -c core.autocrlf=false add -A && git -c core.autocrlf=false -c user.name=t -c user.email=t@t commit -qm init)
bash scripts/new-harness.sh "$tmp" --merge --profile full >"$tmp/merge.log" 2>&1 || { cat "$tmp/merge.log"; fail "--merge exited non-zero"; }

s="$tmp/.claude/settings.json"
node -e '
const s = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
const cmds = (ev) => (s.hooks[ev] || []).flatMap(e => e.hooks.map(h => h.command));
const must = (c, m) => { if (!c) { console.error("FAIL: " + m); process.exit(1); } };
must(cmds("PreToolUse")[0] === "node ./my-custom-guard.js", "custom PreToolUse hook lost or reordered");
must(cmds("PreToolUse").some(c => c.includes("guard.mjs")), "harness guard hook not appended");
must(cmds("PostToolUse")[0] === "prettier --write $FILE", "custom PostToolUse hook lost");
must(cmds("Stop").some(c => c.includes("budget-stop.mjs")), "harness Stop hook not added");
must(s.permissions.allow[0] === "Bash(pnpm test:*)", "user allow lost");
must(s.permissions.deny.includes("Bash(curl:*)") && s.permissions.deny.includes("Bash(gh pr merge:*)"), "deny not unioned");
must(s.permissions.deny.filter(d => d === "Bash(rm -rf:*)").length === 1, "deny duplicated");
must(s.customKey && s.customKey.keep === true, "unknown user key dropped");
' "$s"
grep -q '^MINE$' "$tmp/.claude/commands/status.md" || fail "user command overwritten"
[ -f "$tmp/.claude/commands/loopwright-status.md" ] || fail "colliding command not written as loopwright-status.md"
grep -q 'MY REVIEWER' "$tmp/.claude/agents/reviewer.md" || fail "user agent overwritten"
[ -f "$tmp/.claude/agents/loopwright-reviewer.md" ] || fail "colliding agent not written as loopwright-reviewer.md"
[ -f "$tmp/.claude/commands/loop.md" ] || fail "non-colliding command not added"
grep -q 'squash merges' "$tmp/CLAUDE.md" || fail "root CLAUDE.md content lost"
grep -q '^## Loopwright loop' "$tmp/CLAUDE.md" || fail "loop section not appended to root CLAUDE.md"
[ ! -f "$tmp/.claude/CLAUDE.md" ] || fail "second constitution written to .claude/CLAUDE.md"
sec="$(awk '/^## Loopwright loop/{f=1} f' "$tmp/CLAUDE.md" | grep -c . )"
[ "$sec" -le 12 ] || fail "appended section is $sec lines (> 12)"
bash scripts/new-harness.sh "$tmp" --merge --profile full >/dev/null 2>&1 || fail "second --merge failed"
[ "$(grep -c '^## Loopwright loop' "$tmp/CLAUDE.md")" -eq 1 ] || fail "--merge is not idempotent"
[ -f "$tmp/.claude/WORKFLOW.md" ] && [ -f "$tmp/.claude/hooks/guard.mjs" ] || fail "mechanism files missing"
[ -f "$tmp/.github/workflows/loopwright-gate.yml" ] || fail "--profile full did not install the CI workflow"
echo "merge: user hook/command/agent/CLAUDE.md all preserved; harness added; idempotent"

echo "== 5. --merge default = lite profile"
lite="$(mktemp -d)"; trap 'rm -rf "$tmp" "$lite" "$lite".*.log' EXIT
mkdir -p "$lite/.github/workflows" "$lite/fixtures"
printf 'node_modules\n' > "$lite/.gitignore"
printf 'name: mine\n' > "$lite/.github/workflows/ci.yml"
printf 'DB_PASSWORD="hunter2hunter2hunter2hunter2"\n' > "$lite/.env"
printf 'token = "AKIAIOSFODNN7EXAMPLE0000"\n' > "$lite/fixtures/aws.txt"
printf 'SECRET_KEY="0123456789abcdef0123456789abcdef"\n' > "$lite/config.py"
printf '# Mine\n\nrebase merges only.\n' > "$lite/CLAUDE.md"
(cd "$lite" && git -c core.autocrlf=false init -q && git -c core.autocrlf=false add -A && git -c core.autocrlf=false -c user.name=t -c user.email=t@t commit -qm init)
before="$(cd "$lite" && git status --porcelain | sort)"
bash scripts/new-harness.sh "$lite" --merge >"$lite.lite.log" 2>&1 || { cat "$lite.lite.log"; fail "lite --merge exited non-zero"; }
# every manifest entry exists in the skeleton and landed; nothing else landed
while IFS= read -r rel; do
  [ -f "assets/skeleton/dot-claude/$rel" ] || fail "lite.txt names a file the skeleton lacks: $rel"
  [ -f "$lite/.claude/$rel" ] || fail "lite install missing $rel"
done < <(grep -vE '^[[:space:]]*(#|$)' assets/skeleton/profiles/lite.txt)
want="$( { grep -vE '^[[:space:]]*(#|$)' assets/skeleton/profiles/lite.txt; echo README.md; } | sort)"
got="$(cd "$lite/.claude" && find . -type f | sed 's|^\./||' | sort)"
[ "$want" = "$got" ] || { diff <(echo "$want") <(echo "$got"); fail "lite footprint differs from lite.txt (+ README.md)"; }
for f in WORKFLOW.md FINDINGS.md STATE.md TASKS.md ledger/events.jsonl hooks/workflow-state.mjs hooks/budget-stop.mjs hooks/loop-state.mjs commands/loop.md githooks/pre-push .gitignore; do
  [ ! -e "$lite/.claude/$f" ] || fail "lite must not ship $f"
done
node -e '
const s = JSON.parse(require("fs").readFileSync(process.argv[1], "utf8"));
const cmds = Object.values(s.hooks).flat().flatMap(e => e.hooks.map(h => h.command)).map(c => c.match(/hooks\/([\w.-]+)/)[1]).sort();
if (cmds.join(",") !== "guard.mjs,secret-scan.mjs") { console.error("FAIL: lite wired " + cmds.join(",")); process.exit(1); }
if (!s.permissions.deny.includes("Bash(gh pr merge:*)")) { console.error("FAIL: lite lost the deny list"); process.exit(1); }
' "$lite/.claude/settings.json"
grep -q '^## Loopwright (lite)' "$lite/CLAUDE.md" || fail "lite section not appended to root CLAUDE.md"
grep -q 'rebase merges only' "$lite/CLAUDE.md" || fail "root CLAUDE.md content lost (lite)"
[ ! -f "$lite/.claude/CLAUDE.md" ] || fail "lite wrote a second constitution"
[ "$(awk '/^## Loopwright \(lite\)/{f=1} f' "$lite/CLAUDE.md" | grep -c .)" -le 8 ] || fail "lite section > 8 lines"
[ "$(cat "$lite/.gitignore")" = "node_modules" ] || fail "lite --merge touched the root .gitignore"
[ "$(ls "$lite/.github/workflows")" = "ci.yml" ] || fail "lite --merge touched .github/workflows"
[ -z "$(git -C "$lite" config core.hooksPath || true)" ] || fail "lite --merge set core.hooksPath"
after="$(cd "$lite" && git status --porcelain | sort)"
[ "$after" = "$(printf ' M CLAUDE.md\n?? .claude/')" ] || { echo "$after"; fail "lite --merge touched more than CLAUDE.md + .claude/"; }
# coherent with only lite files present (brownfield .env + fixture + secret-shaped config):
( cd "$lite" && bash .claude/scripts/check.sh --fast >"$lite.check.log" 2>&1 ) || { cat "$lite.check.log"; fail "lite check.sh --fast red"; }
( cd "$lite" && bash .claude/scripts/run-tests.sh --changed >"$lite.tests.log" 2>&1 ) || { cat "$lite.tests.log"; fail "lite run-tests.sh red"; }
( cd "$lite" && node .claude/hooks/guard.mjs --selftest >/dev/null ) || fail "lite guard selftest red"
( cd "$lite" && git -c core.autocrlf=false add -A && bash .claude/githooks/pre-commit >"$lite.pc.log" 2>&1 ) || { cat "$lite.pc.log"; fail "lite pre-commit red on the install commit"; }
( cd "$lite" && echo '{"tool_name":"Bash","tool_input":{"command":"git push origin main"}}' | node .claude/hooks/guard.mjs >/dev/null 2>&1 ) && fail "lite guard let a push to main through"
( cd "$lite" && node .claude/hooks/flaky.mjs --record "x" some.test 2>&1 | grep -q 'not recorded' ) || fail "flaky.mjs must skip explicitly without FINDINGS.md"
bash scripts/new-harness.sh "$lite" --merge >/dev/null 2>&1 || fail "second lite --merge failed"
[ "$(grep -c '^## Loopwright' "$lite/CLAUDE.md")" -eq 1 ] || fail "lite --merge is not idempotent"
echo "lite: $(echo "$got" | grep -c .) files, hooks wired: guard.mjs + secret-scan.mjs; nothing outside .claude/ but the CLAUDE.md section; check/tests/guard/pre-commit green"

# configured test command runs (commands.test in loop-config.json), even with no loop runtime:
( cd "$lite" && node -e 'const f=".claude/hooks/loop-config.json";const c=JSON.parse(require("fs").readFileSync(f,"utf8"));c.commands=Object.assign(c.commands||{},{test:"echo CONFIGURED-TEST-RAN"});require("fs").writeFileSync(f,JSON.stringify(c,null,2)+"\n")' \
  && bash .claude/scripts/run-tests.sh >"$lite.cfg.log" 2>&1 && grep -q '^CONFIGURED-TEST-RAN$' "$lite.cfg.log" && grep -q '^tests: PASS$' "$lite.cfg.log" ) || { cat "$lite.cfg.log"; fail "lite run-tests.sh did not run commands.test"; }
[ ! -f "$lite/.claude/loop.json" ] || fail "lite probe ran with a loop.json present"
echo "lite: commands.test honored without loop.json"

echo "== 6. --dry-run writes nothing"
dry="$(mktemp -d)"; trap 'rm -rf "$tmp" "$lite" "$lite".*.log "$dry"' EXIT
(cd "$dry" && git -c core.autocrlf=false init -q && echo x > x.txt && git -c core.autocrlf=false add -A && git -c core.autocrlf=false -c user.name=t -c user.email=t@t commit -qm init)
out="$(bash scripts/new-harness.sh "$dry" --merge --dry-run 2>&1)" || fail "lite --dry-run exited non-zero"
echo "$out" | grep -q '^plan: mode=merge profile=lite' || fail "dry-run plan header missing"
echo "$out" | grep -q 'hooks wired in settings.json: PreToolUse(Bash) guard.mjs, PostToolUse(Edit|Write|MultiEdit) secret-scan.mjs' || fail "dry-run did not list the lite hooks"
echo "$out" | grep -q '^dry-run: nothing written' || fail "dry-run footer missing"
out="$(bash scripts/new-harness.sh "$dry" --profile full --dry-run 2>&1)" || fail "full --dry-run exited non-zero"
echo "$out" | grep -q 'loopwright-gate.yml' && echo "$out" | grep -q 'append .*loop.json' || fail "full dry-run did not list the outside-.claude paths"
[ ! -e "$dry/.claude" ] && [ ! -e "$dry/.github" ] && [ ! -e "$dry/.gitignore" ] && [ ! -e "$dry/CLAUDE.md" ] || fail "--dry-run wrote something"
[ -z "$(cd "$dry" && git status --porcelain)" ] || fail "--dry-run dirtied the repo"
echo "dry-run: plan printed (lite + full); working tree untouched"

echo "== 7. fresh install = full skeleton; --with loop upgrades lite additively"
bash scripts/new-harness.sh "$dry" >/dev/null 2>&1 || fail "fresh install failed"
diff <(cd assets/skeleton/dot-claude && find . -type f | sort) <(cd "$dry/.claude" && find . -type f | sort) || fail "fresh install is not the whole skeleton"
cmp -s assets/skeleton/dot-claude/settings.json "$dry/.claude/settings.json" || fail "fresh full settings.json not verbatim"
[ -f "$dry/.github/workflows/loopwright-gate.yml" ] && grep -qx '.claude/loop.json' "$dry/.gitignore" || fail "fresh full install missing CI workflow / root .gitignore lines"
bash scripts/new-harness.sh "$lite" --merge --with loop >"$lite.up.log" 2>&1 || { cat "$lite.up.log"; fail "--with loop upgrade failed"; }
[ -f "$lite/.claude/WORKFLOW.md" ] && [ -f "$lite/.claude/FINDINGS.md" ] && [ -f "$lite/.claude/hooks/loop-state.mjs" ] && [ -f "$lite/.claude/.gitignore" ] || fail "--with loop did not add the loop runtime"
[ ! -f "$lite/.claude/githooks/pre-push" ] || fail "--with loop added githooks without being asked"
[ "$(ls "$lite/.github/workflows")" = "ci.yml" ] || fail "--with loop touched .github/workflows"
grep -qx '.claude/loop.json' "$lite/.gitignore" && grep -qx 'node_modules' "$lite/.gitignore" || fail "--with loop must append (not replace) the root .gitignore"
grep -q 'budget-stop.mjs' "$lite/.claude/settings.json" || fail "--with loop did not wire the loop hooks"
[ "$(grep -c '^## Loopwright' "$lite/CLAUDE.md")" -eq 1 ] || fail "upgrade appended a second section"
echo "fresh: byte-identical to the skeleton; --with loop: loop runtime + hooks added, githooks/.github untouched, .gitignore appended"

echo "== 8. standalone: scripts + git hooks degrade with SKIP, never fail; briefs carry the rule"
sa="$(mktemp -d)"; trap 'rm -rf "$tmp" "$lite" "$lite".*.log "$dry" "$sa"' EXIT
mkdir -p "$sa/.claude/hooks" "$sa/.claude/scripts" "$sa/.claude/githooks"
cp assets/skeleton/dot-claude/hooks/secret-patterns.txt "$sa/.claude/hooks/"
cp assets/skeleton/dot-claude/scripts/{check.sh,check-gate.sh,run-tests.sh,pr-evidence.sh} "$sa/.claude/scripts/"
cp assets/skeleton/dot-claude/githooks/{pre-commit,pre-push} "$sa/.claude/githooks/"
printf 'x = 1\n' > "$sa/app.txt"; printf '#!/usr/bin/env bash\necho "STANDALONE-TEST-CMD $*"\n' > "$sa/.claude/scripts/test-cmd"; chmod +x "$sa/.claude/scripts/test-cmd"
(cd "$sa" && git -c core.autocrlf=false init -q && git -c core.autocrlf=false add -A && git -c core.autocrlf=false -c user.name=t -c user.email=t@t commit -qm init && printf 'y = 2\n' >> app.txt && git -c core.autocrlf=false add app.txt)
# no loop-config.json, no secret-scan.mjs, no flaky.mjs, no ledger/, no FINDINGS.md, no loop.json:
for probe in "scripts/check.sh --fast" "scripts/check-gate.sh" "scripts/pr-evidence.sh --print" "githooks/pre-commit" "githooks/pre-push"; do
  ( cd "$sa" && PATH="$(dirname "$(command -v git)"):$(dirname "$(command -v node)"):/usr/bin:/bin" bash .claude/$probe >"$sa.log" 2>&1 ) || { cat "$sa.log"; fail "standalone $probe exited non-zero"; }
  grep -q 'SKIP' "$sa.log" || { cat "$sa.log"; fail "standalone $probe was silent about a missing dependency"; }
done
( cd "$sa" && bash .claude/scripts/run-tests.sh --changed >"$sa.log" 2>&1 ) && grep -q 'SKIP: .claude/hooks/loop-config.json absent' "$sa.log" && grep -q '^STANDALONE-TEST-CMD --changed ' "$sa.log" && grep -q '^tests: PASS$' "$sa.log" || { cat "$sa.log"; fail "standalone run-tests.sh --changed"; }
( cd "$sa" && rm .claude/hooks/secret-patterns.txt && bash .claude/githooks/pre-commit >/dev/null 2>&1 ) && fail "pre-commit must still block when secret-patterns.txt is missing (real problem, not SKIP)"
for b in assets/skeleton/dot-claude/agents/*.md; do
  n="$(grep -c '^\*\*Standalone rule\*\* (`test -f .claude/loop.json` fails' "$b")"
  [ "$n" -eq 1 ] || fail "$b: expected exactly one **Standalone rule** block (found $n)"
  [ "$(awk '/^\*\*Standalone rule\*\*/{f=1} f&&/^[[:space:]]*$/{exit} f' "$b" | wc -l)" -le 4 ] || fail "$b: Standalone rule block > 4 lines"
done
grep -q '^## Standalone rule' references/agent-roster.md || fail "canonical Standalone rule missing from references/agent-roster.md"
echo "standalone: check/check-gate/pr-evidence/pre-commit/pre-push/run-tests all SKIP + exit 0; pattern file still fail-closed; 7 briefs carry the rule"

echo "== 9. G19: base branch detected + honored; plain rebase allowed; CI findings gate scoped to the branch"
g19="$(mktemp -d)"; trap 'rm -rf "$tmp" "$lite" "$lite".*.log "$dry" "$sa" "$g19"' EXIT
G="git -c core.autocrlf=false -c user.name=t -c user.email=t@t"
$G init -q --bare -b master "$g19/remote.git"
$G clone -q "$g19/remote.git" "$g19/wt" 2>/dev/null
( cd "$g19/wt" && $G checkout -q -b master && echo a > a.txt && $G add a.txt && $G commit -qm a && $G push -q origin master && $G remote set-head origin master )
bash scripts/new-harness.sh "$g19/wt" >"$g19.install.log" 2>&1 || { cat "$g19.install.log"; fail "g19 fresh install failed"; }
[ "$(cd "$g19/wt" && bash .claude/scripts/base-ref.sh --name)" = "master" ] || fail "base-ref.sh --name != master"
grep -q '"base": "master"' "$g19/wt/.claude/hooks/loop-config.json" || fail "detect-commands did not write delivery.base=master"
[ "$(cd "$g19/wt" && LOOPWRIGHT_BASE_BRANCH=develop bash .claude/scripts/base-ref.sh --name)" = "develop" ] || fail "LOOPWRIGHT_BASE_BRANCH override ignored"
( cd "$g19/wt" && $G add -A && $G commit -qm harness && $G push -q origin master \
  && $G checkout -q -b feature/x && echo b1 > b1.txt && $G add b1.txt && $G commit -qm b1 && echo b2 > b2.txt && $G add b2.txt && $G commit -qm b2 )
changed="$(cd "$g19/wt" && bash .claude/scripts/check.sh --print-changed 2>/dev/null | tr '\n' ' ')"
case "$changed" in *b1.txt*b2.txt*) ;; *) echo "changed=$changed"; fail "check.sh did not diff against merge-base with master (HEAD~1 would drop b1.txt)";; esac
( cd "$g19/wt" && bash .claude/scripts/run-tests.sh --changed 2>&1 | grep -q 'HEAD~1' ) && fail "run-tests.sh fell back to HEAD~1 with a master base present"
guard() { ( cd "$g19/wt" && echo "{\"tool_name\":\"Bash\",\"tool_input\":{\"command\":\"$1\"}}" | LOOPWRIGHT_PROJECT_DIR="$g19/wt" node .claude/hooks/guard.mjs >/dev/null 2>&1 ); }
guard "git rebase origin/master" || fail "guard blocked a plain rebase onto the base from a feature branch"
guard "git rebase --continue" || fail "guard blocked git rebase --continue"
guard "git rebase origin/main" && fail "guard allowed a rebase onto a non-base branch (base is master)"
guard "git rebase -i origin/master" && fail "guard allowed an interactive rebase"
guard "git push origin master" && fail "guard allowed a push to master (delivery.base)"
( cd "$g19/wt" && $G fetch -q origin && GIT_EDITOR=true $G rebase -q origin/master >/dev/null 2>&1 ) || fail "a real non-interactive rebase onto origin/master failed"
( cd "$g19/wt" && $G checkout -q master ) && { guard "git rebase origin/master" && fail "guard allowed a rebase while ON master"; }
# CI findings gate: an open high row from master must not fail the feature branch's PR.
row() { printf '| %s | high | security | %s | — | %s | reviewer |\n' "$1" "$2" "$3"; }
( cd "$g19/wt" && row F-20260101-aaaa open — >> .claude/FINDINGS.md && $G add .claude/FINDINGS.md && $G commit -qm 'theirs' && $G push -q origin master \
  && $G checkout -q feature/x && $G rebase -q origin/master >/dev/null 2>&1 && row F-20260102-bbbb open — >> .claude/FINDINGS.md && $G add .claude/FINDINGS.md && $G commit -qm 'mine' )
( cd "$g19/wt" && bash .claude/scripts/check-gate.sh >/dev/null 2>&1 ) && fail "local milestone gate must still fail on any open high row"
( cd "$g19/wt" && bash .claude/scripts/check-gate.sh --ci >"$g19.ci.log" 2>&1 ) || { cat "$g19.ci.log"; fail "check-gate.sh --ci (default warn) failed the PR"; }
grep -q '^::warning' "$g19.ci.log" || fail "warn mode did not annotate"
( cd "$g19/wt" && LOOPWRIGHT_CI_GATE=block bash .claude/scripts/check-gate.sh --ci >"$g19.ci.log" 2>&1 ) && fail "block mode passed with an open row introduced on this branch"
grep -q '^::error.*F-20260102-bbbb' "$g19.ci.log" || { cat "$g19.ci.log"; fail "block mode did not flag this branch's row"; }
grep -q '^::error.*F-20260101-aaaa' "$g19.ci.log" && fail "block mode failed the PR on a row inherited from master"
( cd "$g19/wt" && sed -i 's/| F-20260102-bbbb | high | security | open | — | — |/| F-20260102-bbbb | high | security | verified | fixed | reviewer · npm test |/' .claude/FINDINGS.md && $G add .claude/FINDINGS.md && $G commit -qm 'resolve mine' \
  && LOOPWRIGHT_CI_GATE=block bash .claude/scripts/check-gate.sh --ci >"$g19.ci.log" 2>&1 ) || { cat "$g19.ci.log"; fail "block mode failed the PR although this branch's own row is resolved"; }
grep -q '^::warning.*F-20260101-aaaa' "$g19.ci.log" || fail "inherited row not surfaced as a warning"
echo "g19: base=master detected + honored (check/run-tests/guard/base-ref override); rebase onto base allowed, -i / non-base / on-base blocked; CI gate warn by default, block scoped to this branch's rows"

echo "== 10. G20/G21: commands <= 6KB; gh is spawned only from pr-approval.mjs; Stop hook meters usage"
for f in assets/skeleton/dot-claude/commands/*.md; do
  n="$(wc -c < "$f")"; [ "$n" -le 6144 ] || fail "$f is $n bytes (> 6KB)"
done
echo "commands: all <= 6KB"
bad="$(grep -l "'pr', 'view'" assets/skeleton/dot-claude/hooks/*.mjs | grep -v "\.test\.mjs$" || true)"
[ "$bad" = "assets/skeleton/dot-claude/hooks/pr-approval.mjs" ] || fail "gh spawned outside pr-approval.mjs: $bad"
grep -q "transcript_path" assets/skeleton/dot-claude/hooks/budget-stop.mjs || fail "budget-stop does not read transcript_path"
grep -q '"max_tokens_per_shift"' assets/skeleton/dot-claude/hooks/loop-config.json || fail "loop-config lacks max_tokens_per_shift"
echo "gh: only pr-approval.mjs · usage metering: wired"

echo "== selftest OK"
