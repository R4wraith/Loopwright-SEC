// pr-approval.mjs — the ONE place the harness talks to GitHub (G3/G20).
//
// In delivery.mode=pr a GitHub PR approval is the milestone-gate approval. The lookup
// (`gh pr view --json …`) is a network call, so it is NEVER made per turn: budget-stop
// consults it only while a milestone gate is pending, and loop-state --end-shift
// refreshes it once at the shift boundary. The result is cached in loop.json
// `pr_approval_cache` with a timestamp; within `milestone.pr_check_ttl_sec` every
// caller reads the cache instead of spawning gh. A local `--approve` token always
// works offline. LOOPWRIGHT_GH_BIN: `off` disables the lookup; a JSON array
// (["node","fake.mjs"]) or a bare command replaces `gh` (tests — never network).

import { spawnSync } from 'node:child_process';

export function ghCommand(env = process.env) {
  const raw = env.LOOPWRIGHT_GH_BIN;
  if (raw === 'off') return null;
  if (!raw) return ['gh'];
  if (raw.trim().startsWith('[')) {
    try {
      const arr = JSON.parse(raw);
      if (Array.isArray(arr) && arr.length && arr.every((x) => typeof x === 'string')) return arr;
    } catch {
      /* fall through */
    }
  }
  return [raw];
}

/** {approved, login, head, number, url, decision} or {approved:false, error} — never throws. */
export function prApproval({ cwd, env = process.env } = {}) {
  const cmd = ghCommand(env);
  if (!cmd) return { approved: false, error: 'gh lookup disabled (LOOPWRIGHT_GH_BIN=off)' };
  const r = spawnSync(cmd[0], [...cmd.slice(1), 'pr', 'view', '--json', 'number,url,reviewDecision,headRefOid,reviews'], {
    cwd,
    encoding: 'utf8',
    env,
    timeout: 15000,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  if (r.error) return { approved: false, error: `${cmd[0]} not runnable (${r.error.code || r.error.message}) — approve locally with --approve` };
  if (r.status !== 0) return { approved: false, error: `gh pr view failed: ${(r.stderr || '').trim().split('\n')[0] || `exit ${r.status}`}` };
  let j;
  try {
    j = JSON.parse(r.stdout);
  } catch {
    return { approved: false, error: 'gh pr view returned non-JSON' };
  }
  const approved = j.reviewDecision === 'APPROVED';
  const last = Array.isArray(j.reviews) ? [...j.reviews].reverse().find((v) => v && v.state === 'APPROVED') : null;
  return {
    approved,
    login: (last && last.author && last.author.login) || null,
    head: j.headRefOid || null,
    number: j.number ?? null,
    url: j.url || null,
    decision: j.reviewDecision || null,
  };
}

/** Cache-through lookup. Returns { look, state, fromCache }. `state.pr_approval_cache`
 * = { checked_at, ...look }. A cache younger than ttlSec is served without spawning. */
export function prApprovalCached(state, { now, ttlSec = 600, cwd, env = process.env, force = false } = {}) {
  const c = state && state.pr_approval_cache;
  if (!force && c && Number.isFinite(c.checked_at) && now - c.checked_at < ttlSec) {
    const { checked_at, ...look } = c;
    return { look, state, fromCache: true, age: now - checked_at };
  }
  const look = prApproval({ cwd, env });
  return { look, state: { ...state, pr_approval_cache: { checked_at: now, ...look } }, fromCache: false, age: 0 };
}

/** One line for --status: "pr: #42 APPROVED @deadbeef (checked 12s ago)" / "pr: not checked yet". */
export function prCacheLine(state, now) {
  const c = state && state.pr_approval_cache;
  if (!c || !Number.isFinite(c.checked_at)) return 'pr: not checked yet (checked only at a pending gate / --end-shift, never per turn)';
  const age = `${Math.max(0, now - c.checked_at)}s ago`;
  if (c.error) return `pr: unknown — ${c.error} (checked ${age})`;
  return `pr: #${c.number ?? '?'} ${c.decision || 'no decision'}${c.head ? ` @${String(c.head).slice(0, 10)}` : ''}${c.login ? ` by ${c.login}` : ''} (checked ${age})`;
}
