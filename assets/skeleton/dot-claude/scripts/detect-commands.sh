#!/usr/bin/env bash
# G8: detect the repo's test/lint/typecheck commands and (with --write) fill the EMPTY
# `commands.*` keys of .claude/hooks/loop-config.json. Never overwrites a non-empty value
# unless --force. Prints what it found either way. Run by scripts/new-harness.sh at install
# and by /adopt; re-run any time the toolchain changes.
#
# Detection: package.json + lockfile -> pnpm|yarn|bun|npm; turbo.json / nx.json -> a
# changed-package `test_changed` using {base} (the merge-base commit, substituted by
# run-tests.sh); scripts.lint / scripts.typecheck (or tsconfig.json -> tsc --noEmit);
# Cargo.toml -> cargo test; go.mod -> go test ./...; pytest markers -> pytest.
# Several stacks in one repo are joined with ` && `.
root="${CLAUDE_PROJECT_DIR:-$(git rev-parse --show-toplevel 2>/dev/null || pwd)}"
cd "$root" || { echo "cannot resolve project root" >&2; exit 1; }
set -uo pipefail
write=0; force=0
for a in "$@"; do case "$a" in --write) write=1 ;; --force) force=1 ;; esac; done

test_cmd=""; changed_cmd=""; lint_cmd=""; type_cmd=""
join(){ [ -n "$1" ] && printf '%s && %s' "$1" "$2" || printf '%s' "$2"; }

if [ -f package.json ]; then
  pm="npm"
  [ -f pnpm-lock.yaml ] && pm="pnpm"
  [ -f yarn.lock ] && pm="yarn"
  { [ -f bun.lockb ] || [ -f bun.lock ]; } && pm="bun"
  has(){ command -v node >/dev/null 2>&1 && node -e "const p=require('./package.json');process.exit(p.scripts&&p.scripts['$1']?0:1)" 2>/dev/null; }
  if [ -f turbo.json ]; then
    test_cmd="$pm turbo run test"
    changed_cmd="$pm turbo run test --filter=...[{base}]"
  elif [ -f nx.json ]; then
    test_cmd="$pm nx run-many -t test"
    changed_cmd="$pm nx affected -t test --base={base}"
  elif has test; then
    test_cmd="$pm test"
  fi
  has lint && lint_cmd="$pm run lint"
  if has typecheck; then type_cmd="$pm run typecheck"
  elif [ -f tsconfig.json ]; then
    case "$pm" in yarn) type_cmd="yarn tsc --noEmit" ;; bun) type_cmd="bunx tsc --noEmit" ;; *) type_cmd="$pm exec tsc -- --noEmit" ;; esac
  fi
fi
[ -f Cargo.toml ] && test_cmd="$(join "$test_cmd" "cargo test --all")"
[ -f go.mod ] && test_cmd="$(join "$test_cmd" "go test ./...")"
if [ -f pytest.ini ] || [ -f pyproject.toml ] || [ -f setup.py ] || [ -d tests ]; then
  command -v pytest >/dev/null 2>&1 && test_cmd="$(join "$test_cmd" "pytest")"
fi

echo "detect-commands:"
echo "  test:         ${test_cmd:-(auto)}"
echo "  test_changed: ${changed_cmd:-(auto — per-toolchain scoping in run-tests.sh)}"
echo "  lint:         ${lint_cmd:-(auto)}"
echo "  typecheck:    ${type_cmd:-(none)}"

[ "$write" -eq 1 ] || exit 0
cfg=".claude/hooks/loop-config.json"
[ -f "$cfg" ] || { echo "detect-commands: $cfg missing — nothing written" >&2; exit 1; }
command -v node >/dev/null 2>&1 || { echo "detect-commands: node missing — edit $cfg commands.* by hand" >&2; exit 1; }
T="$test_cmd" C="$changed_cmd" L="$lint_cmd" Y="$type_cmd" FORCE="$force" node -e '
const fs = require("fs"); const f = process.argv[1];
const cfg = JSON.parse(fs.readFileSync(f, "utf8"));
cfg.commands = cfg.commands && typeof cfg.commands === "object" ? cfg.commands : {};
const det = { test: process.env.T, test_changed: process.env.C, lint: process.env.L, typecheck: process.env.Y };
const changed = [];
for (const [k, v] of Object.entries(det)) {
  if (!v) continue;
  if (cfg.commands[k] && process.env.FORCE !== "1") continue;
  cfg.commands[k] = v; changed.push(k);
}
if (changed.length) fs.writeFileSync(f, JSON.stringify(cfg, null, 2) + "\n");
console.log(changed.length ? `detect-commands: wrote commands.{${changed.join(",")}} to ${f}` : "detect-commands: nothing to write (already set — use --force to overwrite)");
' "$cfg"
