// usage.mjs — real token metering from the Claude Code session transcript (G21).
//
// The Stop hook receives `transcript_path` (the session's JSONL). Every assistant
// line carries `message.model` + `message.usage.{input_tokens, output_tokens,
// cache_creation_input_tokens, cache_read_input_tokens}`. We sum those per model
// for the shift and persist them in loop.json `budget.usage`:
//
//   usage: {
//     sessions: { <session_id>: { transcript_path, offset, last_msg_id, by_model:{<model>:{input,output,cache_write,cache_read,requests}} } },
//     partial: bool,        // a transcript grew past MAX_READ_BYTES in one Stop — tail-only, figures are a floor
//     updated_at: <epoch>
//   }
//
// Bounded + incremental: each Stop reads only the bytes appended since the last
// offset (≤ MAX_READ_BYTES); a lost loop.json re-meters from offset 0 (self-healing).
// Fail-open: an unreadable/malformed transcript changes nothing and never throws
// out of meterUsage. USD is computed ONLY from the per-model list-price table in
// loop-config.json (`budget.price_per_mtok_usd`) and is always labeled a
// "list-price estimate" — real bills (discounts, batch, plans) differ.

import { openSync, readSync, closeSync, fstatSync } from 'node:fs';

export const MAX_READ_BYTES = 32 * 1024 * 1024;
const USAGE_KEYS = ['input', 'output', 'cache_write', 'cache_read'];

/** 'opus' | 'sonnet' | 'haiku' | null from a model id ("claude-sonnet-4-6", "claude-opus-5"). */
export function tierOfModel(model) {
  const m = String(model || '').toLowerCase();
  for (const t of ['opus', 'sonnet', 'haiku']) if (m.includes(t)) return t;
  return null;
}

function emptyModel() {
  return { input: 0, output: 0, cache_write: 0, cache_read: 0, requests: 0 };
}

/** Fold one transcript JSONL line into `sess` (mutates). Returns true when it counted. */
function foldLine(line, sess) {
  let j;
  try {
    j = JSON.parse(line);
  } catch {
    return false;
  }
  const msg = j && j.type === 'assistant' && j.message && typeof j.message === 'object' ? j.message : null;
  if (!msg || !msg.usage || typeof msg.usage !== 'object') return false;
  // Streamed content blocks repeat the same message (same id, same usage): count once.
  const id = typeof msg.id === 'string' ? msg.id : null;
  if (id && id === sess.last_msg_id) return false;
  sess.last_msg_id = id;
  const model = typeof msg.model === 'string' && msg.model ? msg.model : 'unknown';
  const u = msg.usage;
  const row = sess.by_model[model] || (sess.by_model[model] = emptyModel());
  row.input += Number(u.input_tokens) || 0;
  row.output += Number(u.output_tokens) || 0;
  row.cache_write += Number(u.cache_creation_input_tokens) || 0;
  row.cache_read += Number(u.cache_read_input_tokens) || 0;
  row.requests += 1;
  return true;
}

/**
 * meterUsage(usage, { transcriptPath, sid, now, maxBytes }) → { usage, read, error }
 * Pure over the previous `usage` object (never mutated) + the transcript file.
 * No transcript path / unreadable file ⇒ the input usage is returned unchanged
 * with `error` set (caller logs, never blocks).
 */
export function meterUsage(prev, { transcriptPath, sid = 'cli', now = 0, maxBytes = MAX_READ_BYTES } = {}) {
  const usage = {
    sessions: { ...((prev && prev.sessions) || {}) },
    partial: !!(prev && prev.partial),
    updated_at: (prev && prev.updated_at) || 0,
  };
  if (!transcriptPath || typeof transcriptPath !== 'string') return { usage, read: 0, error: 'no transcript_path in payload' };
  const old = usage.sessions[sid];
  const sess = {
    transcript_path: transcriptPath,
    offset: old && old.transcript_path === transcriptPath && Number.isFinite(old.offset) ? old.offset : 0,
    last_msg_id: old && old.transcript_path === transcriptPath ? old.last_msg_id || null : null,
    by_model: {},
  };
  if (old && old.transcript_path === transcriptPath && old.by_model && typeof old.by_model === 'object') {
    for (const [m, r] of Object.entries(old.by_model)) sess.by_model[m] = { ...emptyModel(), ...r };
  }
  let fd;
  try {
    fd = openSync(transcriptPath, 'r');
  } catch (e) {
    return { usage, read: 0, error: `transcript unreadable: ${e.code || e.message}` };
  }
  try {
    const size = fstatSync(fd).size;
    if (size < sess.offset) sess.offset = 0; // truncated/rotated — start over
    let start = sess.offset;
    if (size - start > maxBytes) {
      start = size - maxBytes; // tail only — figures become a floor
      usage.partial = true;
    }
    const len = size - start;
    if (len <= 0) {
      usage.sessions[sid] = sess;
      return { usage, read: 0, error: null };
    }
    const buf = Buffer.alloc(len);
    const got = readSync(fd, buf, 0, len, start);
    const text = buf.subarray(0, got).toString('utf8');
    const lastNl = text.lastIndexOf('\n');
    const complete = lastNl === -1 ? '' : text.slice(0, lastNl);
    if (start > sess.offset) {
      // tail-cut: drop the first (partial) line
      const firstNl = complete.indexOf('\n');
      for (const line of (firstNl === -1 ? '' : complete.slice(firstNl + 1)).split('\n')) if (line.trim()) foldLine(line, sess);
    } else {
      for (const line of complete.split('\n')) if (line.trim()) foldLine(line, sess);
    }
    sess.offset = lastNl === -1 ? start : start + Buffer.byteLength(complete, 'utf8') + 1;
    usage.sessions[sid] = sess;
    usage.updated_at = now;
    return { usage, read: got, error: null };
  } catch (e) {
    return { usage, read: 0, error: `transcript read failed: ${e.message}` };
  } finally {
    try {
      closeSync(fd);
    } catch {
      /* ignore */
    }
  }
}

/** Sum across sessions: { by_model, total:{input,output,cache_write,cache_read,requests,all}, metered:bool }. */
export function usageTotals(usage) {
  const by_model = {};
  const total = { ...emptyModel(), all: 0 };
  let metered = false;
  for (const sess of Object.values((usage && usage.sessions) || {})) {
    for (const [m, r] of Object.entries((sess && sess.by_model) || {})) {
      const row = by_model[m] || (by_model[m] = emptyModel());
      for (const k of [...USAGE_KEYS, 'requests']) {
        const v = Number(r[k]) || 0;
        row[k] += v;
        total[k] += v;
      }
      if (row.requests > 0) metered = true;
    }
  }
  total.all = total.input + total.output + total.cache_write + total.cache_read;
  return { by_model, total, metered };
}

/** USD from the per-tier list-price table ($/MTok). Models with no tier are counted
 * but unpriced (returned in `unpriced`). */
export function usageUsd(totals, priceTable) {
  let usd = 0;
  const unpriced = [];
  for (const [model, r] of Object.entries(totals.by_model || {})) {
    const tier = tierOfModel(model);
    const p = tier && priceTable && priceTable[tier];
    if (!p) {
      unpriced.push(model);
      continue;
    }
    usd += (r.input * (p.input || 0) + r.output * (p.output || 0) + r.cache_write * (p.cache_write || 0) + r.cache_read * (p.cache_read || 0)) / 1e6;
  }
  return { usd: Math.round(usd * 100) / 100, unpriced };
}

function fmt(n) {
  return Number(n || 0).toLocaleString('en-US');
}

/** One human line for --status / budgetLine. `maxTokens` 0 = unlimited. */
export function usageLine(usage, priceTable, maxTokens = 0) {
  const t = usageTotals(usage);
  if (!t.metered) return null;
  const { usd, unpriced } = usageUsd(t, priceTable);
  const tiers = Object.entries(t.by_model)
    .map(([m, r]) => `${r.requests} ${tierOfModel(m) || m}`)
    .join(' · ');
  const cap = maxTokens > 0 ? `${fmt(t.total.all)}/${fmt(maxTokens)} tokens` : `${fmt(t.total.all)} tokens`;
  return (
    `usage: ${cap} (${fmt(t.total.input)} in · ${fmt(t.total.output)} out · ${fmt(t.total.cache_read)} cache-read · ${fmt(t.total.cache_write)} cache-write; ${tiers} req)` +
    ` · ~$${usd.toFixed(2)} list-price estimate${unpriced.length ? ` (unpriced: ${unpriced.join(', ')})` : ''}${usage && usage.partial ? ' · PARTIAL (transcript tail only)' : ''}`
  );
}
