#!/usr/bin/env node
// merge-settings.mjs <existing settings.json> <skeleton settings.json>
// Deep-merges the skeleton's harness into an existing Claude Code settings.json and prints
// the result. Used by new-harness.sh --merge. Rules (additive only, nothing of the user's
// is dropped or reordered):
//   hooks.<Event>[]     — append each skeleton entry whose hook commands are not already
//                         present (matched on the command string); user entries stay first.
//   permissions.deny[]  — union (user order first, then new skeleton rules).
//   permissions.allow[] / everything else — the user's value wins, untouched.
//   permissions.defaultMode — kept if the user set one; skeleton's only fills a blank.
// Node stdlib only. Exits 1 (printing nothing) when either file is not valid JSON, so the
// caller never overwrites a settings file with garbage.
import { readFileSync } from 'node:fs';

const [existingPath, skeletonPath] = process.argv.slice(2);
if (!existingPath || !skeletonPath) {
  console.error('usage: merge-settings.mjs <existing settings.json> <skeleton settings.json>');
  process.exit(1);
}
let user, skel;
try {
  user = JSON.parse(readFileSync(existingPath, 'utf8'));
  skel = JSON.parse(readFileSync(skeletonPath, 'utf8'));
} catch (e) {
  console.error(`merge-settings: invalid JSON — ${e.message}`);
  process.exit(1);
}
export function mergeSettings(user, skel) {
  const out = structuredClone(user);
  out.permissions ??= {};
  if (!out.permissions.defaultMode && skel.permissions?.defaultMode) {
    out.permissions.defaultMode = skel.permissions.defaultMode;
  }
  const deny = new Set(out.permissions.deny ?? []);
  for (const d of skel.permissions?.deny ?? []) deny.add(d);
  out.permissions.deny = [...deny];

  out.hooks ??= {};
  const cmds = (entry) => (entry.hooks ?? []).map((h) => h.command ?? '');
  for (const [event, entries] of Object.entries(skel.hooks ?? {})) {
    const have = new Set((out.hooks[event] ?? []).flatMap(cmds));
    out.hooks[event] ??= [];
    for (const entry of entries) {
      if (cmds(entry).every((c) => have.has(c))) continue;
      out.hooks[event].push(entry);
      cmds(entry).forEach((c) => have.add(c));
    }
  }
  return out;
}
process.stdout.write(JSON.stringify(mergeSettings(user, skel), null, 2) + '\n');
