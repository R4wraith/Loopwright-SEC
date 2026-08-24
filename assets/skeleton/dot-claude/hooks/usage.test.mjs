// usage.test.mjs — G21 real metering from a fixture Claude Code transcript (JSONL).
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, appendFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { meterUsage, usageTotals, usageUsd, usageLine, tierOfModel, MAX_READ_BYTES } from './usage.mjs';
import { DEFAULT_CONFIG } from './loop-state.mjs';

const PRICES = DEFAULT_CONFIG.budget.price_per_mtok_usd;

function tmpDir() {
  return mkdtempSync(path.join(tmpdir(), 'v3-usage-'));
}

function line(obj) {
  return JSON.stringify(obj) + '\n';
}

function assistant(id, model, usage) {
  return line({ type: 'assistant', uuid: `u-${id}`, message: { id, model, role: 'assistant', usage, content: [{ type: 'text', text: 'x' }] } });
}

/** A realistic fixture: user turn, a streamed assistant message repeated over two
 * content blocks (same id/usage), a tool result, a second assistant turn on another
 * model, a progress line, and one malformed line. */
export function fixtureTranscript() {
  return (
    line({ type: 'user', message: { role: 'user', content: 'hi' } }) +
    assistant('msg_1', 'claude-sonnet-4-6', { input_tokens: 1000, output_tokens: 200, cache_creation_input_tokens: 5000, cache_read_input_tokens: 20000 }) +
    assistant('msg_1', 'claude-sonnet-4-6', { input_tokens: 1000, output_tokens: 200, cache_creation_input_tokens: 5000, cache_read_input_tokens: 20000 }) +
    line({ type: 'user', message: { role: 'user', content: [{ type: 'tool_result', content: 'ok' }] } }) +
    line({ type: 'progress', data: {} }) +
    '{ this is not json\n' +
    assistant('msg_2', 'claude-opus-4-6', { input_tokens: 10, output_tokens: 3000, cache_creation_input_tokens: 0, cache_read_input_tokens: 40000 })
  );
}

test('tierOfModel maps model ids to price tiers; unknown => null', () => {
  assert.equal(tierOfModel('claude-sonnet-4-6'), 'sonnet');
  assert.equal(tierOfModel('claude-opus-5'), 'opus');
  assert.equal(tierOfModel('claude-haiku-4-5'), 'haiku');
  assert.equal(tierOfModel('gpt-x'), null);
  assert.equal(tierOfModel(undefined), null);
});

test('meterUsage sums per model, counts a streamed message once, skips non-assistant + malformed lines', () => {
  const dir = tmpDir();
  try {
    const tp = path.join(dir, 't.jsonl');
    writeFileSync(tp, fixtureTranscript(), 'utf8');
    const { usage, error } = meterUsage(undefined, { transcriptPath: tp, sid: 'S1', now: 100 });
    assert.equal(error, null);
    const s = usage.sessions.S1;
    assert.equal(s.transcript_path, tp);
    assert.deepEqual(s.by_model['claude-sonnet-4-6'], { input: 1000, output: 200, cache_write: 5000, cache_read: 20000, requests: 1 });
    assert.deepEqual(s.by_model['claude-opus-4-6'], { input: 10, output: 3000, cache_write: 0, cache_read: 40000, requests: 1 });
    assert.equal(s.offset, Buffer.byteLength(fixtureTranscript(), 'utf8'), 'offset advanced to the end of the last complete line');
    assert.equal(usage.updated_at, 100);
    const t = usageTotals(usage);
    assert.equal(t.metered, true);
    assert.equal(t.total.all, 1000 + 200 + 5000 + 20000 + 10 + 3000 + 40000);
    // list-price: sonnet 1000*3 + 200*15 + 5000*3.75 + 20000*0.3 = 3000+3000+18750+6000 = 30750 µ$ ; opus 10*5+3000*25+40000*0.5 = 50+75000+20000 = 95050 µ$
    assert.equal(usageUsd(t, PRICES).usd, Math.round((30750 + 95050) / 1e6 * 100) / 100);
    assert.deepEqual(usageUsd(t, PRICES).unpriced, []);
    const l = usageLine(usage, PRICES, 0);
    assert.match(l, /^usage: 69,210 tokens \(1,010 in · 3,200 out · 60,000 cache-read · 5,000 cache-write; 1 sonnet · 1 opus req\) · ~\$0\.13 list-price estimate$/);
    assert.match(usageLine(usage, PRICES, 100000), /69,210\/100,000 tokens/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('meterUsage is incremental: a second call reads only appended bytes; a partial trailing line waits for its newline', () => {
  const dir = tmpDir();
  try {
    const tp = path.join(dir, 't.jsonl');
    writeFileSync(tp, fixtureTranscript(), 'utf8');
    const first = meterUsage(undefined, { transcriptPath: tp, sid: 'S1', now: 1 });
    const half = assistant('msg_3', 'claude-haiku-4-5', { input_tokens: 7, output_tokens: 8 });
    appendFileSync(tp, half.slice(0, 20), 'utf8'); // partial line, no newline yet
    const second = meterUsage(first.usage, { transcriptPath: tp, sid: 'S1', now: 2 });
    assert.equal(second.usage.sessions.S1.offset, first.usage.sessions.S1.offset, 'partial line not consumed');
    assert.equal(second.usage.sessions.S1.by_model['claude-haiku-4-5'], undefined);
    appendFileSync(tp, half.slice(20), 'utf8');
    const third = meterUsage(second.usage, { transcriptPath: tp, sid: 'S1', now: 3 });
    assert.equal(third.read, Buffer.byteLength(half, 'utf8'), 'only the new bytes were read');
    assert.deepEqual(third.usage.sessions.S1.by_model['claude-haiku-4-5'], { input: 7, output: 8, cache_write: 0, cache_read: 0, requests: 1 });
    assert.equal(third.usage.sessions.S1.by_model['claude-sonnet-4-6'].requests, 1, 'earlier totals carried, not re-counted');
    // A second session (new transcript) adds up alongside the first.
    const tp2 = path.join(dir, 't2.jsonl');
    writeFileSync(tp2, assistant('msg_9', 'claude-sonnet-4-6', { input_tokens: 1, output_tokens: 1 }), 'utf8');
    const fourth = meterUsage(third.usage, { transcriptPath: tp2, sid: 'S2', now: 4 });
    assert.equal(usageTotals(fourth.usage).by_model['claude-sonnet-4-6'].requests, 2);
    assert.ok(fourth.usage.sessions.S1 && fourth.usage.sessions.S2);
    // Truncated transcript (size < offset) restarts from 0 instead of reading garbage.
    writeFileSync(tp, assistant('msg_1', 'claude-sonnet-4-6', { input_tokens: 5, output_tokens: 5 }), 'utf8');
    const fifth = meterUsage(fourth.usage, { transcriptPath: tp, sid: 'S1', now: 5 });
    assert.equal(fifth.error, null);
    assert.ok(fifth.usage.sessions.S1.offset > 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('meterUsage is bounded and fail-open: oversized growth reads the tail only and flags partial; missing file / no path change nothing', () => {
  const dir = tmpDir();
  try {
    const tp = path.join(dir, 'big.jsonl');
    const row = assistant('msg_000', 'claude-sonnet-4-6', { input_tokens: 1, output_tokens: 1 });
    writeFileSync(tp, Array.from({ length: 50 }, (_, i) => assistant(`msg_${String(i).padStart(3, '0')}`, 'claude-sonnet-4-6', { input_tokens: 1, output_tokens: 1 })).join(''), 'utf8');
    const r = meterUsage(undefined, { transcriptPath: tp, sid: 'S1', now: 1, maxBytes: Buffer.byteLength(row, 'utf8') * 10 });
    assert.equal(r.error, null);
    assert.equal(r.usage.partial, true);
    const n = r.usage.sessions.S1.by_model['claude-sonnet-4-6'].requests;
    assert.ok(n >= 8 && n <= 10, `tail-only read counted ${n} rows`);
    assert.match(usageLine(r.usage, PRICES), /PARTIAL \(transcript tail only\)/);
    assert.ok(MAX_READ_BYTES >= 1 << 20);

    const miss = meterUsage(r.usage, { transcriptPath: path.join(dir, 'nope.jsonl'), sid: 'S1', now: 2 });
    assert.match(miss.error, /transcript unreadable/);
    assert.deepEqual(miss.usage.sessions, r.usage.sessions, 'unchanged on error');
    const none = meterUsage(r.usage, { transcriptPath: null, sid: 'S1', now: 2 });
    assert.match(none.error, /no transcript_path/);
    assert.equal(usageTotals(undefined).metered, false);
    assert.equal(usageLine(undefined, PRICES), null);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('usageUsd leaves unknown models unpriced (counted in tokens, listed by name)', () => {
  const usage = { sessions: { S: { by_model: { 'mystery-9': { input: 100, output: 100, cache_write: 0, cache_read: 0, requests: 1 } } } } };
  const t = usageTotals(usage);
  assert.equal(t.total.all, 200);
  assert.deepEqual(usageUsd(t, PRICES), { usd: 0, unpriced: ['mystery-9'] });
  assert.match(usageLine(usage, PRICES), /unpriced: mystery-9/);
});
