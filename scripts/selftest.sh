#!/usr/bin/env bash
# selftest.sh — reproduces every claim in README.md's "Verified" section. Exit 0 = all hold.
#   1. hook test suites (node --test over the glob; directory mode is unreliable on some builds)
#      — prints the real `# tests N / # fail 0` lines so the README can quote them.
#   2. skeleton CLAUDE.md is <= 60 lines.
#   3. no `{{` placeholder outside assets/skeleton (placeholders belong to the skeleton only).
#   4. new-harness.sh --merge into a temp repo that already has .claude/settings.json (custom
#      hook), a custom command, and a root CLAUDE.md loses nothing of the user's.
set -euo pipefail
here="$(cd "$(dirname "$0")/.." && pwd)"
cd "$here"
fail() { echo "FAIL: $*" >&2; exit 1; }

echo "== 1. hook tests"
out="$(node --test assets/skeleton/dot-claude/hooks/*.test.mjs 2>&1 | grep -E '^# (tests|pass|fail) ' || true)"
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

echo "== 4. --merge keeps everything of the user's"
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
bash scripts/new-harness.sh "$tmp" --merge >"$tmp/merge.log" 2>&1 || { cat "$tmp/merge.log"; fail "--merge exited non-zero"; }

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
bash scripts/new-harness.sh "$tmp" --merge >/dev/null 2>&1 || fail "second --merge failed"
[ "$(grep -c '^## Loopwright loop' "$tmp/CLAUDE.md")" -eq 1 ] || fail "--merge is not idempotent"
[ -f "$tmp/.claude/WORKFLOW.md" ] && [ -f "$tmp/.claude/hooks/guard.mjs" ] || fail "mechanism files missing"
echo "merge: user hook/command/agent/CLAUDE.md all preserved; harness added; idempotent"

echo "== selftest OK"
