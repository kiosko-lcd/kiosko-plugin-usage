// The incremental engine against what ccusage printed for the same made-up
// transcripts (src/fixtures/claude, scripts/make-fixtures.mjs), and the
// incremental cases ccusage never sees: appends, half lines, restarts,
// replaced, shrunk and deleted files.
process.env.TZ = 'Europe/Madrid';

import assert from 'node:assert/strict';
import { appendFileSync, cpSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, truncateSync, unlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { ClaudeUsage, KeySet, exactKey, hash48, horizonFor, localDay, shouldReplace, weekOf } from './incremental.ts';
import type { Entry } from './claude-logs.ts';

const FIX = join(import.meta.dirname, 'fixtures', 'claude');
const CC = JSON.parse(readFileSync(join(import.meta.dirname, 'fixtures', 'claude-ccusage.json'), 'utf8'));
const NOW = Date.parse('2026-11-03T12:00:00Z');
const A = 'projects/-home-demo-shop/0b5e2a8c-1f0e-4c43-9d1a-aaaaaaaaaaaa.jsonl';
const B = 'projects/-home-demo-shop/0b5e2a8c-1f0e-4c43-9d1a-bbbbbbbbbbbb.jsonl';

const close = (a: number, b: number) => Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(b));

function copy(): string {
  const d = mkdtempSync(join(tmpdir(), 'usage-inc-'));
  cpSync(FIX, d, { recursive: true });
  return d;
}

type Expected = { tokens: number; cost: number; models: Record<string, number[]> };
function sameRows(actual: { period?: string; totalTokens?: number; totalCost?: number; modelBreakdowns?: { modelName?: string; inputTokens?: number; outputTokens?: number; cacheCreationTokens?: number; cacheReadTokens?: number; cost?: number }[] }[], expected: Record<string, Expected>, what: string) {
  assert.deepEqual(actual.map((r) => r.period), Object.keys(expected), `${what}: periods`);
  for (const r of actual) {
    const e = expected[r.period!]!;
    assert.equal(r.totalTokens, e.tokens, `${what} ${r.period}: tokens`);
    assert.ok(close(r.totalCost!, e.cost), `${what} ${r.period}: cost ${r.totalCost} vs ${e.cost}`);
    const models = Object.fromEntries((r.modelBreakdowns ?? []).map((m) => [m.modelName, [m.inputTokens, m.outputTokens, m.cacheCreationTokens, m.cacheReadTokens, m.cost]]));
    assert.deepEqual(Object.keys(models).sort(), Object.keys(e.models).sort(), `${what} ${r.period}: models`);
    for (const [m, v] of Object.entries(e.models)) {
      assert.deepEqual(models[m]!.slice(0, 4), v.slice(0, 4), `${what} ${r.period} ${m}: tokens`);
      assert.ok(close(models[m]![4] as number, v[4]!), `${what} ${r.period} ${m}: cost`);
    }
  }
}

function assertParity(e: ClaudeUsage, now = NOW) {
  const r = e.reports(now);
  sameRows(r.daily!.daily!, CC.daily, 'daily');
  sameRows(r.weekly!.weekly!, CC.weekly, 'weekly');
  sameRows(r.monthly!.monthly!, CC.monthly, 'monthly');
  const blocks = r.blocks!.blocks!.map((b) => ({ start: b.startTime, end: b.endTime, tokens: b.totalTokens }));
  assert.deepEqual(blocks, CC.blocks.map((b: { start: string; end: string; tokens: number }) => ({ start: b.start, end: b.end, tokens: b.tokens })), 'blocks');
  r.blocks!.blocks!.forEach((b, i) => assert.ok(close(b.costUSD!, CC.blocks[i].cost), `block ${b.startTime}: cost`));
}

test('the same days, weeks, months and blocks as ccusage, in one pass', async () => {
  const e = new ClaudeUsage({ dirs: [FIX], lookbackDays: 0 });
  const s = await e.update(NOW);
  assertParity(e);
  assert.equal(s.read, 4);
  assert.ok(s.duplicates >= 5, 'the streamed message, the replay, the progress echo, the resumed copies, the requestless repeat');
  // A second pass reads nothing and changes nothing.
  const s2 = await e.update(NOW + 30_000);
  assert.equal(s2.read, 0);
  assert.equal(s2.bytes, 0);
  assertParity(e);
});

test('line by line: appended in pieces, half lines waiting for their end, the same totals', async () => {
  const dir = copy();
  try {
    // Every transcript emptied, then its bytes given back in uneven pieces with a pass after each.
    const files = [A, B, 'projects/-home-demo-shop/0b5e2a8c-1f0e-4c43-9d1a-aaaaaaaaaaaa/subagents/agent-1.jsonl', 'projects/-home-demo-blog/7c1d0e44-2b6a-4f7e-8a3b-cccccccccccc.jsonl'];
    const full = new Map(files.map((f) => [f, readFileSync(join(dir, f))]));
    for (const f of files) writeFileSync(join(dir, f), '');
    const e = new ClaudeUsage({ dirs: [dir], lookbackDays: 0 });
    await e.update(NOW);
    let t = NOW;
    for (let off = 0; ; off += 777) {
      let more = false;
      for (const [f, b] of full) {
        if (off >= b.length) continue;
        more = true;
        appendFileSync(join(dir, f), b.subarray(off, off + 777));
      }
      if (!more) break;
      t += 1000; // within a minute of the last write: a half line waits
      await e.update(t);
    }
    assertParity(e);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a last line without its newline: waits, then counts once the file has been still for a minute', async () => {
  const dir = copy();
  try {
    const p = join(dir, 'projects/-home-demo-blog/7c1d0e44-2b6a-4f7e-8a3b-cccccccccccc.jsonl');
    const line = JSON.stringify({ timestamp: '2026-11-02T08:00:00.000Z', sessionId: 'sess-c', version: '2.1.0', requestId: 'req_c9', message: { id: 'msg_c9', model: 'claude-opus-5-5', usage: { input_tokens: 1, output_tokens: 1000 } } });
    appendFileSync(p, line);
    const e = new ClaudeUsage({ dirs: [dir], lookbackDays: 0 });
    const mtime = statSync(p).mtimeMs;
    await e.update(mtime + 5_000);
    assertParity(e); // not yet
    await e.update(mtime + 120_000);
    assert.equal(e.dayTotals().get('2026-11-02')!.tokens, CC.daily['2026-11-02'].tokens + 1001);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a restart picks the state up: nothing counted twice, new lines counted', async () => {
  const dir = copy();
  const state = mkdtempSync(join(tmpdir(), 'usage-state-'));
  try {
    const e1 = new ClaudeUsage({ dirs: [dir], lookbackDays: 0, stateDir: state });
    await e1.update(NOW);
    e1.save(NOW);
    assert.ok(readdirSync(state).some((f) => f.endsWith('.json')));
    const e2 = new ClaudeUsage({ dirs: [dir], lookbackDays: 0, stateDir: state });
    const s = await e2.update(NOW + 60_000);
    assert.equal(s.read, 0, 'positions kept');
    assertParity(e2);
    // A resumed copy of an old message after the restart: recognized from the saved keys.
    appendFileSync(join(dir, B), readFileSync(join(dir, A), 'utf8').split('\n')[1] + '\n');
    const s2 = await e2.update(NOW + 120_000);
    assert.equal(s2.records, 0);
    assert.equal(s2.duplicates, 1);
    assertParity(e2);
    // State written by another price table or set of folders is not trusted.
    const e3 = new ClaudeUsage({ dirs: [dir, FIX], lookbackDays: 0, stateDir: state });
    const s3 = await e3.update(NOW);
    assert.ok(s3.read > 4, 'other folders: everything read again');
  } finally {
    rmSync(dir, { recursive: true, force: true });
    rmSync(state, { recursive: true, force: true });
  }
});

test('a transcript replaced, shrunk or deleted: totals never go down, nothing counted twice', async () => {
  const dir = copy();
  try {
    const e = new ClaudeUsage({ dirs: [dir], lookbackDays: 0 });
    await e.update(NOW);
    // Replaced by a copy of itself (new inode): read again, all duplicates.
    const p = join(dir, A);
    // Written aside and renamed over it, so the new file has a new inode even on file
    // systems that hand a freed inode straight back (unlink + write may keep the number).
    const body = readFileSync(p);
    writeFileSync(`${p}.new`, body);
    renameSync(`${p}.new`, p);
    const s = await e.update(NOW + 30_000);
    assert.equal(s.read, 1);
    assert.equal(s.records, 0);
    assertParity(e);
    // Shrunk: read from the start again.
    truncateSync(p, 100);
    const s2 = await e.update(NOW + 60_000);
    assert.equal(s2.resets, 1);
    assertParity(e);
    // Deleted (Claude Code's clean-up after 30 days): what it added stays.
    unlinkSync(p);
    await e.update(NOW + 90_000);
    assertParity(e);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the window: records older than the horizon are left out, files last written before it not even read', async () => {
  const e = new ClaudeUsage({ dirs: [FIX], lookbackDays: 3 });
  // Ten days at least (the sparkline) back to their Monday, and this month: from Monday 2026-10-19.
  assert.equal(localDay(horizonFor(NOW, 3)), '2026-10-19');
  assert.equal(localDay(horizonFor(NOW, 60)), '2026-08-31');
  assert.equal(horizonFor(NOW, 0), 0, '0 = all history');
  await e.update(NOW);
  assertParity(e);
  // A month later the fixture is out of the window.
  const later = Date.parse('2026-12-20T12:00:00Z');
  const e2 = new ClaudeUsage({ dirs: [FIX], lookbackDays: 3 });
  const s = await e2.update(later);
  assert.equal(s.records, 0);
  assert.ok(s.old > 0);
  assert.deepEqual(e2.reports(later).daily!.daily, []);
  // Transcripts last written before the window (and a day): not opened.
  const dir = copy();
  try {
    const old = new Date('2026-11-03T12:00:00Z');
    for (const f of [A, B]) utimesSync(join(dir, f), old, old);
    const e3 = new ClaudeUsage({ dirs: [dir], lookbackDays: 3 });
    const s3 = await e3.update(later);
    assert.equal(s3.read, 2, 'only the two written since');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('blocks: the running one is active until 5 h after its last record or its end', async () => {
  const e = new ClaudeUsage({ dirs: [FIX], lookbackDays: 0 });
  await e.update(NOW);
  const at = (now: number) => e.reports(now).blocks!.blocks!.filter((b) => b.isActive).map((b) => b.startTime);
  assert.deepEqual(at(Date.parse('2026-11-02T09:00:00Z')), ['2026-11-02T07:00:00.000Z']);
  assert.deepEqual(at(Date.parse('2026-11-02T12:01:00Z')), [], 'past its end (07:00 + 5 h)');
  assert.deepEqual(at(NOW), []);
});

test('calendar helpers: local days across the change of clocks, Monday weeks', () => {
  assert.equal(localDay(Date.parse('2026-10-24T22:30:00Z')), '2026-10-25'); // 00:30 CEST
  assert.equal(localDay(Date.parse('2026-10-25T22:30:00Z')), '2026-10-25'); // 23:30 CET
  assert.equal(weekOf('2026-10-25'), '2026-10-19');
  assert.equal(weekOf('2026-10-26'), '2026-10-26');
  assert.equal(weekOf('2026-11-01'), '2026-10-26');
});

test('dedup keys: ccusage’s rules', () => {
  const base: Entry = { ts: 1, sid: 's', msg: 'msg_1', req: 'r', side: false, speed: false, in: 1, out: 1, cw: 0, cr: 0, cost: 1 };
  assert.equal(exactKey(base), exactKey({ ...base, sid: 'other', ts: 9 }), 'with a request id: across sessions and times');
  assert.equal(exactKey({ ...base, req: undefined }), exactKey({ ...base, req: undefined, ts: 9 }), 'Anthropic id without request: across times');
  assert.notEqual(exactKey({ ...base, req: undefined }), exactKey({ ...base, req: undefined, sid: 'x' }));
  assert.notEqual(exactKey({ ...base, msg: 'gw', req: undefined }), exactKey({ ...base, msg: 'gw', req: undefined, ts: 9 }), 'gateway ids: per time');
  assert.equal(shouldReplace({ ...base, side: false }, { ...base, side: true }), true, 'the parent beats its sidechain');
  assert.equal(shouldReplace({ ...base, side: true, out: 99 }, { ...base, side: false }), false);
  assert.equal(shouldReplace({ ...base, out: 2 }, base), true, 'more tokens');
  assert.equal(shouldReplace({ ...base, cost: 2 }, base), true, 'same tokens, more cost');
  assert.equal(shouldReplace({ ...base, speed: true }, base), true);
  assert.equal(shouldReplace(base, base), false);
  assert.ok(hash48('a') < 2 ** 48 && hash48('a') !== hash48('b'));
});

test('KeySet: sorted keys plus fresh ones, merged, pruned by day', () => {
  const k = new KeySet();
  for (let i = 0; i < 20_000; i++) k.set(hash48(`k${i}`), 20_000 + (i % 10));
  assert.equal(k.size, 20_000);
  for (let i = 0; i < 20_000; i += 997) assert.equal(k.get(hash48(`k${i}`)), 20_000 + (i % 10));
  assert.equal(k.get(hash48('nope')), undefined);
  k.prune(20_005);
  assert.equal(k.size, 10_000);
  assert.equal(k.get(hash48('k1')), undefined);
  assert.equal(k.get(hash48('k7')), 20_007);
  assert.equal(k.byDay(new Set([20_009])).get(20_009)!.length, 2_000);
});
