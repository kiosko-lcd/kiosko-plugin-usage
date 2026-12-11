process.env.TZ = 'Europe/Madrid';

import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { errorMessage } from '@kiosko/sdk';
import type { UsageOptions } from './ccusage.ts';
import { readIncremental, readWithCcusage, verifyAgainstCcusage } from './claude-source.ts';
import { ClaudeUsage } from './incremental.ts';

const FIX = join(import.meta.dirname, 'fixtures', 'claude');
const CC = JSON.parse(readFileSync(join(import.meta.dirname, 'fixtures', 'claude-ccusage.json'), 'utf8'));
const NOW = Date.parse('2026-11-02T09:00:00Z');
// A ccusage that can't run: the incremental engine must not need it.
const O: UsageOptions = { bin: '/nonexistent/ccusage', engine: 'incremental', claudeDirs: [FIX], verify: false, mode: 'max', dailyCap: 25, monthlyCap: 400, calibration: { metric: 'cost', lookbackDays: 0, percentile: 100 } };
const ctx = (dataDir = '') => ({ dataDir, signal: new AbortController().signal, log: () => {} });

test('the snapshot from the transcripts, without running ccusage, and the state saved', async () => {
  const data = mkdtempSync(join(tmpdir(), 'usage-data-'));
  try {
    const s = await readIncremental(O, ctx(data), NOW);
    assert.equal(s.stale, false);
    assert.equal(s.tokensToday, CC.daily['2026-11-02'].tokens);
    assert.deepEqual(s.byModel?.map((m) => m.model), ['sonnet-5-5', 'haiku-5-5']);
    assert.equal(s.blockHistory?.length, CC.blocks.length);
    assert.equal(s.blockHistory?.at(-1)?.active, true);
    // Block: the running one against the busiest closed one; week: this one against the busiest before.
    const busiest = Math.max(...CC.blocks.slice(0, -1).map((b: { cost: number }) => b.cost));
    assert.ok(Math.abs(s.windows![0]!.ratio - Math.min(1, CC.blocks.at(-1).cost / busiest)) < 1e-9);
    assert.deepEqual(s.windows?.map((w) => w.id), ['block', 'week']);
    assert.ok(readdirSync(data).some((f) => f.startsWith('claude-') && f.endsWith('.json')));
    const api = await readIncremental({ ...O, mode: 'api' }, ctx(data), NOW);
    assert.ok(Math.abs(api.spend![1]!.amount - CC.monthly['2026-11'].cost) < 1e-9);
  } finally {
    rmSync(data, { recursive: true, force: true });
  }
});

test('no Claude Code folder: an error that says what to do', async () => {
  await assert.rejects(readIncremental({ ...O, claudeDirs: ['/nonexistent/claude'] }, ctx(), NOW), (e) => /projects/.test(errorMessage(e, 'en')));
});

test('engine ccusage: at most one run a minute', async () => {
  let runs = 0;
  const run = async (args: string[]) => {
    runs++;
    return args[0] === 'blocks' ? { blocks: [] } : { [args[0]!]: [] };
  };
  const o = { ...O, engine: 'ccusage' as const, bin: 'fake-ccusage' };
  await readWithCcusage(o, ctx(), NOW, run);
  await readWithCcusage(o, ctx(), NOW + 30_000, run);
  assert.equal(runs, 3, 'daily, blocks, weekly once');
  await readWithCcusage(o, ctx(), NOW + 61_000, run);
  assert.equal(runs, 6);
});

test('verify: ccusage’s days next to ours, once a day, differences logged', async () => {
  const e = new ClaudeUsage({ dirs: [FIX], lookbackDays: 0 });
  await e.update(NOW);
  const daily = Object.entries(CC.daily).map(([date, r]) => ({ date, totalTokens: (r as { tokens: number }).tokens, totalCost: (r as { cost: number }).cost }));
  const logs: string[] = [];
  let runs = 0;
  const run = async () => {
    runs++;
    return { daily };
  };
  await verifyAgainstCcusage(e, run, NOW, (m) => logs.push(m));
  assert.equal(e.verify?.days, 5, 'every day before today');
  assert.equal(e.verify?.tokens, 0);
  assert.ok(e.verify!.cost < 1e-9);
  assert.equal(logs.length, 0);
  await verifyAgainstCcusage(e, run, NOW + 3_600_000, (m) => logs.push(m));
  assert.equal(runs, 1, 'not again the same day');
  daily[1]!.totalTokens += 100_000;
  await verifyAgainstCcusage(e, run, NOW + 25 * 3_600_000, (m) => logs.push(m));
  assert.equal(logs.length, 1);
  assert.match(logs[0]!, /differs from ccusage/);
});
